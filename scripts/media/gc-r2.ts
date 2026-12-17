import { createInterface } from 'node:readline/promises';
import { lstat, readFile, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { getPublicEnv } from '@/lib/config/env';
import { PROJECT_ROOT } from '@/lib/config/paths';
import { encodeSlugPath } from '@/lib/config/site';
import { digest } from '@/lib/content/catalog';
import { compareKeys, safeSegments } from '@/lib/content/paths';
import { createR2Client, type R2Client } from '@/lib/media/r2-client';
import {
  formatBytes,
  loadLocalEnvIfPresent,
  normalizeCliArgs,
  readApprovalsRecord,
  readJsonFileOrDefault,
  readMediaR2Record,
  scanContentReferences,
  serializeSortedRecord,
  writeAtomicText,
  type ContentReferenceMatch,
} from '../publish/shared';

export type GcR2Options = {
  repoRoot?: string;
  dryRun?: boolean;
  yes?: boolean;
  r2Client?: R2Client;
  confirm?: (prompt: string) => Promise<boolean>;
  log?: (line: string) => void;
};

export type GcR2Result = {
  orphanedCount: number;
  deletedKeys: string[];
  freedBytes: number;
  cancelled: boolean;
};

export type RetireMediaOptions = {
  repoRoot?: string;
  logicalKey: string;
  r2Client?: R2Client;
  log?: (line: string) => void;
};

export type RetireMediaResult = {
  logicalKey: string;
  addedHashes: string[];
  addedPaths: string[];
  deletedLocalFile: boolean;
  deletedR2Key?: string;
  purgeUrl?: string;
  residualReferences: ContentReferenceMatch[];
};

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

/** 清理 manifests/media-r2.json 中 status === 'orphaned' 的 R2 对象（需人工确认）。 */
export async function runGcR2(options: GcR2Options = {}): Promise<GcR2Result> {
  const repoRoot = path.resolve(options.repoRoot ?? PROJECT_ROOT);
  const dryRun = options.dryRun ?? false;
  const yes = options.yes ?? false;
  const confirmFn = options.confirm ?? promptConfirm;
  const log = options.log ?? ((line: string) => console.log(line));

  const mediaR2 = await readMediaR2Record(repoRoot);
  const orphaned = Object.entries(mediaR2)
    .filter(([, entry]) => entry.status === 'orphaned')
    .sort(([a], [b]) => compareKeys(a, b));

  if (!orphaned.length) {
    log('当前没有 status === "orphaned" 的 R2 孤立对象。');
    return { orphanedCount: 0, deletedKeys: [], freedBytes: 0, cancelled: false };
  }

  let totalBytes = 0;
  log(`发现 ${orphaned.length} 个孤立 R2 对象：`);
  for (const [key, entry] of orphaned) {
    totalBytes += entry.bytes;
    log(`  - ${key} -> ${entry.r2Key} (${formatBytes(entry.bytes)})`);
  }
  log(`预计释放体积：${formatBytes(totalBytes)}`);

  if (dryRun) {
    log('dry-run 预览完成：未删除任何 R2 对象，未修改 manifests/media-r2.json。');
    return { orphanedCount: orphaned.length, deletedKeys: [], freedBytes: totalBytes, cancelled: false };
  }

  if (!yes) {
    const ok = await confirmFn('确认永久删除以上孤立 R2 对象？输入 y 回车继续（其他任意键取消）：');
    if (!ok) {
      log('已取消 R2 垃圾回收，未删除任何远端对象。');
      return { orphanedCount: orphaned.length, deletedKeys: [], freedBytes: 0, cancelled: true };
    }
  }

  const r2 = options.r2Client ?? createR2Client();
  const deletedKeys: string[] = [];
  for (const [key, entry] of orphaned) {
    await r2.deleteObject(entry.r2Key);
    delete mediaR2[key];
    deletedKeys.push(key);
  }
  await writeAtomicText(path.join(repoRoot, 'manifests/media-r2.json'), serializeSortedRecord(mediaR2));
  log(`R2 垃圾回收完成：已删除 ${deletedKeys.length} 个对象，释放 ${formatBytes(totalBytes)}。`);

  return {
    orphanedCount: orphaned.length,
    deletedKeys,
    freedBytes: totalBytes,
    cancelled: false,
  };
}

/** 沿途逐级 lstat 拒绝符号链接并验证 realpath 严格落在 content/ 或 public/ 根目录内。 */
async function resolveStrictRepoAssetFile(
  repoRoot: string,
  logicalKey: string,
): Promise<string | null> {
  const isPublic = logicalKey.startsWith('/');
  const relPath = isPublic ? logicalKey.slice(1) : logicalKey;
  const segments = safeSegments(relPath);
  if (!segments || (isPublic && logicalKey.startsWith('//'))) {
    throw new Error(`无效的撤回资源逻辑路径（含路径穿越、隐藏段或非法字符）：${logicalKey}`);
  }
  const baseDir = path.join(repoRoot, isPublic ? 'public' : 'content');
  let baseStat;
  try {
    baseStat = await lstat(baseDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
    throw new Error(`拒绝操作符号链接根目录：${isPublic ? 'public' : 'content'}`);
  }
  const baseReal = await realpath(baseDir);

  let current = baseReal;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    current = path.join(current, seg);
    let stat;
    try {
      stat = await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`拒绝操作符号链接目标或中间目录：${logicalKey}`);
    }
    const isLast = i === segments.length - 1;
    if (isLast && !stat.isFile()) {
      throw new Error(`待撤回本地目标不是普通文件：${logicalKey}`);
    }
    if (!isLast && !stat.isDirectory()) return null;
  }

  const realFile = await realpath(current);
  if (!realFile.startsWith(baseReal + path.sep)) {
    throw new Error(`待撤回目标真实路径越出安全根目录：${logicalKey}`);
  }
  return realFile;
}

/**
 * 敏感内容紧急撤回（`pnpm media:retire <logicalKey>`）：
 * - 严格校验逻辑路径段与沿途符号链接，禁止路径穿越越出 content/ 或 public/；
 * - 提取 sha256 与 sourceSha256 追加写入 manifests/retired-hashes.json；
 * - 提取小写两段后缀追加写入 manifests/retired-paths.json；
 * - 删除本地文件或调用 R2 deleteObject 并移除清单条目；
 * - 扫描 content/**\/*.md 列出全部残留引用位置并输出 Cloudflare Purge Cache 提示。
 */
export async function runRetireMedia(options: RetireMediaOptions): Promise<RetireMediaResult> {
  const repoRoot = path.resolve(options.repoRoot ?? PROJECT_ROOT);
  const log = options.log ?? ((line: string) => console.log(line));
  const logicalKey = options.logicalKey.trim().normalize('NFC');
  if (!logicalKey) throw new Error('请指定待撤回的资源逻辑路径 <logicalKey>');
  const relForValidation = logicalKey.startsWith('/') ? logicalKey.slice(1) : logicalKey;
  if (logicalKey.startsWith('//') || !safeSegments(relForValidation)) {
    throw new Error(`无效的撤回资源逻辑路径（含路径穿越、隐藏段或非法字符）：${logicalKey}`);
  }

  const approvals = await readApprovalsRecord(repoRoot);
  const mediaR2 = await readMediaR2Record(repoRoot);
  const logicalKeyFolded = logicalKey.toLowerCase();
  const canonicalLocalKey = Object.keys(approvals).find(
    key => key.normalize('NFC').toLowerCase() === logicalKeyFolded,
  );
  const canonicalR2Key = Object.keys(mediaR2).find(
    key => key.normalize('NFC').toLowerCase() === logicalKeyFolded,
  );
  const localEntry = canonicalLocalKey ? approvals[canonicalLocalKey] : undefined;
  const r2Entry = canonicalR2Key ? mediaR2[canonicalR2Key] : undefined;
  const canonicalKey = canonicalLocalKey ?? canonicalR2Key ?? logicalKey;

  const verifiedLocalFile = await resolveStrictRepoAssetFile(repoRoot, canonicalLocalKey ?? logicalKey);

  if (!localEntry && !r2Entry && !verifiedLocalFile) {
    throw new Error(`在本地批准清单、R2 清单与磁盘中均未找到待撤回资源：${logicalKey}`);
  }

  const hashesToRetire = new Set<string>();
  if (localEntry?.sha256) hashesToRetire.add(localEntry.sha256);
  if (localEntry?.sourceSha256) hashesToRetire.add(localEntry.sourceSha256);
  if (r2Entry?.sha256) hashesToRetire.add(r2Entry.sha256);
  if (r2Entry?.sourceSha256) hashesToRetire.add(r2Entry.sourceSha256);
  if (verifiedLocalFile) {
    hashesToRetire.add(digest(await readFile(verifiedLocalFile)));
  }

  const retiredHashesPath = path.join(repoRoot, 'manifests/retired-hashes.json');
  const retiredPathsPath = path.join(repoRoot, 'manifests/retired-paths.json');
  const existingHashes = await readJsonFileOrDefault<string[]>(retiredHashesPath, []);
  const existingPaths = await readJsonFileOrDefault<string[]>(retiredPathsPath, []);

  const hashSet = new Set(existingHashes);
  const addedHashes: string[] = [];
  for (const hash of [...hashesToRetire].sort()) {
    if (!hashSet.has(hash)) {
      hashSet.add(hash);
      addedHashes.push(hash);
    }
  }

  const pathSuffix = logicalKey.toLowerCase().split('/').slice(-2).join('/');
  const pathSet = new Set(existingPaths);
  const addedPaths: string[] = [];
  if (pathSuffix && !pathSet.has(pathSuffix)) {
    pathSet.add(pathSuffix);
    addedPaths.push(pathSuffix);
  }

  // 先持久化永久黑名单（只追加不删除），再删除实体与清理清单
  await writeAtomicText(retiredHashesPath, JSON.stringify([...hashSet].sort(), null, 2) + '\n');
  await writeAtomicText(retiredPathsPath, JSON.stringify([...pathSet].sort(), null, 2) + '\n');

  let deletedLocalFile = false;
  if (verifiedLocalFile) {
    await unlink(verifiedLocalFile);
    deletedLocalFile = true;
  }
  if (canonicalLocalKey && localEntry) {
    delete approvals[canonicalLocalKey];
    await writeAtomicText(path.join(repoRoot, 'manifests/asset-approvals.json'), serializeSortedRecord(approvals));
  }

  let deletedR2Key: string | undefined;
  let purgeUrl: string | undefined;
  if (canonicalR2Key && r2Entry) {
    const r2 = options.r2Client ?? createR2Client();
    await r2.deleteObject(r2Entry.r2Key);
    deletedR2Key = r2Entry.r2Key;
    delete mediaR2[canonicalR2Key];
    await writeAtomicText(path.join(repoRoot, 'manifests/media-r2.json'), serializeSortedRecord(mediaR2));

    const publicEnv = getPublicEnv();
    const originBase = r2Entry.origin === 'sandbox'
      ? (publicEnv.sandboxOrigin ?? publicEnv.assetCdnOrigin)
      : publicEnv.assetCdnOrigin;
    purgeUrl = `${originBase}/${encodeSlugPath(r2Entry.r2Key)}`;
  }

  const needles = [
    logicalKey,
    canonicalKey,
    path.posix.basename(canonicalKey),
    ...(r2Entry ? [r2Entry.r2Key] : []),
  ];
  const residualReferences = await scanContentReferences(repoRoot, needles);

  log(`已完成资源紧急撤回：${canonicalKey}`);
  log(`  - 追加黑名单摘要：${addedHashes.length} 条`);
  log(`  - 追加黑名单路径：${addedPaths.join(', ') || '(已存在)'}`);
  if (deletedLocalFile) log(`  - 已物理删除本地文件：${canonicalKey}`);
  if (deletedR2Key && purgeUrl) {
    log(`  - 已删除 R2 对象：${deletedR2Key}`);
    log(`  - 请立即前往 Cloudflare 控制台执行 Purge Cache：${purgeUrl}`);
  }
  if (residualReferences.length > 0) {
    log(`警告：检测到 ${residualReferences.length} 处 Markdown 残留引用，请立即编辑删除：`);
    for (const ref of residualReferences) {
      log(`  - ${ref.file}:${ref.line}  ${ref.snippet}`);
    }
  } else {
    log('已扫描 content/**/*.md，未发现残留引用。');
  }

  return {
    logicalKey: canonicalKey,
    addedHashes,
    addedPaths,
    deletedLocalFile,
    ...(deletedR2Key !== undefined && { deletedR2Key }),
    ...(purgeUrl !== undefined && { purgeUrl }),
    residualReferences,
  };
}

/** 兼容 pnpm 12 在 `media:gc -- --dry-run` 与 `media:retire -- --dry-run` 中透传的单个 `--`。 */
export function normalizeGcR2CliArgs(argv: readonly string[] = process.argv.slice(2)): string[] {
  const args = normalizeCliArgs(argv);
  return args[0] === '--retire' && args[1] === '--'
    ? ['--retire', ...args.slice(2)]
    : args;
}

async function main() {
  loadLocalEnvIfPresent();
  const { values, positionals } = parseArgs({
    args: normalizeGcR2CliArgs(),
    allowPositionals: true,
    options: {
      retire: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
    },
  });
  if (values.retire && values['dry-run']) {
    throw new Error('media:retire 不支持 --dry-run，请核对目标后直接执行紧急撤回');
  }
  if (values.retire) {
    const key = positionals[0];
    if (!key) throw new Error('用法：pnpm media:retire <logicalKey>');
    await runRetireMedia({ logicalKey: key });
    return;
  }
  await runGcR2({ dryRun: values['dry-run'], yes: values.yes });
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
