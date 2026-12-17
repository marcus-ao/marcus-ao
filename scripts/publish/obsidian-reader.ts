import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import { unified } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { visit } from 'unist-util-visit';
import type { Image, Link, Root, Text } from 'mdast';
import { digest } from '@/lib/content/catalog';
import { sections, type Section } from '@/lib/content/model';
import { compareKeys, safeSegments, validSegment } from '@/lib/content/paths';
import { stripObsidianImageSize } from '@/lib/content/wiki';
import { toPostDate } from '@/lib/utils/dates';
import { parseFrontmatter } from '@/lib/utils/frontmatter';
import { IMAGE_EXTENSIONS, inferNonImageMediaSpec } from './shared';

/** 公开白名单 11 字段，其余一切私人 Obsidian Frontmatter 属性一律剥离。 */
export const PUBLIC_FRONTMATTER_FIELDS = [
  'status',
  'title',
  'description',
  'date',
  'updated',
  'locale',
  'tags',
  'image',
  'album',
  'artist',
  'albumDate',
] as const;

export type PublicFrontmatterField = (typeof PUBLIC_FRONTMATTER_FIELDS)[number];
export type AttachmentUseKind = 'image' | 'cover' | 'embed' | 'download';

export type VaultAttachmentRef = {
  logicalKey: string;
  vaultRelativePath: string;
  vaultAbsolutePath: string;
  postKey: string;
  uses: AttachmentUseKind[];
};

export type BodyRewriteOp =
  | {
    kind: 'static';
    startOffset: number;
    endOffset: number;
    replacement: string;
  }
  | {
    kind: 'wiki-embed';
    startOffset: number;
    endOffset: number;
    logicalKey: string;
    slugLeaf: string;
    caption?: string;
  }
  | {
    kind: 'md-target';
    startOffset: number;
    endOffset: number;
    logicalKey: string;
    slugLeaf: string;
    suffix: string;
  };

export type ParsedVaultPost = {
  postKey: string;
  section: Section;
  slug: string;
  slugLeaf: string;
  vaultRelativePath: string;
  vaultRelativeHash: string;
  publishedAt: string;
  frontmatter: Record<string, unknown>;
  coverLogicalKey?: string;
  body: string;
  rewrites: BodyRewriteOp[];
  attachmentKeys: string[];
};

export type VaultScanResult = {
  vaultRealRoot: string;
  posts: ParsedVaultPost[];
  attachments: Map<string, VaultAttachmentRef>;
};

export type ExistingPublicPostRef = {
  postKey: string;
  section: Section;
  slug: string;
};

type AttachmentFileRecord = {
  vaultRelativePath: string;
  absolutePath: string;
};

type VaultNoteRecord = {
  vaultRelativePath: string;
  vaultRelativeNoExt: string;
  vaultStem: string;
  absolutePath: string;
  raw: string;
  publish: boolean;
  data?: Record<string, unknown>;
  body?: string;
  bodyOffset?: number;
};

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const PROTECTED_HTML_TAGS = new Set([
  'a', 'code', 'pre', 'style', 'script', 'iframe', 'object', 'embed', 'template', 'video', 'audio',
]);

/** 校验 Vault 根目录存在、非符号链接，且不得与公开仓库目录重叠或互相嵌套。 */
export async function validateVaultRoot(vaultPath: string, repoRoot: string): Promise<string> {
  if (!vaultPath || !vaultPath.trim()) {
    throw new Error('缺少 OBSIDIAN_VAULT_PATH 配置（请在 .env.local 设置或传入 --vault）');
  }
  const resolvedVault = path.resolve(vaultPath);
  let vaultStat;
  try {
    vaultStat = await lstat(resolvedVault);
  } catch {
    throw new Error('OBSIDIAN_VAULT_PATH 目录不存在');
  }
  if (vaultStat.isSymbolicLink() || !vaultStat.isDirectory()) {
    throw new Error('OBSIDIAN_VAULT_PATH 必须为真实本地目录，拒绝符号链接');
  }
  const vaultReal = await realpath(resolvedVault);
  const repoReal = await realpath(path.resolve(repoRoot));
  if (
    vaultReal === repoReal
    || vaultReal.startsWith(repoReal + path.sep)
    || repoReal.startsWith(vaultReal + path.sep)
  ) {
    throw new Error('OBSIDIAN_VAULT_PATH 不得与当前公开仓库目录重叠或嵌套');
  }
  return vaultReal;
}

/** 从 Vault 根目录沿途逐级 lstat 拒绝任何符号链接，并断言 realpath 严格落在 vaultRealRoot 内部。 */
async function resolveStrictVaultFile(
  vaultRealRoot: string,
  relPosixPath: string,
  sourceLoc: string,
): Promise<AttachmentFileRecord | null> {
  const normalized = path.posix.normalize(relPosixPath);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) {
    throw new Error(`${sourceLoc} [vault] 附件路径越界：${relPosixPath}`);
  }
  const segments = normalized.split('/');
  let current = vaultRealRoot;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.') || seg.includes('\\') || /\p{Cc}/u.test(seg)) {
      throw new Error(`${sourceLoc} [vault] 附件路径包含隐藏段或非法段：${relPosixPath}`);
    }
    current = path.join(current, seg);
    let stat;
    try {
      stat = await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`${sourceLoc} [vault] 拒绝指向符号链接的附件或目录：${relPosixPath}`);
    }
    const isLast = i === segments.length - 1;
    if (isLast && !stat.isFile()) {
      throw new Error(`${sourceLoc} [vault] 附件目标不是普通文件：${relPosixPath}`);
    }
    if (!isLast && !stat.isDirectory()) {
      return null;
    }
  }
  const realFile = await realpath(current);
  if (!realFile.startsWith(vaultRealRoot + path.sep)) {
    throw new Error(`${sourceLoc} [vault] 附件真实路径越出 Vault 根目录：${relPosixPath}`);
  }
  return {
    vaultRelativePath: path.relative(vaultRealRoot, realFile).split(path.sep).join('/'),
    absolutePath: realFile,
  };
}

/** 仅使用只读 fs API 扫描 Vault 内所有非隐藏 Markdown 与附件索引（绝不修改 Vault）。 */
export async function scanVaultAttachmentsAndNotes(vaultRealRoot: string) {
  const notes: VaultNoteRecord[] = [];
  const attachmentIndex = new Map<string, AttachmentFileRecord[]>();

  async function walk(relDir: string) {
    const absDir = relDir ? path.join(vaultRealRoot, relDir) : vaultRealRoot;
    const entries = await readdir(absDir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => compareKeys(a.name, b.name))) {
      // 自动跳过 .obsidian/.trash/.git 及任何隐藏项或符号链接。
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const relPosix = relDir ? `${relDir}/${entry.name}` : entry.name;
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        await walk(relPosix);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.toLowerCase().endsWith('.md')) {
        const raw = await readFile(absPath, 'utf8');
        const noExt = relPosix.slice(0, -3).normalize('NFC');
        const stem = path.posix.basename(noExt);
        let data: Record<string, unknown> | undefined;
        let body: string | undefined;
        let bodyOffset: number | undefined;
        let publish = false;
        if (/^\uFEFF?---[ \t]*\r?\n/.test(raw)) {
          try {
            const parsed = parseFrontmatter(raw, relPosix);
            data = parsed.data;
            body = parsed.content;
            bodyOffset = raw.slice(0, raw.length - parsed.content.length).split('\n').length - 1;
            publish = parsed.data.publish === true;
          } catch (error) {
            // 仅在首对 --- ... --- frontmatter 区块内检测 publish: true，防止正文含示例代码的私密草稿阻断发稿。
            const fmBlock = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(raw)?.[1] ?? '';
            if (/^\s*publish\s*:\s*true\b/m.test(fmBlock)) throw error;
          }
        }
        notes.push({
          vaultRelativePath: relPosix,
          vaultRelativeNoExt: noExt,
          vaultStem: stem,
          absolutePath: absPath,
          raw,
          publish,
          data,
          body,
          bodyOffset,
        });
      } else {
        const key = entry.name.normalize('NFC').toLowerCase();
        const list = attachmentIndex.get(key) ?? [];
        list.push({ vaultRelativePath: relPosix, absolutePath: absPath });
        attachmentIndex.set(key, list);
      }
    }
  }

  await walk('');
  return { notes, attachmentIndex };
}

function protectedTextNodes(tree: Root): Set<Text> {
  const positions = new Map<number, Text>();
  const protectedSet = new Set<Text>();
  let html = '';
  visit(tree, node => {
    if (node.type === 'html') html += node.value;
    if (node.type === 'text' && node.value.includes('[[') && html) {
      positions.set(html.length, node);
      html += '<!---->';
    }
  });
  if (positions.size) {
    function scan(node: DefaultTreeAdapterMap['node'], inside = false) {
      const isProtected = 'tagName' in node && PROTECTED_HTML_TAGS.has(node.tagName);
      if (inside && node.nodeName === '#comment' && node.sourceCodeLocation) {
        const text = positions.get(node.sourceCodeLocation.startOffset);
        if (text) protectedSet.add(text);
      }
      if ('childNodes' in node) node.childNodes.forEach(child => scan(child, inside || isProtected));
    }
    scan(parseFragment(html, { sourceCodeLocationInfo: true }));
  }
  return protectedSet;
}

/** 定位标准 Markdown `![alt](url "title")` 或 `[text](url "title")` 中 URL 自身的精确字符偏移。 */
function locateMarkdownUrlSpan(
  body: string,
  node: Image | Link,
): { startOffset: number; endOffset: number; wrapped: boolean } | null {
  const nodeStart = node.position?.start.offset;
  const nodeEnd = node.position?.end.offset;
  if (nodeStart === undefined || nodeEnd === undefined) return null;
  let sepIndex = -1;
  if (node.type === 'link' && node.children.length > 0) {
    const lastChildEnd = node.children.at(-1)?.position?.end.offset;
    if (lastChildEnd !== undefined) {
      sepIndex = body.indexOf('](', lastChildEnd);
    }
  } else {
    // 从 `![` 开始扫描配对中括号，避免 title 中出现 `](` 导致偏移误判。
    let cursor = nodeStart + (body[nodeStart] === '!' ? 1 : 0);
    if (body[cursor] === '[') {
      let bracketDepth = 0;
      while (cursor < nodeEnd) {
        const ch = body[cursor]!;
        if (ch === '\\' && cursor + 1 < nodeEnd) {
          cursor += 2;
          continue;
        }
        if (ch === '[') bracketDepth++;
        else if (ch === ']') {
          bracketDepth--;
          if (bracketDepth === 0) {
            if (body[cursor + 1] === '(') sepIndex = cursor;
            break;
          }
        }
        cursor++;
      }
    }
  }
  if (sepIndex < 0 || sepIndex >= nodeEnd) return null;
  let cursor = sepIndex + 2;
  while (cursor < nodeEnd && /\s/.test(body[cursor] ?? '')) cursor++;
  if (cursor >= nodeEnd) return null;
  if (body[cursor] === '<') {
    const close = body.indexOf('>', cursor + 1);
    if (close < 0 || close >= nodeEnd) return null;
    return { startOffset: cursor, endOffset: close + 1, wrapped: true };
  }
  const start = cursor;
  let depth = 0;
  while (cursor < nodeEnd) {
    const ch = body[cursor]!;
    if (ch === '\\' && cursor + 1 < nodeEnd) {
      cursor += 2;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) break;
      depth--;
    } else if (/\s/.test(ch)) {
      break;
    }
    cursor++;
  }
  if (cursor <= start) return null;
  return { startOffset: start, endOffset: cursor, wrapped: false };
}

function formatMarkdownUrl(relativePath: string, suffix: string): string {
  const combined = relativePath + suffix;
  return /[\s()<>]/.test(combined) ? `<${combined}>` : combined;
}

function unwrapObsidianImageProperty(raw: string): string {
  const trimmed = raw.trim();
  const wikiMatch = /^!?\[\[([^\]\n]+)\]\]$/.exec(trimmed);
  if (!wikiMatch?.[1]) return trimmed;
  const [target = ''] = wikiMatch[1].split('|', 1);
  return target.trim();
}

function deriveSectionAndSlug(note: VaultNoteRecord): { section: Section; slug: string } {
  const data = note.data!;
  const relParts = note.vaultRelativeNoExt.split('/');
  const firstSegment = relParts[0];
  let section: Section;
  if (data.publish_section !== undefined) {
    if (typeof data.publish_section !== 'string' || !sections.includes(data.publish_section.trim() as Section)) {
      throw new Error(`${note.vaultRelativePath}:1 [frontmatter] publish_section 必须为 blog 或 share`);
    }
    section = data.publish_section.trim() as Section;
  } else if (firstSegment && sections.includes(firstSegment as Section)) {
    section = firstSegment as Section;
  } else {
    throw new Error(`${note.vaultRelativePath}:1 [frontmatter] 缺少 publish_section（需显式声明 blog 或 share，或放置于 blog/ / share/ 目录）`);
  }

  let rawSlug: string;
  if (data.publish_slug !== undefined) {
    if (typeof data.publish_slug !== 'string' || !data.publish_slug.trim()) {
      throw new Error(`${note.vaultRelativePath}:1 [frontmatter] publish_slug 必须为非空字符串`);
    }
    rawSlug = data.publish_slug.trim();
  } else if (firstSegment && sections.includes(firstSegment as Section) && relParts.length > 1) {
    rawSlug = relParts.slice(1).join('/');
  } else {
    rawSlug = note.vaultStem;
  }

  const normalizedSlug = rawSlug.normalize('NFC');
  const segments = safeSegments(normalizedSlug);
  if (!segments) {
    throw new Error(`${note.vaultRelativePath}:1 [slug] 路径段为空、越界或编码不明确：${rawSlug}`);
  }
  if (segments.at(-1)?.endsWith('.rsc')) {
    throw new Error(`${note.vaultRelativePath}:1 [slug] 末段使用了框架保留的 .rsc 后缀：${rawSlug}`);
  }
  const slug = segments.join('/');
  if (slug === '[...slug]') {
    throw new Error(`${note.vaultRelativePath}:1 [slug] 与文章路由模板重名`);
  }
  return { section, slug };
}

function sanitizeFrontmatter(note: VaultNoteRecord, rawData: Record<string, unknown>): {
  clean: Record<string, unknown>;
  publishedAt: string;
  rawCover?: string;
} {
  function fail(field: string, reason: string): never {
    throw new Error(`${note.vaultRelativePath}:1 [${field}] ${reason}`);
  }
  const status = rawData.status === undefined ? 'published' : rawData.status;
  if (status !== 'published') fail('status', '待发布笔记 status 必须为 published 或留空');

  const stringField = (key: string) => {
    const val = rawData[key];
    if (typeof val !== 'string' || !val.trim()) fail(key, '必须是非空字符串');
    return val.trim();
  };
  const dateField = (key: string) => {
    const val = stringField(key);
    if (!toPostDate(val)) fail(key, '需要有效日期 YYYY-MM-DD');
    return val;
  };

  const title = stringField('title');
  const date = dateField('date');
  const updated = rawData.updated === undefined ? undefined : dateField('updated');
  if (updated && updated < date) fail('updated', '不能早于发布日期');

  const clean: Record<string, unknown> = { status: 'published', title };
  if (rawData.description !== undefined) {
    clean.description = stringField('description');
  }
  clean.date = date;
  if (updated !== undefined) clean.updated = updated;
  if (rawData.locale !== undefined) {
    const locale = stringField('locale');
    if (locale !== 'zh-CN' && locale !== 'en-US') fail('locale', '仅支持 zh-CN 或 en-US');
    clean.locale = locale;
  }
  if (rawData.tags !== undefined) {
    if (!Array.isArray(rawData.tags)) fail('tags', '需要字符串数组');
    const normalizedTags = rawData.tags.map((item, idx) => {
      if (typeof item !== 'string' || !validSegment(item.trim())) fail(`tags.${idx}`, '标签类型或路径无效');
      const trimmed = item.trim().normalize('NFC');
      if (trimmed === '[tag]' || trimmed.endsWith('.rsc')) fail(`tags.${idx}`, '标签与框架保留路由冲突');
      return trimmed;
    });
    clean.tags = [...new Set(normalizedTags)];
  }

  let rawCover: string | undefined;
  if (rawData.image !== undefined) {
    if (typeof rawData.image !== 'string' || !rawData.image.trim()) fail('image', '必须是非空字符串');
    rawCover = unwrapObsidianImageProperty(rawData.image);
    clean.image = rawCover;
  }
  for (const key of ['album', 'artist', 'albumDate'] as const) {
    if (rawData[key] !== undefined) clean[key] = stringField(key);
  }
  return { clean, publishedAt: date, rawCover };
}

/** 序列化公开版 Frontmatter（仅保留 11 个白名单字段，兼容 yaml.JSON_SCHEMA 严格解析）。 */
export function serializePublicMarkdown(frontmatter: Record<string, unknown>, body: string): string {
  const ordered: Record<string, unknown> = {};
  for (const key of PUBLIC_FRONTMATTER_FIELDS) {
    if (frontmatter[key] !== undefined) {
      ordered[key] = frontmatter[key];
    }
  }
  const dumped = yaml.dump(ordered, {
    schema: yaml.JSON_SCHEMA,
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  }).trimEnd();
  const normalizedBody = body.replace(/^\r?\n*/, '');
  return `---\n${dumped}\n---\n\n${normalizedBody}`;
}

/** 应用按偏移记录的 AST 改写列表，仅替换精确节点，绝不触碰代码块与无关正文。 */
export function applyBodyRewrites(
  body: string,
  rewrites: BodyRewriteOp[],
  finalKeyMap: Map<string, string>,
): string {
  if (!rewrites.length) return body;
  const sorted = [...rewrites].sort((a, b) => b.startOffset - a.startOffset);
  let cursorMin = Number.POSITIVE_INFINITY;
  let output = body;
  for (const op of sorted) {
    if (op.endOffset > cursorMin) {
      throw new Error('AST 改写区间发生重叠，已中止');
    }
    cursorMin = op.startOffset;
    let replacement: string;
    if (op.kind === 'static') {
      replacement = op.replacement;
    } else {
      const finalLogicalKey = finalKeyMap.get(op.logicalKey) ?? op.logicalKey;
      const finalFile = path.posix.basename(finalLogicalKey);
      const relTarget = `${op.slugLeaf}/${finalFile}`;
      if (op.kind === 'wiki-embed') {
        replacement = op.caption ? `![[${relTarget}|${op.caption}]]` : `![[${relTarget}]]`;
      } else {
        replacement = formatMarkdownUrl(relTarget, op.suffix);
      }
    }
    output = output.slice(0, op.startOffset) + replacement + output.slice(op.endOffset);
  }
  return output;
}

/**
 * 只读读取私人 Obsidian Vault：
 * - 筛选 `publish: true` 且非 `status: draft` 的待发笔记；
 * - 剥离一切非白名单私人 Frontmatter；
 * - 拦截指向未公开笔记的 `[[WikiLink]]` 并报精确行号；
 * - 严格按最短路径与逐级 `lstat`/`realpath` 消歧附件并防止符号链接越界。
 */
export async function readObsidianVault(options: {
  vaultPath: string;
  repoRoot: string;
  existingPublicPosts: ExistingPublicPostRef[];
}): Promise<VaultScanResult> {
  const vaultRealRoot = await validateVaultRoot(options.vaultPath, options.repoRoot);
  const { notes, attachmentIndex } = await scanVaultAttachmentsAndNotes(vaultRealRoot);

  // 第一阶段：收集所有 publish: true 且非 draft 的待发笔记与目标 postKey。
  type CandidateNote = {
    note: VaultNoteRecord;
    section: Section;
    slug: string;
    slugLeaf: string;
    postKey: string;
    frontmatter: Record<string, unknown>;
    publishedAt: string;
    rawCover?: string;
  };
  const candidates: CandidateNote[] = [];
  const postKeyFolded = new Map<string, string>();
  const privateNotes = new Set<string>();

  for (const note of notes) {
    if (!note.publish || !note.data || note.body === undefined) {
      privateNotes.add(note.vaultStem.toLowerCase());
      privateNotes.add(note.vaultRelativeNoExt.toLowerCase());
      continue;
    }
    if (note.data.status === 'draft') {
      privateNotes.add(note.vaultStem.toLowerCase());
      privateNotes.add(note.vaultRelativeNoExt.toLowerCase());
      continue;
    }
    const { section, slug } = deriveSectionAndSlug(note);
    const postKey = `${section}/${slug}`;
    const folded = postKey.toLowerCase();
    const conflict = postKeyFolded.get(folded);
    if (conflict) {
      throw new Error(`${note.vaultRelativePath}:1 [slug] 公开目标路径 ${postKey} 与 ${conflict} 冲突`);
    }
    postKeyFolded.set(folded, note.vaultRelativePath);

    const { clean, publishedAt, rawCover } = sanitizeFrontmatter(note, note.data);
    candidates.push({
      note,
      section,
      slug,
      slugLeaf: path.posix.basename(slug),
      postKey,
      frontmatter: clean,
      publishedAt,
      rawCover,
    });
  }

  // 构建合并后的全站公开文章索引（仓库存量 + 本次待发），用于 WikiLink 防泄漏校验。
  type PublicTarget = {
    postKey: string;
    section: Section;
    slug: string;
    vaultRelativeNoExt?: string;
    vaultStem?: string;
  };
  const publicTargets = new Map<string, PublicTarget>();
  for (const item of options.existingPublicPosts) {
    publicTargets.set(item.postKey, { ...item });
  }
  for (const item of candidates) {
    publicTargets.set(item.postKey, {
      postKey: item.postKey,
      section: item.section,
      slug: item.slug,
      vaultRelativeNoExt: item.note.vaultRelativeNoExt,
      vaultStem: item.note.vaultStem,
    });
  }
  const allPublicTargets = [...publicTargets.values()];

  function resolvePublicWikiTarget(
    candidate: CandidateNote,
    rawTarget: string,
    line: number,
  ): { postKey: string; hash: string } | { selfHash: string } {
    const hashIdx = rawTarget.indexOf('#');
    const namePart = (hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget).trim();
    const hash = hashIdx >= 0 ? rawTarget.slice(hashIdx + 1) : '';
    if (!namePart && hash) return { selfHash: hash };
    const clean = namePart.replace(/\.md$/i, '').normalize('NFC');
    const sourceLoc = `${candidate.note.vaultRelativePath}:${line}`;

    const matched = new Map<string, PublicTarget>();
    const addMatch = (t: PublicTarget) => matched.set(t.postKey, t);

    if (clean.startsWith('/')) {
      const explicitKey = clean.slice(1);
      const exact = publicTargets.get(explicitKey);
      if (exact) addMatch(exact);
    } else if (clean.startsWith('./') || clean.startsWith('../')) {
      const vaultDir = path.posix.dirname(candidate.note.vaultRelativeNoExt);
      const vaultResolved = path.posix.normalize(path.posix.join(vaultDir === '.' ? '' : vaultDir, clean));
      const slugDir = path.posix.dirname(candidate.slug);
      const slugResolved = path.posix.normalize(path.posix.join(slugDir === '.' ? '' : slugDir, clean));
      for (const target of allPublicTargets) {
        if (
          target.vaultRelativeNoExt === vaultResolved
          || (target.section === candidate.section && target.slug === slugResolved)
        ) {
          addMatch(target);
        }
      }
    } else if (clean.includes('/')) {
      for (const target of allPublicTargets) {
        if (
          target.postKey === clean
          || target.vaultRelativeNoExt === clean
          || (target.section === candidate.section && target.slug === clean)
        ) {
          addMatch(target);
        }
      }
    } else {
      // 无目录短名：优先匹配同栏目，再兜底全公开集合。
      for (const target of allPublicTargets) {
        if (
          target.section === candidate.section
          && (target.slug === clean || path.posix.basename(target.slug) === clean || target.vaultStem === clean)
        ) {
          addMatch(target);
        }
      }
      if (!matched.size) {
        for (const target of allPublicTargets) {
          if (target.slug === clean || path.posix.basename(target.slug) === clean || target.vaultStem === clean) {
            addMatch(target);
          }
        }
      }
    }

    if (matched.size === 0) {
      const isPrivate = privateNotes.has(clean.toLowerCase());
      throw new Error(
        `${sourceLoc} [WikiLink] 指向${isPrivate ? '未标 publish: true 的私人笔记' : '不存在或未公开的目标'}：${namePart}`,
      );
    }
    if (matched.size > 1) {
      throw new Error(
        `${sourceLoc} [WikiLink] 目标存在歧义（${namePart}）：${[...matched.keys()].join('、')}`,
      );
    }
    const only = matched.values().next().value!;
    return { postKey: only.postKey, hash };
  }

  async function resolveAttachmentFile(
    candidate: CandidateNote,
    rawTarget: string,
    isMarkdownSyntax: boolean,
    sourceLoc: string,
  ): Promise<AttachmentFileRecord> {
    let target = rawTarget.trim();
    if (!target || /\\|\p{Cc}/u.test(target) || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) {
      throw new Error(`${sourceLoc} [attachment] 不允许的附件路径：${rawTarget}`);
    }
    if (isMarkdownSyntax) {
      try {
        target = decodeURIComponent(target);
      } catch {
        throw new Error(`${sourceLoc} [attachment] 附件路径百分号编码无效：${rawTarget}`);
      }
    }

    const noteDir = path.posix.dirname(candidate.note.vaultRelativePath);
    const relNoteDir = noteDir === '.' ? '' : noteDir;

    // 1. 显式带目录的相对路径：逐级 lstat 拒绝符号链接，realpath 必须在 Vault 内。
    if (target.includes('/')) {
      if (target.startsWith('/')) {
        throw new Error(`${sourceLoc} [attachment] 不允许绝对路径附件：${rawTarget}`);
      }
      const joined = relNoteDir ? `${relNoteDir}/${target}` : target;
      const found = await resolveStrictVaultFile(vaultRealRoot, joined, sourceLoc);
      if (!found) {
        throw new Error(`${sourceLoc} [attachment] 找不到相对路径附件：${rawTarget}`);
      }
      return found;
    }

    // 2. 无目录短文件名：优先同目录 → 同级 <note-stem>/ → 全 Vault 唯一命中消歧。
    const tryNames = [target];
    if (!isMarkdownSyntax && /%[0-9a-f]{2}/i.test(target)) {
      try {
        const decoded = decodeURIComponent(target);
        if (decoded !== target) tryNames.push(decoded);
      } catch {
        // 保留字面百分号文件名
      }
    }

    for (const candidateName of tryNames) {
      const sameDirPath = relNoteDir ? `${relNoteDir}/${candidateName}` : candidateName;
      const inSameDir = await resolveStrictVaultFile(vaultRealRoot, sameDirPath, sourceLoc);
      if (inSameDir) return inSameDir;

      const stemDirPath = relNoteDir
        ? `${relNoteDir}/${candidate.note.vaultStem}/${candidateName}`
        : `${candidate.note.vaultStem}/${candidateName}`;
      const inStemDir = await resolveStrictVaultFile(vaultRealRoot, stemDirPath, sourceLoc);
      if (inStemDir) return inStemDir;

      const hits = attachmentIndex.get(candidateName.normalize('NFC').toLowerCase()) ?? [];
      if (hits.length === 1 && hits[0]) {
        const verified = await resolveStrictVaultFile(vaultRealRoot, hits[0].vaultRelativePath, sourceLoc);
        if (verified) return verified;
      }
      if (hits.length >= 2) {
        throw new Error(
          `${sourceLoc} [attachment] 短文件名附件存在歧义（${candidateName}），冲突路径：${hits.map(h => h.vaultRelativePath).join('、')}`,
        );
      }
    }

    throw new Error(`${sourceLoc} [attachment] Vault 中找不到附件：${rawTarget}`);
  }

  const attachments = new Map<string, VaultAttachmentRef>();
  const logicalFolded = new Map<string, { logicalKey: string; absolutePath: string }>();

  function registerAttachment(
    candidate: CandidateNote,
    fileRecord: AttachmentFileRecord,
    use: AttachmentUseKind,
    sourceLoc: string,
  ): string {
    const filename = path.posix.basename(fileRecord.vaultRelativePath).normalize('NFC');
    if (!validSegment(filename)) {
      throw new Error(`${sourceLoc} [attachment] 附件文件名含非法或编码不明确字符：${filename}`);
    }
    const logicalKey = `${candidate.postKey}/${filename}`;
    const folded = logicalKey.toLowerCase();
    const conflict = logicalFolded.get(folded);
    if (conflict && (conflict.logicalKey !== logicalKey || conflict.absolutePath !== fileRecord.absolutePath)) {
      throw new Error(
        `${sourceLoc} [attachment] 公开目标路径冲突（${logicalKey} 与 ${conflict.logicalKey}）`,
      );
    }
    logicalFolded.set(folded, { logicalKey, absolutePath: fileRecord.absolutePath });

    const existing = attachments.get(logicalKey);
    if (existing) {
      if (!existing.uses.includes(use)) existing.uses.push(use);
      return logicalKey;
    }
    attachments.set(logicalKey, {
      logicalKey,
      vaultRelativePath: fileRecord.vaultRelativePath,
      vaultAbsolutePath: fileRecord.absolutePath,
      postKey: candidate.postKey,
      uses: [use],
    });
    return logicalKey;
  }

  const posts: ParsedVaultPost[] = [];

  for (const candidate of candidates) {
    const body = candidate.note.body!;
    const bodyOffset = candidate.note.bodyOffset ?? 0;
    const postAttachmentKeys = new Set<string>();
    const rewrites: BodyRewriteOp[] = [];

    let coverLogicalKey: string | undefined;
    if (candidate.rawCover !== undefined) {
      if (candidate.rawCover.startsWith('/')) {
        if (!safeSegments(candidate.rawCover.slice(1))) {
          throw new Error(`${candidate.note.vaultRelativePath}:1 [image] 共享封面路径无效：${candidate.rawCover}`);
        }
      } else {
        const coverFile = await resolveAttachmentFile(
          candidate,
          candidate.rawCover,
          false,
          `${candidate.note.vaultRelativePath}:1`,
        );
        const ext = path.posix.extname(coverFile.vaultRelativePath).toLowerCase();
        if (!IMAGE_EXTENSIONS.has(ext)) {
          throw new Error(`${candidate.note.vaultRelativePath}:1 [image] 封面必须为支持的图片格式：${coverFile.vaultRelativePath}`);
        }
        coverLogicalKey = registerAttachment(candidate, coverFile, 'cover', `${candidate.note.vaultRelativePath}:1`);
        postAttachmentKeys.add(coverLogicalKey);
      }
    }

    const tree = parser.parse(body) as Root;
    const protectedNodes = protectedTextNodes(tree);

    type PendingNode =
      | { kind: 'image'; node: Image }
      | { kind: 'link'; node: Link }
      | { kind: 'text'; node: Text };
    const pending: PendingNode[] = [];

    function walkAst(node: Root | Root['children'][number], insideLink: boolean) {
      if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'math' || node.type === 'inlineMath' || node.type === 'html') {
        return;
      }
      if (node.type === 'definition') {
        const url = node.url.trim();
        const isAllowedDefinitionUrl = !url
          || /^(?:https?:|mailto:|tel:)/i.test(url)
          || url.startsWith('#')
          || url.startsWith('?')
          || url === '/pics' || url.startsWith('/pics/')
          || url === '/blog' || url.startsWith('/blog/')
          || url === '/share' || url.startsWith('/share/')
          || url === '/tags' || url.startsWith('/tags/')
          || url === '/';
        if (!isAllowedDefinitionUrl) {
          const line = bodyOffset + (node.position?.start.line ?? 1);
          const sourceLoc = `${candidate.note.vaultRelativePath}:${line}`;
          throw new Error(
            `${sourceLoc} [definition] 暂不支持在引用式链接定义中使用本地路径（${url}），请改用行内链接 [文本](路径) 或 ![[...]]`,
          );
        }
        return;
      }
      if (node.type === 'image') {
        pending.push({ kind: 'image', node });
        return;
      }
      if (node.type === 'link') {
        pending.push({ kind: 'link', node });
        // 继续遍历 link 子节点以捕获 [![alt](img.png)](url) 中的图片，但标记 insideLink 跳过其内部 WikiLink 展开。
        for (const child of node.children) {
          walkAst(child, true);
        }
        return;
      }
      if (node.type === 'text') {
        if (!insideLink && !protectedNodes.has(node) && node.value.includes('[[')) {
          pending.push({ kind: 'text', node });
        }
        return;
      }
      if ('children' in node && Array.isArray(node.children)) {
        for (const child of node.children) {
          walkAst(child, insideLink);
        }
      }
    }
    walkAst(tree, false);

    const isEmbeddableNonImage = (ext: string) => {
      const spec = inferNonImageMediaSpec(ext);
      return Boolean(spec && (spec.kind === 'video' || spec.kind === 'pdf' || spec.kind === 'html-sandbox'));
    };

    for (const item of pending) {
      if (item.kind === 'image') {
        const node = item.node;
        const line = bodyOffset + (node.position?.start.line ?? 1);
        const sourceLoc = `${candidate.note.vaultRelativePath}:${line}`;
        const [rawPath = ''] = node.url.split(/[?#]/, 1);
        const suffix = node.url.slice(rawPath.length);
        if (rawPath.startsWith('/pics/')) continue;
        const fileRecord = await resolveAttachmentFile(candidate, rawPath, true, sourceLoc);
        const ext = path.posix.extname(fileRecord.vaultRelativePath).toLowerCase();
        const use: AttachmentUseKind = IMAGE_EXTENSIONS.has(ext) ? 'image' : 'embed';
        if (use === 'embed' && !isEmbeddableNonImage(ext)) {
          throw new Error(`${sourceLoc} [embed] 不支持将 ${ext || '该类型'} 作为嵌入媒体，请改用普通下载链接 [说明](...)`);
        }
        const logicalKey = registerAttachment(candidate, fileRecord, use, sourceLoc);
        postAttachmentKeys.add(logicalKey);
        const span = locateMarkdownUrlSpan(body, node);
        if (span) {
          rewrites.push({
            kind: 'md-target',
            startOffset: span.startOffset,
            endOffset: span.endOffset,
            logicalKey,
            slugLeaf: candidate.slugLeaf,
            suffix,
          });
        }
      } else if (item.kind === 'link') {
        const node = item.node;
        const line = bodyOffset + (node.position?.start.line ?? 1);
        const sourceLoc = `${candidate.note.vaultRelativePath}:${line}`;
        const url = node.url.trim();
        if (!url || /^(?:https?:|mailto:|tel:)/i.test(url) || url.startsWith('#') || url.startsWith('?') || url.startsWith('/')) {
          continue;
        }
        const [rawPath = ''] = url.split(/[?#]/, 1);
        const suffix = url.slice(rawPath.length);
        const ext = path.posix.extname(rawPath).toLowerCase();
        if (ext === '.md') {
          let decodedPath: string;
          try {
            decodedPath = decodeURIComponent(rawPath);
          } catch {
            throw new Error(`${sourceLoc} [link] Markdown 链接百分号编码无效：${rawPath}`);
          }
          const resolved = resolvePublicWikiTarget(candidate, decodedPath, line);
          if ('postKey' in resolved) {
            const span = locateMarkdownUrlSpan(body, node);
            if (span) {
              rewrites.push({
                kind: 'static',
                startOffset: span.startOffset,
                endOffset: span.endOffset,
                replacement: formatMarkdownUrl(`/${resolved.postKey}`, suffix),
              });
            }
          }
          continue;
        }
        if (IMAGE_EXTENSIONS.has(ext) || inferNonImageMediaSpec(ext)) {
          const fileRecord = await resolveAttachmentFile(candidate, rawPath, true, sourceLoc);
          const use: AttachmentUseKind = IMAGE_EXTENSIONS.has(ext) ? 'image' : 'download';
          const logicalKey = registerAttachment(candidate, fileRecord, use, sourceLoc);
          postAttachmentKeys.add(logicalKey);
          const span = locateMarkdownUrlSpan(body, node);
          if (span) {
            rewrites.push({
              kind: 'md-target',
              startOffset: span.startOffset,
              endOffset: span.endOffset,
              logicalKey,
              slugLeaf: candidate.slugLeaf,
              suffix,
            });
          }
        }
      } else {
        const node = item.node;
        const nodeStart = node.position?.start.offset;
        const nodeEnd = node.position?.end.offset;
        if (nodeStart === undefined || nodeEnd === undefined) continue;
        const literal = body.slice(nodeStart, nodeEnd);
        const wikiPattern = /(!?)\[\[((?:(?!\[\[)[^|\]\n])+)(?:\|((?:(?!\[\[)[^\]\n])*))?(\]\]|$)/g;
        for (const match of literal.matchAll(wikiPattern)) {
          const matchIndex = match.index;
          // 跳过被反斜杠转义的 \[[...]] 或 \![[...]]
          let backslashes = 0;
          for (let i = matchIndex - 1; i >= 0 && literal[i] === '\\'; i--) backslashes++;
          if (backslashes % 2 === 1) continue;

          const [, embed = '', rawTarget = '', rawCaption, closing] = match;
          // 无闭合 `]]` 且非跨节点格式化别名 `[[target|...` 时忽略（普通未闭合文本）。
          if (!closing && (embed || rawCaption === undefined)) continue;
          const absStart = nodeStart + matchIndex;
          const absEnd = absStart + match[0].length;
          const line = bodyOffset + (node.position?.start.line ?? 1) + literal.slice(0, matchIndex).split('\n').length - 1;
          const sourceLoc = `${candidate.note.vaultRelativePath}:${line}`;

          if (embed) {
            const trimmedTarget = rawTarget.trim();
            const cleanCaption = stripObsidianImageSize(rawCaption);
            if (trimmedTarget.startsWith('/pics/')) {
              const replacement = cleanCaption ? `![[${trimmedTarget}|${cleanCaption}]]` : `![[${trimmedTarget}]]`;
              if (replacement !== match[0]) {
                rewrites.push({ kind: 'static', startOffset: absStart, endOffset: absEnd, replacement });
              }
              continue;
            }
            const fileRecord = await resolveAttachmentFile(candidate, trimmedTarget, false, sourceLoc);
            const ext = path.posix.extname(fileRecord.vaultRelativePath).toLowerCase();
            const use: AttachmentUseKind = IMAGE_EXTENSIONS.has(ext) ? 'image' : 'embed';
            if (use === 'embed' && !isEmbeddableNonImage(ext)) {
              throw new Error(`${sourceLoc} [embed] 不支持将 ${ext || '该类型'} 作为嵌入媒体，请改用普通下载链接 [说明](...)`);
            }
            const logicalKey = registerAttachment(candidate, fileRecord, use, sourceLoc);
            postAttachmentKeys.add(logicalKey);
            rewrites.push({
              kind: 'wiki-embed',
              startOffset: absStart,
              endOffset: absEnd,
              logicalKey,
              slugLeaf: candidate.slugLeaf,
              ...(cleanCaption !== undefined && { caption: cleanCaption }),
            });
          } else {
            const resolved = resolvePublicWikiTarget(candidate, rawTarget.trim(), line);
            if ('selfHash' in resolved) continue;
            const hashPart = resolved.hash ? `#${resolved.hash}` : '';
            if (!closing) {
              // 跨格式化别名场景（如 `[[target|**bold**]]`）：仅归一化前缀 `[[target|`。
              const normalizedPrefix = `[[/${resolved.postKey}${hashPart}|${rawCaption ?? ''}`;
              if (normalizedPrefix !== match[0]) {
                rewrites.push({ kind: 'static', startOffset: absStart, endOffset: absEnd, replacement: normalizedPrefix });
              }
              continue;
            }
            const alias = rawCaption?.trim();
            const normalizedWiki = alias
              ? `[[/${resolved.postKey}${hashPart}|${alias}]]`
              : `[[/${resolved.postKey}${hashPart}]]`;
            if (normalizedWiki !== match[0]) {
              rewrites.push({ kind: 'static', startOffset: absStart, endOffset: absEnd, replacement: normalizedWiki });
            }
          }
        }
      }
    }

    posts.push({
      postKey: candidate.postKey,
      section: candidate.section,
      slug: candidate.slug,
      slugLeaf: candidate.slugLeaf,
      vaultRelativePath: candidate.note.vaultRelativePath,
      vaultRelativeHash: digest(candidate.note.vaultRelativePath),
      publishedAt: candidate.publishedAt,
      frontmatter: candidate.frontmatter,
      ...(coverLogicalKey !== undefined && { coverLogicalKey }),
      body,
      rewrites,
      attachmentKeys: [...postAttachmentKeys].sort(compareKeys),
    });
  }

  posts.sort((a, b) => compareKeys(a.postKey, b.postKey));
  return { vaultRealRoot, posts, attachments };
}
