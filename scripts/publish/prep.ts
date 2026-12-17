import { createInterface } from 'node:readline/promises';
import { lstat, mkdir, readdir, readFile, rm, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { Root } from 'mdast';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { PROJECT_ROOT } from '@/lib/config/paths';
import { siteUrl } from '@/lib/config/site';
import type { R2MediaEntry, R2MediaKind, R2MediaUse } from '@/lib/content/assets';
import { buildContent } from '@/lib/content/build';
import { digest } from '@/lib/content/catalog';
import { postKey } from '@/lib/content/model';
import { compareKeys, externalUrl, validSegment } from '@/lib/content/paths';
import { readSources, type Source } from '@/lib/content/source';
import { optimizeAndSanitizeImage, type OptimizedImageResult } from '@/lib/media/image-optimize';
import { createR2Client, type R2Client } from '@/lib/media/r2-client';
import { verifyFonts } from '../media/verify-fonts';
import {
  applyBodyRewrites,
  readObsidianVault,
  serializePublicMarkdown,
  type AttachmentUseKind,
  type ExistingPublicPostRef,
} from './obsidian-reader';
import {
  assertNonImageMagicBytes,
  assertSafeRegularOrMissingDir,
  buildMediaR2Key,
  formatBytes,
  IMAGE_EXTENSIONS,
  inferNonImageMediaSpec,
  loadLocalEnvIfPresent,
  NON_IMAGE_PRIVACY_WARNING,
  normalizeCliArgs,
  readApprovalsRecord,
  readJsonFileOrDefault,
  readMediaR2Record,
  readObsidianManaged,
  serializeSortedRecord,
  writeAtomicBytes,
  writeAtomicText,
  type LocalAssetApproval,
  type LocalAssetUse,
  type ObsidianManagedEntry,
} from './shared';

const DEFAULT_MAX_LOCAL_BYTES = 1_048_576;
const contentMarkdownParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const foldKey = (key: string) => key.normalize('NFC').toLowerCase();

export type PostChangeKind = '+新增' | '~更新' | '!接管存量' | '-撤稿' | '=未变';
export type MediaActionKind = 'Git (复用)' | 'Git (写入)' | 'R2 (复用)' | 'R2 (恢复)' | 'R2 (待上传)';

export type PublishPrepSummary = {
  dryRun: boolean;
  cancelled: boolean;
  noChanges: boolean;
  posts: Array<{ postKey: string; change: PostChangeKind }>;
  media: Array<{
    logicalKey: string;
    finalKey: string;
    originalBytes: number;
    outputBytes: number;
    action: MediaActionKind;
  }>;
  uploadedCount: number;
  reusedCount: number;
  retractedPosts: string[];
  detachedR2Keys: string[];
};

export type PublishPrepOptions = {
  repoRoot?: string;
  vaultPath?: string;
  dryRun?: boolean;
  yes?: boolean;
  maxLocalBytes?: number;
  r2Client?: R2Client;
  confirm?: (prompt: string) => Promise<boolean>;
  optimizeImage?: (
    logicalKey: string,
    rawBytes: Buffer,
    opts?: { maxLocalBytes?: number },
  ) => Promise<OptimizedImageResult>;
  runBuild?: (repoRoot: string) => Promise<void>;
  log?: (line: string) => void;
};

type RetiredMatcher = {
  hasHash(hash: string): boolean;
  hasPath(key: string): boolean;
};

async function loadRetiredMatcher(repoRoot: string): Promise<RetiredMatcher> {
  const hashes = await readJsonFileOrDefault<string[]>(
    path.join(repoRoot, 'manifests/retired-hashes.json'),
    [],
  );
  const paths = await readJsonFileOrDefault<string[]>(
    path.join(repoRoot, 'manifests/retired-paths.json'),
    [],
  );
  const hashSet = new Set(hashes);
  const pathSet = new Set(paths.map(item => item.toLowerCase()));
  return {
    hasHash: hash => hashSet.has(hash),
    hasPath: key => pathSet.has(key.toLowerCase().split('/').slice(-2).join('/')),
  };
}

function toLocalUses(uses: AttachmentUseKind[], isImage: boolean): LocalAssetUse[] {
  const result = new Set<LocalAssetUse>();
  for (const use of uses) {
    if (use === 'embed') result.add(isImage ? 'image' : 'download');
    else result.add(use);
  }
  return [...result].sort();
}

function toR2Uses(uses: AttachmentUseKind[]): R2MediaUse[] {
  return [...new Set(uses)].sort();
}

async function promptConfirm(prompt: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(prompt);
    const normalized = answer.trim().toLowerCase();
    return normalized === 'y' || normalized === 'yes';
  } finally {
    rl.close();
  }
}

async function removeEmptyParentDirs(startDir: string, stopAt: string): Promise<void> {
  let current = startDir;
  const resolvedStop = path.resolve(stopAt);
  while (path.resolve(current) !== resolvedStop && path.resolve(current).startsWith(resolvedStop + path.sep)) {
    let entries: string[];
    try {
      entries = await readdir(current);
    } catch {
      break;
    }
    if (entries.length > 0) break;
    await rm(current, { recursive: false }).catch(() => {});
    current = path.dirname(current);
  }
}

async function readIfRegularFile(filePath: string): Promise<Buffer | null> {
  try {
    const stat = await lstat(filePath);
    if (!stat.isFile()) return null;
    return await readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** 按内容编译器同等规则解析公开文章中的相对/站内附件逻辑键，供非托管文章跨篇引用保护使用。 */
function resolveContentAssetKey(sourceFile: string, raw: string): string | null {
  let url = raw.trim();
  if (!url) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    const absolute = externalUrl(url);
    if (!absolute) return null;
    const parsed = new URL(absolute);
    if (parsed.origin !== new URL(siteUrl).origin || parsed.pathname.startsWith('//')) return null;
    url = parsed.pathname + parsed.search + parsed.hash;
  }
  if (url.startsWith('//') || url.startsWith('#') || url.startsWith('?')) return null;
  const [cleanRaw = ''] = url.split(/[?#]/, 1);
  if (!cleanRaw) return null;
  const fromRoot = cleanRaw.startsWith('/');
  const shared = fromRoot && !cleanRaw.startsWith('/content/');
  const prefix = shared ? '/' : fromRoot ? '/content/' : '';
  const stack = fromRoot ? [] : sourceFile.normalize('NFC').split('/').slice(0, -1);
  for (const part of cleanRaw.slice(prefix.length).split('/')) {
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

function collectProtectedAssetKeysFolded(
  sources: readonly Source[],
  managedPostKeys: ReadonlySet<string>,
): Set<string> {
  const protectedKeys = new Set<string>();

  function scanHtmlNode(node: DefaultTreeAdapterMap['node'], addRaw: (raw: string) => void) {
    if ('tagName' in node && 'attrs' in node) {
      if (node.tagName === 'img') {
        const src = node.attrs.find(attr => attr.name === 'src')?.value;
        if (src) addRaw(src);
      } else if (node.tagName === 'a') {
        const href = node.attrs.find(attr => attr.name === 'href')?.value;
        if (href) addRaw(href);
      }
    }
    if ('childNodes' in node) {
      for (const child of node.childNodes) {
        scanHtmlNode(child, addRaw);
      }
    }
  }

  for (const source of sources) {
    if (managedPostKeys.has(postKey(source.post))) continue;
    const addRaw = (raw: string) => {
      const resolved = resolveContentAssetKey(source.file, raw);
      if (resolved && !resolved.startsWith('/')) {
        protectedKeys.add(foldKey(resolved));
      }
    };

    addRaw(source.post.image);
    const tree = contentMarkdownParser.parse(source.body) as Root;
    visit(tree, node => {
      if (node.type === 'image' || node.type === 'link' || node.type === 'definition') {
        addRaw(node.url);
      } else if (node.type === 'text' && node.value.includes('![[')) {
        for (const match of node.value.matchAll(/!\[\[([^|\n\]]+)/g)) {
          if (match[1]) addRaw(match[1]);
        }
      } else if (node.type === 'html') {
        scanHtmlNode(parseFragment(node.value), addRaw);
      }
    });
  }

  return protectedKeys;
}

/**
 * 6 步原子发稿状态机：
 * 1. 建立隔离暂存互斥锁（`build/publish-stage`）与信号清理；
 * 2. 只读扫描私人 Vault 并执行 O(1) 增量复用、全格式去 EXIF 与 1 MB / 动图分流；
 * 3. AST 精确偏移改写公开 Markdown 与撤稿/接管对账；
 * 4. 终端审阅确认门禁（确认前对公网 R2 与仓库零写入）；
 * 5. 幂等上传 R2 并原子落盘本地文件与排序清单；
 * 6. 自动运行全站内容编译与完整性校验闭环。
 */
export async function runPublishPrep(options: PublishPrepOptions = {}): Promise<PublishPrepSummary> {
  const repoRoot = path.resolve(options.repoRoot ?? PROJECT_ROOT);
  const vaultPath = options.vaultPath ?? process.env.OBSIDIAN_VAULT_PATH ?? '';
  const dryRun = options.dryRun ?? false;
  const yes = options.yes ?? false;
  const maxLocalBytes = options.maxLocalBytes ?? DEFAULT_MAX_LOCAL_BYTES;
  const optimizeImage = options.optimizeImage ?? optimizeAndSanitizeImage;
  const confirmFn = options.confirm ?? promptConfirm;
  const log = options.log ?? ((line: string) => console.log(line));
  const runBuild = options.runBuild ?? (async (root: string) => {
    await buildContent(root, true, false, verifyFonts);
  });

  // Step 1 — 建立隔离暂存锁并注册中断清理
  const buildDir = path.join(repoRoot, 'build');
  const stageDir = path.join(buildDir, 'publish-stage');
  await assertSafeRegularOrMissingDir(buildDir, 'build');
  await mkdir(buildDir, { recursive: true });
  try {
    await mkdir(stageDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('build/publish-stage 已存在，可能有未结束的发稿任务，请先检查或清理');
    }
    throw error;
  }

  let cleaned = false;
  const cleanupStage = async () => {
    if (cleaned) return;
    cleaned = true;
    if (await assertSafeRegularOrMissingDir(stageDir, 'build/publish-stage')) {
      await rm(stageDir, { recursive: true, force: true });
    }
  };
  const onSignal = (signal: NodeJS.Signals) => {
    void cleanupStage().finally(() => {
      process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    // 读取现有仓库状态与黑名单
    const retired = await loadRetiredMatcher(repoRoot);
    const currentApprovals = await readApprovalsRecord(repoRoot);
    const currentMediaR2 = await readMediaR2Record(repoRoot);
    const currentManaged = await readObsidianManaged(repoRoot);
    const managedMap = new Map(currentManaged.map(entry => [entry.postKey, entry]));

    // 收集仓库中非 Vault 托管的存量已发布文章（用于 WikiLink 合法目标与撤稿共享保护）
    const existingPublicPosts: ExistingPublicPostRef[] = [];
    let existingSources: Source[] = [];
    const contentDir = path.join(repoRoot, 'content');
    const hasContentDir = await assertSafeRegularOrMissingDir(contentDir, 'content');
    if (hasContentDir) {
      const { sources } = await readSources(contentDir);
      existingSources = sources;
      for (const source of sources) {
        const key = postKey(source.post);
        if (!managedMap.has(key)) {
          existingPublicPosts.push({ postKey: key, section: source.post.section, slug: source.post.slug });
        }
      }
    }

    // Step 2 — 只读扫描 Vault，执行黑名单拦截、O(1) 增量复用与脱敏优化
    const scan = await readObsidianVault({ vaultPath, repoRoot, existingPublicPosts });

    const currentPublishKeys = new Set(scan.posts.map(post => post.postKey));
    const managedPostKeys = new Set([...currentManaged.map(entry => entry.postKey), ...currentPublishKeys]);
    const protectedAssetKeysFolded = collectProtectedAssetKeysFolded(existingSources, managedPostKeys);

    const nextApprovals: Record<string, LocalAssetApproval> = structuredClone(currentApprovals);
    const nextMediaR2: Record<string, R2MediaEntry> = structuredClone(currentMediaR2);
    const finalKeyMap = new Map<string, string>();
    const activeLogicalKeys = new Set<string>();

    const localFilesToWrite = new Map<string, Buffer>();
    const localFilesToDelete = new Set<string>();
    const detachedR2Keys: string[] = [];
    const clearCaseFoldConflicts = (targetKey: string, nextR2Key?: string) => {
      const targetFolded = foldKey(targetKey);
      for (const existingKey of Object.keys(nextApprovals)) {
        if (existingKey !== targetKey && foldKey(existingKey) === targetFolded) {
          delete nextApprovals[existingKey];
          localFilesToDelete.add(existingKey);
        }
      }
      for (const existingKey of Object.keys(nextMediaR2)) {
        if (existingKey !== targetKey && foldKey(existingKey) === targetFolded) {
          const existingEntry = nextMediaR2[existingKey]!;
          if (!nextR2Key || existingEntry.r2Key !== nextR2Key) {
            detachedR2Keys.push(existingEntry.r2Key);
          }
          delete nextMediaR2[existingKey];
        }
      }
    };
    const r2Uploads: Array<{
      logicalKey: string;
      r2Key: string;
      body: Uint8Array;
      contentType: string;
      sha256: string;
    }> = [];
    const mediaReport: PublishPrepSummary['media'] = [];
    let reusedCount = 0;

    for (const attachment of [...scan.attachments.values()].sort((a, b) => compareKeys(a.logicalKey, b.logicalKey))) {
      const { logicalKey, vaultAbsolutePath, uses } = attachment;
      const rawBytes = await readFile(vaultAbsolutePath);
      const sourceSha256 = digest(rawBytes);

      // 第一道黑名单：检查原文件摘要与目标逻辑路径
      if (retired.hasPath(logicalKey) || retired.hasHash(sourceSha256)) {
        throw new Error(`[retired] 附件命中黑名单，禁止发布：${logicalKey}`);
      }

      const ext = path.posix.extname(logicalKey).toLowerCase();
      const isImage = IMAGE_EXTENSIONS.has(ext);
      const nonImageSpec = isImage ? undefined : inferNonImageMediaSpec(ext);
      if (!isImage && !nonImageSpec) {
        throw new Error(`[media] 不支持的附件类型：${logicalKey}`);
      }
      if (!isImage) {
        assertNonImageMagicBytes(ext, rawBytes, logicalKey);
      }

      const candidateKeys = isImage && /\.(?:png|jpe?g)$/i.test(logicalKey)
        ? [logicalKey + '.webp', logicalKey]
        : [logicalKey];

      // O(1) 增量复用判定 1：查本地 asset-approvals.json
      let handled = false;
      for (const candidateKey of candidateKeys) {
        const existingApproval = currentApprovals[candidateKey];
        if (!existingApproval || existingApproval.sourceSha256 !== sourceSha256) continue;
        if (retired.hasPath(candidateKey) || retired.hasHash(existingApproval.sha256)) {
          throw new Error(`[retired] 本地成品命中黑名单，禁止复用：${candidateKey}`);
        }
        if (nonImageSpec?.forceR2) continue;
        const localFile = await readIfRegularFile(path.join(repoRoot, 'content', candidateKey));
        if (!localFile) continue;
        const actualSha = digest(localFile);
        if (retired.hasHash(actualSha)) {
          throw new Error(`[retired] 本地成品命中黑名单，禁止复用：${candidateKey}`);
        }
        if (actualSha !== existingApproval.sha256) continue;
        if (localFile.length > maxLocalBytes) continue;

        clearCaseFoldConflicts(candidateKey);
        nextApprovals[candidateKey] = {
          ...existingApproval,
          uses: toLocalUses(uses, isImage),
          bytes: localFile.length,
        };
        finalKeyMap.set(logicalKey, candidateKey);
        activeLogicalKeys.add(candidateKey);
        reusedCount++;
        mediaReport.push({
          logicalKey,
          finalKey: candidateKey,
          originalBytes: rawBytes.length,
          outputBytes: localFile.length,
          action: 'Git (复用)',
        });
        handled = true;
        break;
      }
      if (handled) continue;

      // O(1) 增量复用判定 2：查 manifests/media-r2.json（含 orphaned 自动恢复为 active）
      for (const candidateKey of candidateKeys) {
        const existingR2 = currentMediaR2[candidateKey];
        if (!existingR2 || existingR2.sourceSha256 !== sourceSha256) continue;
        if (retired.hasPath(candidateKey) || retired.hasPath(existingR2.r2Key) || retired.hasHash(existingR2.sha256)) {
          throw new Error(`[retired] R2 成品命中黑名单，禁止复用：${candidateKey}`);
        }
        const stillNeedsR2 = existingR2.kind === 'animated-image'
          || nonImageSpec?.forceR2 === true
          || existingR2.bytes > maxLocalBytes;
        if (!stillNeedsR2) continue;

        const wasOrphaned = existingR2.status === 'orphaned';
        clearCaseFoldConflicts(candidateKey, existingR2.r2Key);
        nextMediaR2[candidateKey] = {
          ...existingR2,
          uses: toR2Uses(uses),
          status: 'active',
        };
        finalKeyMap.set(logicalKey, candidateKey);
        activeLogicalKeys.add(candidateKey);
        reusedCount++;
        mediaReport.push({
          logicalKey,
          finalKey: candidateKey,
          originalBytes: rawBytes.length,
          outputBytes: existingR2.bytes,
          action: wasOrphaned ? 'R2 (恢复)' : 'R2 (复用)',
        });
        handled = true;
        break;
      }
      if (handled) continue;

      // 未命中 O(1) 复用：执行脱敏/优化与 1 MB + 动图分流
      if (isImage) {
        const optimized = await optimizeImage(logicalKey, rawBytes, { maxLocalBytes });
        if (retired.hasPath(optimized.outputKey) || retired.hasHash(optimized.sha256)) {
          throw new Error(`[retired] 优化后图片命中黑名单，禁止发布：${optimized.outputKey}`);
        }
        const finalKey = optimized.outputKey;
        finalKeyMap.set(logicalKey, finalKey);
        activeLogicalKeys.add(finalKey);

        // 清理可能存在的旧另一后缀条目，避免残留冗余或双源冲突（保留非托管文章的跨篇引用）
        for (const key of candidateKeys) {
          if (key === finalKey || protectedAssetKeysFolded.has(foldKey(key))) continue;
          if (nextApprovals[key]) {
            delete nextApprovals[key];
            localFilesToDelete.add(key);
          }
          if (nextMediaR2[key]) {
            nextMediaR2[key] = { ...nextMediaR2[key]!, status: 'orphaned' };
          }
        }

        if (optimized.destination === 'local') {
          clearCaseFoldConflicts(finalKey);
          // 若曾存在于 media-r2.json 同名键，为满足双源唯一不变量必须移除，并记录脱离清单的 r2Key 提醒站主清理远端对象。
          const detached = nextMediaR2[finalKey];
          if (detached) {
            detachedR2Keys.push(detached.r2Key);
            delete nextMediaR2[finalKey];
          }
          localFilesToWrite.set(finalKey, optimized.outputBytes);
          await writeAtomicBytes(path.join(stageDir, 'content', finalKey), optimized.outputBytes);
          nextApprovals[finalKey] = {
            sha256: optimized.sha256,
            sourceSha256,
            uses: toLocalUses(uses, true),
            width: optimized.width,
            height: optimized.height,
            bytes: optimized.bytes,
          };
          mediaReport.push({
            logicalKey,
            finalKey,
            originalBytes: rawBytes.length,
            outputBytes: optimized.bytes,
            action: 'Git (写入)',
          });
        } else {
          // 迁往 R2 时，若本地 approvals 有同名旧记录，同步删除本地旧文件与批准条目防双源冲突
          if (nextApprovals[finalKey]) {
            delete nextApprovals[finalKey];
            localFilesToDelete.add(finalKey);
          }
          const r2Key = buildMediaR2Key(finalKey, optimized.sha256, 'asset');
          if (retired.hasPath(r2Key)) {
            throw new Error(`[retired] R2 对象路径命中黑名单：${r2Key}`);
          }
          clearCaseFoldConflicts(finalKey, r2Key);
          const kind: R2MediaKind = optimized.isAnimated ? 'animated-image' : 'image';
          nextMediaR2[finalKey] = {
            r2Key,
            origin: 'asset',
            kind,
            sha256: optimized.sha256,
            sourceSha256,
            mime: optimized.mime,
            bytes: optimized.bytes,
            width: optimized.width,
            height: optimized.height,
            uses: toR2Uses(uses),
            status: 'active',
          };
          r2Uploads.push({
            logicalKey: finalKey,
            r2Key,
            body: optimized.outputBytes,
            contentType: optimized.mime,
            sha256: optimized.sha256,
          });
          mediaReport.push({
            logicalKey,
            finalKey,
            originalBytes: rawBytes.length,
            outputBytes: optimized.bytes,
            action: 'R2 (待上传)',
          });
        }
      } else {
        const spec = nonImageSpec!;
        const finalKey = logicalKey;
        finalKeyMap.set(logicalKey, finalKey);
        activeLogicalKeys.add(finalKey);
        const dest = spec.forceR2 || rawBytes.length > maxLocalBytes ? 'r2' : 'local';

        if (dest === 'local') {
          clearCaseFoldConflicts(finalKey);
          const detached = nextMediaR2[finalKey];
          if (detached) {
            detachedR2Keys.push(detached.r2Key);
            delete nextMediaR2[finalKey];
          }
          localFilesToWrite.set(finalKey, rawBytes);
          await writeAtomicBytes(path.join(stageDir, 'content', finalKey), rawBytes);
          nextApprovals[finalKey] = {
            sha256: sourceSha256,
            sourceSha256,
            uses: toLocalUses(uses, false),
            bytes: rawBytes.length,
          };
          mediaReport.push({
            logicalKey,
            finalKey,
            originalBytes: rawBytes.length,
            outputBytes: rawBytes.length,
            action: 'Git (写入)',
          });
        } else {
          if (nextApprovals[finalKey]) {
            delete nextApprovals[finalKey];
            localFilesToDelete.add(finalKey);
          }
          const r2Key = buildMediaR2Key(finalKey, sourceSha256, spec.origin);
          if (retired.hasPath(r2Key)) {
            throw new Error(`[retired] R2 对象路径命中黑名单：${r2Key}`);
          }
          clearCaseFoldConflicts(finalKey, r2Key);
          nextMediaR2[finalKey] = {
            r2Key,
            origin: spec.origin,
            kind: spec.kind,
            sha256: sourceSha256,
            sourceSha256,
            mime: spec.mime,
            bytes: rawBytes.length,
            uses: toR2Uses(uses),
            status: 'active',
          };
          r2Uploads.push({
            logicalKey: finalKey,
            r2Key,
            body: rawBytes,
            contentType: spec.mime,
            sha256: sourceSha256,
          });
          mediaReport.push({
            logicalKey,
            finalKey,
            originalBytes: rawBytes.length,
            outputBytes: rawBytes.length,
            action: 'R2 (待上传)',
          });
        }
      }
    }

    // Step 3 — AST 精确偏移改写公开 Markdown 与撤稿/接管对账
    const markdownToWrite = new Map<string, string>();
    const postReport: PublishPrepSummary['posts'] = [];

    for (const post of scan.posts) {
      const finalFrontmatter: Record<string, unknown> = { ...post.frontmatter };
      if (post.coverLogicalKey) {
        const finalCoverKey = finalKeyMap.get(post.coverLogicalKey) ?? post.coverLogicalKey;
        finalFrontmatter.image = `${post.slugLeaf}/${path.posix.basename(finalCoverKey)}`;
      }
      const rewrittenBody = applyBodyRewrites(post.body, post.rewrites, finalKeyMap);
      const renderedMd = serializePublicMarkdown(finalFrontmatter, rewrittenBody);
      await writeAtomicText(path.join(stageDir, 'content', `${post.postKey}.md`), renderedMd);

      const targetPath = path.join(repoRoot, 'content', `${post.postKey}.md`);
      const existingBytes = await readIfRegularFile(targetPath);
      const existingText = existingBytes ? existingBytes.toString('utf8') : null;
      const wasManaged = managedMap.has(post.postKey);

      let change: PostChangeKind;
      if (existingText === null) {
        change = '+新增';
        markdownToWrite.set(`${post.postKey}.md`, renderedMd);
      } else if (!wasManaged) {
        change = '!接管存量';
        markdownToWrite.set(`${post.postKey}.md`, renderedMd);
      } else if (existingText !== renderedMd) {
        change = '~更新';
        markdownToWrite.set(`${post.postKey}.md`, renderedMd);
      } else {
        change = '=未变';
      }
      postReport.push({ postKey: post.postKey, change });
    }

    // 撤稿对账：找出此前由 Vault 托管但本次不在 publish: true 集合中的文章
    const retractedPosts: string[] = [];
    const retractedMdFiles = new Set<string>();
    for (const managed of currentManaged) {
      if (!currentPublishKeys.has(managed.postKey)) {
        retractedPosts.push(managed.postKey);
        retractedMdFiles.add(`${managed.postKey}.md`);
        postReport.push({ postKey: managed.postKey, change: '-撤稿' });
      }
    }

    // 仅回收撤稿或已更新托管文章的单层直接子附件（path.posix.dirname(key) === managedPostKey），
    // 并保护非托管存量已发布文章的跨篇引用，绝不误删嵌套子目录存量文章或跨篇共享附件。
    const activeLogicalKeysFolded = new Set([...activeLogicalKeys].map(foldKey));
    for (const key of Object.keys(nextApprovals)) {
      const folded = foldKey(key);
      if (key.startsWith('/') || activeLogicalKeysFolded.has(folded) || protectedAssetKeysFolded.has(folded)) continue;
      if (managedPostKeys.has(path.posix.dirname(key))) {
        delete nextApprovals[key];
        localFilesToDelete.add(key);
      }
    }
    for (const [key, entry] of Object.entries(nextMediaR2)) {
      const folded = foldKey(key);
      if (activeLogicalKeysFolded.has(folded) || protectedAssetKeysFolded.has(folded) || entry.status === 'orphaned') continue;
      if (managedPostKeys.has(path.posix.dirname(key))) {
        nextMediaR2[key] = { ...entry, status: 'orphaned' };
      }
    }

    // 组装新的 manifests/obsidian-managed.json（仅存 sha256(vaultRelativePath)，零明文私密目录）
    const nextManaged: ObsidianManagedEntry[] = scan.posts
      .map(post => ({
        postKey: post.postKey,
        vaultRelativeHash: post.vaultRelativeHash,
        publishedAt: post.publishedAt,
      }))
      .sort((a, b) => compareKeys(a.postKey, b.postKey));

    const approvalsJson = serializeSortedRecord(nextApprovals);
    const mediaR2Json = serializeSortedRecord(nextMediaR2);
    const managedJson = JSON.stringify(nextManaged, null, 2) + '\n';

    const prevApprovalsRaw = (await readIfRegularFile(path.join(repoRoot, 'manifests/asset-approvals.json')))?.toString('utf8') ?? '';
    const prevMediaR2Raw = (await readIfRegularFile(path.join(repoRoot, 'manifests/media-r2.json')))?.toString('utf8') ?? '';
    const prevManagedRaw = (await readIfRegularFile(path.join(repoRoot, 'manifests/obsidian-managed.json')))?.toString('utf8') ?? '';

    const hasManifestChange = approvalsJson !== prevApprovalsRaw
      || mediaR2Json !== prevMediaR2Raw
      || managedJson !== prevManagedRaw;
    const noChanges = markdownToWrite.size === 0
      && retractedMdFiles.size === 0
      && localFilesToWrite.size === 0
      && localFilesToDelete.size === 0
      && r2Uploads.length === 0
      && !hasManifestChange;

    // Step 4 — 终端审阅确认门禁（此时公网 R2 与仓库零写入！）
    log('=== Obsidian 发稿变更审阅摘要 ===');
    if (postReport.length) {
      log('文章变更：');
      for (const item of postReport) {
        const tag = item.change === '!接管存量' ? '!接管存量 [接管存量文章]' : item.change;
        log(`  ${tag}  ${item.postKey}`);
      }
    } else {
      log('文章变更：（无待发布文章）');
    }
    if (mediaReport.length) {
      log('媒体明细：');
      for (const item of mediaReport) {
        const savedPct = item.originalBytes > 0
          ? (((item.originalBytes - item.outputBytes) / item.originalBytes) * 100).toFixed(1)
          : '0.0';
        const keyLabel = item.logicalKey === item.finalKey ? item.logicalKey : `${item.logicalKey} -> ${item.finalKey}`;
        log(`  [${item.action}] ${keyLabel}  ${formatBytes(item.originalBytes)} -> ${formatBytes(item.outputBytes)} (省 ${savedPct}%)`);
      }
    }
    const manualSanitizeMediaKeys = mediaReport
      .filter(item => /\.(?:mp4|webm|pdf)$/i.test(item.finalKey))
      .map(item => item.finalKey);
    if (manualSanitizeMediaKeys.length) {
      log(NON_IMAGE_PRIVACY_WARNING);
      for (const key of manualSanitizeMediaKeys) {
        log(`  - ${key}`);
      }
    }
    if (detachedR2Keys.length) {
      log('注意：以下 R2 对象因资源回迁本地或路径大小写变更已脱离清单管理，确认上线无误后请手动清理远端对象：');
      for (const r2Key of detachedR2Keys) {
        log(`  - ${r2Key}`);
      }
    }

    if (dryRun) {
      log('预览完成，未修改任何仓库文件或上传 R2。');
      return {
        dryRun: true,
        cancelled: false,
        noChanges,
        posts: postReport,
        media: mediaReport,
        uploadedCount: 0,
        reusedCount,
        retractedPosts,
        detachedR2Keys,
      };
    }

    if (noChanges) {
      log('当前已与私人 Vault 同步，无需更新。');
      return {
        dryRun: false,
        cancelled: false,
        noChanges: true,
        posts: postReport,
        media: mediaReport,
        uploadedCount: 0,
        reusedCount,
        retractedPosts,
        detachedR2Keys,
      };
    }

    if (!yes) {
      const confirmed = await confirmFn('请确认以上内容已核对版权与隐私脱敏，输入 y 回车继续发布（其他任意键取消）：');
      if (!confirmed) {
        log('已取消发布，未修改任何仓库文件或上传 R2。');
        return {
          dryRun: false,
          cancelled: true,
          noChanges: false,
          posts: postReport,
          media: mediaReport,
          uploadedCount: 0,
          reusedCount,
          retractedPosts,
          detachedR2Keys,
        };
      }
    }

    // Step 5 — 先幂等上传 R2，再原子落盘本地文件与排序清单
    let uploadedCount = 0;
    if (r2Uploads.length > 0) {
      const r2 = options.r2Client ?? createR2Client();
      for (const item of r2Uploads) {
        const res = await r2.uploadImmutable({
          key: item.r2Key,
          body: item.body,
          contentType: item.contentType,
          sha256: item.sha256,
        });
        if (res.uploaded) uploadedCount++;
      }
    }

    try {
      const localWriteFolded = new Map<string, string>();
      for (const relKey of localFilesToWrite.keys()) {
        localWriteFolded.set(foldKey(relKey), relKey);
      }
      const markdownWriteFolded = new Map<string, string>();
      for (const relMd of markdownToWrite.keys()) {
        markdownWriteFolded.set(foldKey(relMd), relMd);
      }

      const preWriteDeletes: string[] = [];
      const postWriteDeletes: string[] = [];
      for (const relFile of localFilesToDelete) {
        const writeTarget = localWriteFolded.get(foldKey(relFile));
        if (writeTarget !== undefined && writeTarget !== relFile) {
          preWriteDeletes.push(relFile);
        } else if (writeTarget === undefined) {
          postWriteDeletes.push(relFile);
        }
      }
      for (const relMd of retractedMdFiles) {
        const writeTarget = markdownWriteFolded.get(foldKey(relMd));
        if (writeTarget !== undefined && writeTarget !== relMd) {
          preWriteDeletes.push(relMd);
        } else if (writeTarget === undefined) {
          postWriteDeletes.push(relMd);
        }
      }

      // 在大小写不敏感文件系统（如 macOS APFS）上，先删除与待写路径大小写折叠冲突的旧文件，
      // 防止写入后被 unlink 误删并确保磁盘目录项呈现最新大小写。
      for (const relFile of preWriteDeletes) {
        const abs = path.join(repoRoot, 'content', relFile);
        const stat = await lstat(abs).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (stat?.isFile()) {
          await unlink(abs);
        }
      }

      for (const [relKey, bytes] of localFilesToWrite) {
        await writeAtomicBytes(path.join(repoRoot, 'content', relKey), bytes);
      }
      for (const [relMd, content] of markdownToWrite) {
        await writeAtomicText(path.join(repoRoot, 'content', relMd), content);
      }
      await writeAtomicText(path.join(repoRoot, 'manifests/asset-approvals.json'), approvalsJson);
      await writeAtomicText(path.join(repoRoot, 'manifests/media-r2.json'), mediaR2Json);
      await writeAtomicText(path.join(repoRoot, 'manifests/obsidian-managed.json'), managedJson);

      for (const relFile of postWriteDeletes) {
        const abs = path.join(repoRoot, 'content', relFile);
        const stat = await lstat(abs).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (stat?.isFile()) {
          await unlink(abs);
          await removeEmptyParentDirs(path.dirname(abs), path.join(repoRoot, 'content'));
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `本地落盘失败（${reason}）。R2 已幂等上传且无线上引用污染，修复磁盘/权限后重跑 pnpm publish:prep 即可安全续传`,
      );
    }

    // Step 6 — 释放暂存锁后执行全站内容编译与完整性校验闭环
    await cleanupStage();
    await runBuild(repoRoot);
    log(`发布准备完成：新上传 R2 ${uploadedCount} 个，复用媒体 ${reusedCount} 个。`);
    if (detachedR2Keys.length) {
      log(`提醒：共有 ${detachedR2Keys.length} 个 R2 对象因回迁本地已脱离 media-r2.json 管理，请手动清理：${detachedR2Keys.join(', ')}`);
    }

    return {
      dryRun: false,
      cancelled: false,
      noChanges: false,
      posts: postReport,
      media: mediaReport,
      uploadedCount,
      reusedCount,
      retractedPosts,
      detachedR2Keys,
    };
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanupStage();
  }
}

async function main() {
  loadLocalEnvIfPresent();
  const { values } = parseArgs({
    args: normalizeCliArgs(),
    options: {
      'dry-run': { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      vault: { type: 'string' },
    },
  });
  await runPublishPrep({
    dryRun: values['dry-run'],
    yes: values.yes,
    vaultPath: values.vault,
  });
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
