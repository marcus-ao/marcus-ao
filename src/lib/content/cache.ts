import { channel } from 'node:diagnostics_channel';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getPublicEnv } from '@/lib/config/env';
import { PROJECT_ROOT } from '@/lib/config/paths';
import { ensureDirectory } from './assets';
import { cacheDigest, digest } from './catalog';
import { compile, type Compiled, type Reference, type Resolution, type Resolver } from './markdown';
import { postKey } from './model';
import type { Source } from './source';
import { exists } from './transaction';

const probe = channel('blog:compile');
probe.publish(null);
type Saved = {
  result: Compiled;
  offset: number;
  destinations?: string;
  dependencies: [Reference, Resolution][];
};

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isSaved(value: unknown): value is Saved {
  if (!value || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  if (typeof data.offset !== 'number' || !Number.isInteger(data.offset) || data.offset < 0) return false;
  if (data.destinations !== undefined && typeof data.destinations !== 'string') return false;
  if (!Array.isArray(data.dependencies)) return false;
  for (const entry of data.dependencies) {
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    const [ref, res] = entry as [Record<string, unknown>, Record<string, unknown>];
    if (!ref || typeof ref !== 'object' || !res || typeof res !== 'object') return false;
    if ((ref.role !== 'image' && ref.role !== 'link' && ref.role !== 'embed') || typeof ref.url !== 'string' || typeof ref.line !== 'number') return false;
    if (typeof res.href !== 'string') return false;
    if (res.logicalKey !== undefined && typeof res.logicalKey !== 'string') return false;
    if (res.width !== undefined && typeof res.width !== 'number') return false;
    if (res.height !== undefined && typeof res.height !== 'number') return false;
    if (res.origin !== undefined && res.origin !== 'local' && res.origin !== 'asset' && res.origin !== 'sandbox') return false;
    if (res.mime !== undefined && typeof res.mime !== 'string') return false;
    if (res.kind !== undefined && typeof res.kind !== 'string') return false;
    if (res.bytes !== undefined && typeof res.bytes !== 'number') return false;
  }
  const result = data.result as Record<string, unknown> | undefined;
  if (!result || typeof result !== 'object') return false;
  return typeof result.contentHtml === 'string'
    && Array.isArray(result.toc)
    && result.toc.every((item: unknown) => {
      if (!item || typeof item !== 'object') return false;
      const entry = item as Record<string, unknown>;
      return typeof entry.id === 'string' && typeof entry.text === 'string' && typeof entry.depth === 'number';
    })
    && typeof result.hasMath === 'boolean'
    && typeof result.characters === 'string'
    && typeof result.text === 'string'
    && isStringArray(result.searchKeywords)
    && typeof result.readingTime === 'number'
    && typeof result.hasWikiLinks === 'boolean'
    && isStringArray(result.warnings)
    && isStringArray(result.ids)
    && isStringArray(result.links);
}

export async function getCompilerTrackedFiles(root: string, extraFiles: readonly string[] = []): Promise<string[]> {
  const dir = path.join(PROJECT_ROOT, 'src/lib/content');
  const files = (await readdir(dir)).filter(f => f.endsWith('.ts')).sort().map(f => path.join(dir, f));
  files.push(
    path.join(PROJECT_ROOT, 'src/lib/utils/content-link.ts'),
    path.join(PROJECT_ROOT, 'src/lib/utils/dates.ts'),
    path.join(PROJECT_ROOT, 'src/lib/utils/frontmatter.ts'),
    path.join(PROJECT_ROOT, 'src/lib/config/site.ts'),
    path.join(PROJECT_ROOT, 'src/lib/config/env.ts'),
    path.join(PROJECT_ROOT, 'pnpm-lock.yaml'),
    ...extraFiles,
  );
  const mediaR2File = path.join(root, 'manifests/media-r2.json');
  const hasMediaR2 = await exists(mediaR2File);
  if (hasMediaR2?.isFile()) files.push(mediaR2File);
  return files;
}

export async function compilerFingerprint(root: string, extraFiles: readonly string[] = []) {
  const files = await getCompilerTrackedFiles(root, extraFiles);
  const hashes = await Promise.all(files.map(async file => digest(await readFile(file))));
  hashes.push(digest(JSON.stringify(getPublicEnv())));
  return digest(JSON.stringify(hashes));
}

async function readSaved(file: string) {
  if (process.env.BLOG_NO_CACHE === '1') return;
  const info = await exists(file);
  if (!info) return;
  if (!info.isFile()) throw new Error('缓存必须是普通文件');
  const data = await readFile(file, 'utf8');
  if (data[64] !== '\n' || data.slice(0, 64) !== cacheDigest(path.basename(file), data.slice(65))) {
    throw new Error('正文缓存已损坏，请清理后重建');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.slice(65));
  } catch {
    throw new Error('正文缓存已损坏，请清理后重建');
  }
  if (!isSaved(parsed)) throw new Error('正文缓存已损坏，请清理后重建');
  return parsed;
}

export async function compiler(
  root: string,
  dir: string,
  sources: Source[],
  options?: { extraFingerprintFiles?: readonly string[] },
) {
  for (const relative of ['build/content', 'build/content/cache']) {
    const directory = path.join(root, relative);
    if (await exists(directory)) await ensureDirectory(directory);
  }
  const fingerprint = await compilerFingerprint(root, options?.extraFingerprintFiles);
  const destinations = digest(JSON.stringify(sources.map(({ post }) => [postKey(post), post.href])));
  const cache = path.join(dir, 'cache');
  await mkdir(cache, { recursive: true });
  let count = 0;

  return {
    compiled: () => count,
    async render(source: Source, resolve: Resolver) {
      const key = postKey(source.post);
      const filename = digest(JSON.stringify([fingerprint, key, source.post.locale, source.body])) + '.cache';
      let saved = await readSaved(path.join(root, 'build/content/cache', filename));
      // 根据上一次解析的实际节点决定是否依赖目标集合，避免用正则猜测 Markdown。
      if (saved?.result.hasWikiLinks && saved.destinations !== destinations) saved = undefined;
      // 已格式化的警告包含原稿行号。头部增减行时只需重编有警告的文章。
      if (saved?.result.warnings.length && saved.offset !== source.offset) saved = undefined;
      if (saved) {
        // 命中缓存仍要重验来源摘要、用途和尺寸，并把实际引用加入本次资源集合。
        for (const [ref, previous] of saved.dependencies) {
          const actual = await resolve({ ...ref, line: ref.line - saved.offset + source.offset });
          if (
            actual.href !== previous.href
            || actual.logicalKey !== previous.logicalKey
            || actual.width !== previous.width
            || actual.height !== previous.height
            || actual.origin !== previous.origin
            || actual.mime !== previous.mime
            || actual.kind !== previous.kind
            || actual.bytes !== previous.bytes
          ) {
            saved = undefined;
            break;
          }
        }
      }
      if (!saved) {
        const dependencies: Saved['dependencies'] = [];
        count++;
        probe.publish(key);
        const result = await compile(source, sources, async ref => {
          const resolution = await resolve(ref);
          dependencies.push([ref, resolution]);
          return resolution;
        });
        saved = { result, offset: source.offset, dependencies, ...(result.hasWikiLinks && { destinations }) };
      }
      const data = JSON.stringify(saved);
      await writeFile(path.join(cache, filename), cacheDigest(filename, data) + '\n' + data, { flag: 'wx' });
      return saved.result;
    },
  };
}
