import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getPublicEnv } from '@/lib/config/env';
import { siteUrl, encodeSlugPath } from '@/lib/config/site';
import { imageTransforms } from '@/lib/media/image-optimize';
import { retiredBytes, retiredPath } from './retired';
import { digest } from './catalog';
import type { Reference, Resolution } from './markdown';
import { compareKeys, externalUrl, safeSegments, validSegment } from './paths';
import { routeSegment } from './routes';
import { postKey } from './model';
import type { Source } from './source';

const downloads = new Map([
  ['.json', 'application/json'],
  ['.csv', 'text/csv'],
  ['.xml', 'application/xml'],
  ['.pdf', 'application/pdf'],
]);
const r2OnlyEmbeds = new Map([
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.html', 'text/html'],
]);
const images = new Map([
  ['.jpg', 'jpeg'],
  ['.jpeg', 'jpeg'],
  ['.png', 'png'],
  ['.webp', 'webp'],
  ['.gif', 'gif'],
  ['.avif', 'avif'],
]);

export type ResourceOrigin = 'local' | 'asset' | 'sandbox';
export type R2MediaKind = 'image' | 'animated-image' | 'video' | 'pdf' | 'html-sandbox' | 'download';
export type R2MediaUse = 'image' | 'cover' | 'embed' | 'download';
export type R2MediaEntry = {
  r2Key: string;
  origin: 'asset' | 'sandbox';
  kind: R2MediaKind;
  sha256: string;
  sourceSha256: string;
  mime: string;
  bytes: number;
  width?: number;
  height?: number;
  uses: R2MediaUse[];
  status: 'active' | 'orphaned';
};

type Use = 'image' | 'download' | 'cover' | 'embed';
type Approval = {
  webp?: boolean;
  sha256: string;
  sourceSha256?: string;
  width?: number;
  height?: number;
  bytes?: number;
  uses: ('image' | 'download' | 'cover' | 'static')[];
};
export type Resource = Resolution & {
  key: string;
  origin: ResourceOrigin;
  sourceSha256?: string;
  mime: string;
  sha256: string;
  uses: Use[];
};
type Request = Reference | { role: 'cover'; url: string; line: number };

const HEX64 = /^[a-f0-9]{64}$/;
const APPROVAL_FIELDS = new Set(['sha256', 'sourceSha256', 'uses', 'webp', 'width', 'height', 'bytes']);
const R2_FIELDS = new Set([
  'r2Key', 'origin', 'kind', 'sha256', 'sourceSha256', 'mime', 'bytes', 'width', 'height', 'uses', 'status',
]);
const R2_KINDS = new Set<R2MediaKind>(['image', 'animated-image', 'video', 'pdf', 'html-sandbox', 'download']);
const R2_USES = new Set<R2MediaUse>(['image', 'cover', 'embed', 'download']);

const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

export async function approvalsAt(file: string) {
  if (!(await lstat(file)).isFile()) throw new Error('批准清单必须为普通文件');
  let data: Record<string, Approval>;
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new Error('附件批准清单不是合法 JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('附件批准清单格式错误');
  const result = new Map<string, Approval>();
  const folded = new Set<string>();
  for (const [key, rule] of Object.entries(data)) {
    const normalized = key.normalize('NFC');
    const lower = normalized.toLowerCase();
    if (!safeSegments(key.replace(/^\//, '')) || result.has(normalized) || folded.has(lower) || key.startsWith('/content/')
      || !rule || typeof rule.sha256 !== 'string' || !HEX64.test(rule.sha256)
      || (rule.sourceSha256 !== undefined && (typeof rule.sourceSha256 !== 'string' || !HEX64.test(rule.sourceSha256) || retiredBytes(rule.sourceSha256)))
      || (rule.width !== undefined && !isPositiveInt(rule.width))
      || (rule.height !== undefined && !isPositiveInt(rule.height))
      || (rule.bytes !== undefined && !isNonNegativeInt(rule.bytes))
      || !Array.isArray(rule.uses) || !rule.uses.length || !rule.uses.every(use => ['image', 'cover', 'download', 'static'].includes(use))
      || (rule.uses.includes('static') && (!key.startsWith('/') || rule.uses.length !== 1))
      || Object.keys(rule).some(field => !APPROVAL_FIELDS.has(field))
      || (rule.webp !== undefined && (typeof rule.webp !== 'boolean' || key.startsWith('/') || !/\.(?:jpe?g|png)$/i.test(key)))
      || retiredPath(key) || retiredBytes(rule.sha256)) throw new Error('附件清单含无效或已撤回的授权');
    result.set(normalized, rule);
    folded.add(lower);
  }
  return result;
}

/** 读取并按锁定契约校验 manifests/media-r2.json；文件不存在时返回空映射（兼容旧测试夹具）。 */
export async function mediaR2At(file: string): Promise<Map<string, R2MediaEntry>> {
  let stat;
  try {
    stat = await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw error;
  }
  if (!stat.isFile()) throw new Error('R2 媒体清单必须为普通文件');
  let data: Record<string, R2MediaEntry>;
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new Error('R2 媒体清单不是合法 JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('R2 媒体清单格式错误');

  const result = new Map<string, R2MediaEntry>();
  const folded = new Set<string>();
  const r2Keys = new Set<string>();
  const kindMatchesMime = (kind: R2MediaKind, mime: string) => {
    switch (kind) {
      case 'image':
      case 'animated-image':
        return mime.startsWith('image/');
      case 'pdf':
        return mime === 'application/pdf';
      case 'video':
        return mime.startsWith('video/');
      case 'html-sandbox':
        return mime === 'text/html';
      case 'download':
        return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mime);
    }
  };
  for (const [key, entry] of Object.entries(data)) {
    const normalized = key.normalize('NFC');
    const lower = normalized.toLowerCase();
    const isImageKind = entry?.kind === 'image' || entry?.kind === 'animated-image';
    const expectedOrigin = entry?.kind === 'html-sandbox' ? 'sandbox' : 'asset';
    const expectedPrefix = expectedOrigin === 'sandbox' ? 'sandbox/' : 'media/';
    const r2KeyFolded = typeof entry?.r2Key === 'string' ? entry.r2Key.normalize('NFC').toLowerCase() : '';
    if (
      key.startsWith('/') || !safeSegments(key) || result.has(normalized) || folded.has(lower)
      || !entry || typeof entry !== 'object' || Array.isArray(entry)
      || Object.keys(entry).some(field => !R2_FIELDS.has(field))
      || typeof entry.r2Key !== 'string' || !entry.r2Key.startsWith(expectedPrefix) || !safeSegments(entry.r2Key) || r2Keys.has(r2KeyFolded)
      || entry.origin !== expectedOrigin
      || !R2_KINDS.has(entry.kind)
      || typeof entry.sha256 !== 'string' || !HEX64.test(entry.sha256)
      || typeof entry.sourceSha256 !== 'string' || !HEX64.test(entry.sourceSha256)
      || typeof entry.mime !== 'string' || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(entry.mime) || !kindMatchesMime(entry.kind, entry.mime)
      || !isPositiveInt(entry.bytes)
      || (isImageKind && (!isPositiveInt(entry.width) || !isPositiveInt(entry.height)))
      || (!isImageKind && ((entry.width !== undefined && !isPositiveInt(entry.width)) || (entry.height !== undefined && !isPositiveInt(entry.height))))
      || !Array.isArray(entry.uses) || !entry.uses.length || new Set(entry.uses).size !== entry.uses.length || !entry.uses.every(use => R2_USES.has(use))
      || (entry.status !== 'active' && entry.status !== 'orphaned')
      || retiredPath(key) || retiredPath(entry.r2Key) || retiredBytes(entry.sha256) || retiredBytes(entry.sourceSha256)
    ) {
      throw new Error('R2 媒体清单含无效或已撤回的条目：' + key);
    }
    result.set(normalized, entry);
    folded.add(lower);
    r2Keys.add(r2KeyFolded);
  }
  return result;
}

/** 已发布 URL 只解码一次。允许文章在栏目内向上引用，但不允许跳出源根目录。 */
function assetKey(source: Source, raw: string): string | null {
  const fromRoot = raw.startsWith('/');
  const shared = fromRoot && !raw.startsWith('/content/');
  const prefix = shared ? '/' : fromRoot ? '/content/' : '';
  const stack = fromRoot ? [] : source.file.normalize('NFC').split('/').slice(0, -1);
  for (const part of raw.slice(prefix.length).split('/')) {
    if (!fromRoot && part === '.') continue;
    if (!fromRoot && part === '..') {
      if (stack.length <= 1) return null;
      stack.pop();
      continue;
    }
    let segment: string;
    try {
      segment = decodeURIComponent(part).normalize('NFC');
    } catch {
      return null;
    }
    if (!validSegment(segment)) return null;
    stack.push(segment);
  }
  return (shared ? '/' : '') + stack.join('/');
}

export async function ensureDirectory(dir: string) {
  if (!(await lstat(dir)).isDirectory()) throw new Error('[asset] 目录无效或为符号链接：' + path.basename(dir));
}

async function readAsset(base: string, relative: string) {
  const segments = relative.split('/');
  let current = base;
  for (const name of segments.slice(0, -1)) {
    current = path.join(current, name);
    await ensureDirectory(current);
  }
  const file = path.join(base, relative);
  if (!(await lstat(file)).isFile()) throw new Error('[asset] 附件无效或为符号链接：' + relative);
  return readFile(file);
}

// public 的固定文件由框架直接提供，即使没有文章引用，也要逐一核验。
async function verifyPublic(dir: string, approvals: Map<string, Approval>) {
  const expected = new Set([...approvals.keys()].filter(key => key.startsWith('/')));
  async function walk(relative: string) {
    const base = path.join(dir, relative);
    for (const entry of await readdir(base, { withFileTypes: true })) {
      const key = (relative + '/' + entry.name).normalize('NFC');
      if (entry.isSymbolicLink()) throw new Error('公开目录中存在符号链接');
      if (key === '/content' || key === '/pagefind') continue;
      if (entry.isDirectory()) {
        await walk(key);
        continue;
      }
      if (!entry.isFile() || !expected.delete(key)) throw new Error('公开目录中有未经批准的文件：' + key);
      const bytes = await readFile(path.join(base, entry.name));
      if (digest(bytes) !== approvals.get(key)!.sha256) throw new Error(key + ' [public] 与批准摘要不符');
    }
  }
  await walk('');
  if (expected.size) throw new Error('公开目录缺少已登记的固定文件 ' + expected.values().next().value);
}

export async function assetStore(root: string, files: Map<string, string>, sources: Source[], stage: string, previewImages = false) {
  await ensureDirectory(path.join(root, 'manifests'));
  const outputDir = path.join(stage, 'public/content');
  const transforms = imageTransforms(root, stage, previewImages);
  const approvals = await approvalsAt(path.join(root, 'manifests/asset-approvals.json'));
  const mediaR2 = await mediaR2At(path.join(root, 'manifests/media-r2.json'));
  const publicEnv = getPublicEnv();
  const content = path.join(root, 'content');
  const publicDir = path.join(root, 'public');
  await ensureDirectory(content);
  await ensureDirectory(publicDir);
  await verifyPublic(publicDir, approvals);
  await mkdir(outputDir, { recursive: true });

  // 严禁同一逻辑资源同时出现在本地批准清单与 R2 清单中，避免双源歧义。
  const approvalFolded = new Set([...approvals.keys()].map(k => k.toLowerCase()));
  for (const key of mediaR2.keys()) {
    if (approvalFolded.has(key.toLowerCase())) {
      throw new Error(key + ' [asset] 同时存在于本地批准清单与 R2 媒体清单');
    }
  }

  const seen = new Map<string, string>();
  for (const name of files.keys()) {
    if (retiredPath(name)) throw new Error(name + ' [asset] 教程资料已撤回');
    const folded = name.toLowerCase();
    if (seen.has(folded)) throw new Error(name + ' [asset] 文件名大小写冲突');
    seen.set(folded, name);
  }
  for (const [key, rule] of approvals) {
    if (!key.startsWith('/') && (rule.webp || previewImages) && /\.(?:jpe?g|png)$/i.test(key)
      && seen.has(key.toLowerCase() + '.webp')) throw new Error(key + ' [image] 派生图与源目录文件同名');
  }
  const assets = new Map<string, Resource>();
  const routes = new Set(sources.map(item => item.post.href));
  const posts = new Map(sources.map(item => [postKey(item.post), item.post]));

  async function stageFile(key: string, use: Use): Promise<Resource> {
    const approval = approvals.get(key);
    const r2Entry = mediaR2.get(key);
    const ext = path.extname(key).toLowerCase();

    if (!approval && r2Entry) {
      const useAllowed = r2Entry.uses.includes(use)
        || (use === 'embed' && (r2Entry.kind === 'image' || r2Entry.kind === 'animated-image') && r2Entry.uses.includes('image'));
      if (r2Entry.status !== 'active' || !useAllowed) {
        throw new Error('[asset] R2 媒体未激活或用途不符');
      }
      if ((use === 'image' || use === 'cover') && r2Entry.kind !== 'image' && r2Entry.kind !== 'animated-image') {
        throw new Error('[image] R2 条目不是支持的图片类型');
      }
      if (use === 'download' && !downloads.has(ext) && !r2OnlyEmbeds.has(ext) && r2Entry.kind !== 'download' && r2Entry.kind !== 'pdf') {
        throw new Error('[asset] 不允许此 R2 下载类型');
      }
      if (use === 'embed' && r2Entry.kind === 'download') {
        throw new Error('[embed] 不支持嵌入该 R2 资源类型');
      }
      const existing = assets.get(key);
      if (existing) {
        if (!existing.uses.includes(use)) existing.uses.push(use);
        return existing;
      }
      const originBase = r2Entry.origin === 'sandbox' ? publicEnv.sandboxOrigin : publicEnv.assetCdnOrigin;
      if (!originBase) throw new Error('[asset] 未配置独立沙箱域名 NEXT_PUBLIC_SANDBOX_ORIGIN');
      const href = `${originBase}/${encodeSlugPath(r2Entry.r2Key)}`;
      const resource: Resource = {
        key,
        logicalKey: key,
        origin: r2Entry.origin,
        href,
        sha256: r2Entry.sha256,
        sourceSha256: r2Entry.sourceSha256,
        mime: r2Entry.mime,
        kind: r2Entry.kind,
        bytes: r2Entry.bytes,
        ...(r2Entry.width !== undefined && { width: r2Entry.width }),
        ...(r2Entry.height !== undefined && { height: r2Entry.height }),
        uses: [use],
      };
      assets.set(key, resource);
      return resource;
    }

    if (use === 'embed') {
      if (ext === '.pdf' && !key.startsWith('/')) {
        if (!approval?.uses.includes('download')) throw new Error('[asset] 附件未经批准或用途不符');
        const existing = assets.get(key);
        if (existing) {
          if (!existing.uses.includes('download')) existing.uses.push('download');
          if (!existing.uses.includes('embed')) existing.uses.push('embed');
          return existing;
        }
        const relative = files.get(key);
        if (!relative) throw new Error('[asset] 引用的文件不存在');
        const data = await readAsset(content, relative);
        const sha256 = digest(data);
        if (sha256 !== approval.sha256 || retiredBytes(sha256)) throw new Error('[asset] 文件摘要与批准版本不符');
        const href = '/content/' + encodeSlugPath(key);
        const resource: Resource = {
          key,
          logicalKey: key,
          origin: 'local',
          sha256,
          href,
          mime: 'application/pdf',
          kind: 'pdf',
          bytes: data.length,
          uses: ['download', 'embed'],
          ...(approval.sourceSha256 ? { sourceSha256: approval.sourceSha256 } : {}),
        };
        const output = path.join(stage, 'build/content/downloads', key);
        await mkdir(path.dirname(output), { recursive: true });
        await writeFile(output, data, { flag: 'wx' });
        if (digest(await readFile(output)) !== resource.sha256) throw new Error('[asset] 暂存内容校验失败');
        assets.set(key, resource);
        return resource;
      }
      if (!images.has(ext)) {
        throw new Error('[embed] 非图片/非本地 PDF 嵌入必须登记于 manifests/media-r2.json');
      }
      return stageFile(key, 'image');
    }

    if (!approval?.uses.includes(use)) throw new Error('[asset] 附件未经批准或用途不符');
    if (use !== 'download' && !images.has(ext)) throw new Error('[image] 不支持的图片类型');
    if (use === 'download' && (!downloads.has(ext) || key.startsWith('/'))) throw new Error('[asset] 不允许此下载类型或位置');
    const existing = assets.get(key);
    if (existing) {
      if (!existing.uses.includes(use)) existing.uses.push(use);
      return existing;
    }
    const shared = key.startsWith('/');
    const relative = shared ? key.slice(1) : files.get(key);
    if (!relative) throw new Error('[asset] 引用的文件不存在');
    const data = await readAsset(shared ? publicDir : content, relative);
    const sha256 = digest(data);
    if (sha256 !== approval.sha256 || retiredBytes(sha256)) throw new Error('[asset] 文件摘要与批准版本不符');
    const href = (shared ? '/' : '/content/') + encodeSlugPath(key);
    let filename = key;
    let bytes: Buffer = data;
    let resource: Resource;
    if (use === 'download') {
      const mime = downloads.get(ext)!;
      resource = {
        key,
        logicalKey: key,
        origin: 'local',
        sha256,
        href,
        mime,
        kind: ext === '.pdf' ? 'pdf' : 'download',
        bytes: data.length,
        uses: [use],
      };
    } else {
      const result = await transforms.select(key, data, images.get(ext)!, approval.webp === true);
      filename = result.key;
      bytes = result.data;
      const derived = filename !== key;
      resource = {
        key,
        logicalKey: key,
        origin: 'local',
        sha256: derived ? digest(bytes) : sha256,
        href: derived ? '/content/' + encodeSlugPath(filename) : href,
        width: result.width,
        height: result.height,
        mime: 'image/' + result.format,
        kind: 'image',
        bytes: bytes.length,
        uses: [use],
        ...(derived ? { sourceSha256: sha256 } : approval.sourceSha256 ? { sourceSha256: approval.sourceSha256 } : {}),
      };
    }
    if (retiredBytes(resource.sha256)) throw new Error('[asset] 输出内容已撤回');
    if (!shared) {
      const output = use === 'download' ? path.join(stage, 'build/content/downloads', filename)
        : path.join(outputDir, filename);
      await mkdir(path.dirname(output), { recursive: true });
      await writeFile(output, bytes, { flag: 'wx' });
      if (digest(await readFile(output)) !== resource.sha256) throw new Error('[asset] 暂存内容校验失败');
    }
    assets.set(key, resource);
    return resource;
  }

  async function resolve(source: Source, request: Request): Promise<Resolution> {
    const { role, line } = request;
    let { url } = request;
    const fail = (reason: string): never => { throw new Error(source.file + ':' + line + ' [' + role + '] ' + reason); };
    if (!url.trim() || url !== url.trim()) return fail('链接为空或含首尾空白');
    if (/^\/\/|\\|\p{Cc}/u.test(url)) return fail('不允许的路径');
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      if (role === 'link' && /^(?:mailto|tel):/i.test(url)) return { href: url };
      const absolute = externalUrl(url);
      if (role !== 'link' || !absolute) return fail('图片需在本站，链接需使用获准协议');
      const parsed = new URL(absolute);
      if (parsed.origin !== new URL(siteUrl).origin) return { href: absolute };
      if (parsed.pathname.startsWith('//')) return fail('不允许的路径');
      url = parsed.pathname + parsed.search + parsed.hash;
    }
    if (role === 'link' && (url.startsWith('#') || url.startsWith('?'))) return { href: url };
    const [raw = ''] = url.split(/[?#]/, 1);
    const suffix = url.slice(raw.length);
    const filename = routeSegment(path.posix.basename(raw));
    const ext = filename ? path.posix.extname(filename).toLowerCase() : '';
    if (role === 'link' && !raw.startsWith('/content/')) {
      const page = new URL(url, new URL(source.post.href, siteUrl));
      const parts = page.pathname.slice(1).split('/').map(routeSegment);
      const canonical = page.pathname === '/' ? '/' : parts.every(Boolean)
        ? '/' + parts.map(segment => encodeURIComponent(segment!)).join('/') : undefined;
      if ((canonical && routes.has(canonical)) || (!images.has(ext) && !downloads.has(ext) && !r2OnlyEmbeds.has(ext) && ext !== '.md')) {
        if (!canonical) return fail('站内路径编码不明确');
        return { href: canonical + page.search + page.hash };
      }
    }
    const key = assetKey(source, raw);
    if (!key) return fail('路径越界、隐藏或编码不明确');
    if (role === 'link' && ext === '.md') {
      const post = posts.get(key.replace(/^\//, '').slice(0, -3));
      if (!post) return fail('未找到公开文章');
      return { href: post.href + suffix };
    }
    const use = role === 'link' ? images.has(ext) ? 'image' : 'download' : role;
    try {
      const { href, width, height, origin, mime, kind, bytes, logicalKey } = await stageFile(key, use);
      return {
        href: href + suffix,
        ...(logicalKey !== undefined && { logicalKey }),
        ...(width !== undefined && { width }),
        ...(height !== undefined && { height }),
        origin,
        mime,
        ...(kind !== undefined && { kind }),
        ...(bytes !== undefined && { bytes }),
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return fail(error instanceof Error && error.message.startsWith('[')
        ? error.message : '无法读取或写入附件' + (code ? ' (' + code + ')' : ''));
    }
  }

  function inventory() {
    return [...assets.values()].sort((a, b) => compareKeys(a.key, b.key)).map(asset => ({
      ...asset, uses: [...asset.uses].sort(),
    }));
  }
  // 图片优化器可缓存同名源图。只对本地已公开图片的实际路径和字节做版本控制，严禁混入 R2 远程资源。
  function imageQuery() {
    const published = new Map<string, string>();
    for (const [key, rule] of approvals) {
      if (key.startsWith('/') && /\.(?:jpe?g|png|webp|avif|gif|svg|ico)$/i.test(key)) {
        published.set(encodeSlugPath(key), rule.sha256);
      }
    }
    for (const asset of assets.values()) {
      if (asset.origin === 'local' && asset.mime.startsWith('image/')) {
        published.set(asset.href.slice(1), asset.sha256);
      }
    }
    const rows = [...published].sort(([a], [b]) => compareKeys(a, b));
    return '?v=' + digest(JSON.stringify(rows)).slice(0, 16);
  }
  return { resolve, inventory, imageQuery, previews: transforms.results };
}
