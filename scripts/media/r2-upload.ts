import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PROJECT_ROOT } from '@/lib/config/paths';
import type { R2MediaEntry, R2MediaKind, R2MediaUse } from '@/lib/content/assets';
import { digest } from '@/lib/content/catalog';
import { safeSegments } from '@/lib/content/paths';
import { optimizeAndSanitizeImage } from '@/lib/media/image-optimize';
import { createR2Client, type R2Client } from '@/lib/media/r2-client';
import {
  assertNonImageMagicBytes,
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
  SANDBOX_CSP_RECOMMENDATION,
  serializeSortedRecord,
  writeAtomicText,
} from '../publish/shared';

const VALID_USES = new Set<R2MediaUse>(['image', 'cover', 'embed', 'download']);

export type R2UploadOptions = {
  repoRoot?: string;
  filePath: string;
  logicalKey: string;
  uses: R2MediaUse[];
  origin?: 'asset' | 'sandbox';
  r2Client?: R2Client;
  log?: (line: string) => void;
};

export type R2UploadResult = {
  logicalKey: string;
  entry: R2MediaEntry;
  uploaded: boolean;
};

async function assertNotRetired(repoRoot: string, logicalKey: string, hashes: string[]) {
  const retiredHashes = new Set(
    await readJsonFileOrDefault<string[]>(path.join(repoRoot, 'manifests/retired-hashes.json'), []),
  );
  const retiredPaths = new Set(
    (await readJsonFileOrDefault<string[]>(path.join(repoRoot, 'manifests/retired-paths.json'), [])).map(p => p.toLowerCase()),
  );
  const suffix = logicalKey.toLowerCase().split('/').slice(-2).join('/');
  if (retiredPaths.has(suffix)) {
    throw new Error(`[retired] 路径已撤回，禁止上传：${logicalKey}`);
  }
  for (const hash of hashes) {
    if (retiredHashes.has(hash)) {
      throw new Error(`[retired] 文件内容摘要已撤回，禁止上传：${logicalKey}`);
    }
  }
}

/**
 * 单文件手动登记并幂等上传至 R2（含 retired-* 双校验、图片脱敏、双源冲突拦截与清单原子更新）。
 */
export async function runR2Upload(options: R2UploadOptions): Promise<R2UploadResult> {
  const repoRoot = path.resolve(options.repoRoot ?? PROJECT_ROOT);
  const log = options.log ?? ((line: string) => console.log(line));
  const normalizedKey = options.logicalKey.trim().normalize('NFC');
  if (!normalizedKey || normalizedKey.startsWith('/') || !safeSegments(normalizedKey)) {
    throw new Error(`无效的逻辑路径 --key：${options.logicalKey}`);
  }
  const uses = [...new Set(options.uses)].sort();
  if (!uses.length || !uses.every(use => VALID_USES.has(use))) {
    throw new Error(`无效的 --use 用途：${options.uses.join(', ')}`);
  }

  const stat = await lstat(options.filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`待上传文件必须为普通文件，拒绝符号链接：${options.filePath}`);
  }
  const rawBytes = await readFile(options.filePath);
  const sourceSha256 = digest(rawBytes);
  await assertNotRetired(repoRoot, normalizedKey, [sourceSha256]);

  const ext = path.posix.extname(normalizedKey).toLowerCase();
  const isImage = IMAGE_EXTENSIONS.has(ext);
  let finalKey = normalizedKey;
  let outputBytes: Buffer;
  let sha256: string;
  let mime: string;
  let kind: R2MediaKind;
  let origin: 'asset' | 'sandbox';
  let width: number | undefined;
  let height: number | undefined;

  if (isImage) {
    if (options.origin === 'sandbox') {
      throw new Error('图片资源只能托管在 asset 静态域，禁止设置 origin=sandbox');
    }
    const optimized = await optimizeAndSanitizeImage(normalizedKey, rawBytes, { maxLocalBytes: 0 });
    finalKey = optimized.outputKey;
    outputBytes = optimized.outputBytes;
    sha256 = optimized.sha256;
    mime = optimized.mime;
    kind = optimized.isAnimated ? 'animated-image' : 'image';
    origin = 'asset';
    width = optimized.width;
    height = optimized.height;
  } else {
    const spec = inferNonImageMediaSpec(ext);
    if (!spec) {
      throw new Error(`不支持的 R2 上传扩展名：${ext || '(无扩展名)'}`);
    }
    if (options.origin && options.origin !== spec.origin) {
      throw new Error(`${ext} 文件的 origin 必须为 ${spec.origin}`);
    }
    if (uses.includes('image') || uses.includes('cover')) {
      throw new Error(`非图片类型 (${spec.kind}) 禁止声明 --use image 或 cover`);
    }
    if (spec.kind === 'download' && uses.includes('embed')) {
      throw new Error(`普通下载类型 (${ext}) 不支持声明 --use embed`);
    }
    assertNonImageMagicBytes(ext, rawBytes, normalizedKey);
    outputBytes = rawBytes;
    sha256 = sourceSha256;
    mime = spec.mime;
    kind = spec.kind;
    origin = spec.origin;
  }

  const r2Key = buildMediaR2Key(finalKey, sha256, origin);
  await assertNotRetired(repoRoot, finalKey, [sourceSha256, sha256]);
  await assertNotRetired(repoRoot, r2Key, [sha256]);

  const approvals = await readApprovalsRecord(repoRoot);
  const approvalFolded = new Set(Object.keys(approvals).map(k => k.normalize('NFC').toLowerCase()));
  if (approvalFolded.has(finalKey.toLowerCase())) {
    throw new Error(`[asset] ${finalKey} 已存在于本地 manifests/asset-approvals.json，禁止双源冲突`);
  }

  // 上传与写盘前校验 manifests/media-r2.json 大小写折叠键冲突与 r2Key 冲突，防止破坏 mediaR2At()。
  const mediaR2 = await readMediaR2Record(repoRoot);
  const finalKeyFolded = finalKey.toLowerCase();
  const r2KeyFolded = r2Key.normalize('NFC').toLowerCase();
  for (const [existingKey, existingEntry] of Object.entries(mediaR2)) {
    if (existingKey !== finalKey && existingKey.normalize('NFC').toLowerCase() === finalKeyFolded) {
      throw new Error(`[asset] ${finalKey} 与 manifests/media-r2.json 中已有键 ${existingKey} 存在大小写折叠冲突`);
    }
    if (existingKey !== finalKey && existingEntry.r2Key.normalize('NFC').toLowerCase() === r2KeyFolded) {
      throw new Error(`[asset] ${r2Key} 与 manifests/media-r2.json 中已有对象路径冲突`);
    }
  }

  const r2 = options.r2Client ?? createR2Client();
  const { uploaded } = await r2.uploadImmutable({
    key: r2Key,
    body: outputBytes,
    contentType: mime,
    sha256,
  });

  const entry: R2MediaEntry = {
    r2Key,
    origin,
    kind,
    sha256,
    sourceSha256,
    mime,
    bytes: outputBytes.length,
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
    uses,
    status: 'active',
  };

  mediaR2[finalKey] = entry;
  await writeAtomicText(path.join(repoRoot, 'manifests/media-r2.json'), serializeSortedRecord(mediaR2));

  log(
    `${uploaded ? '已上传并登记' : '已存在（幂等跳过）并登记'} R2 对象：${finalKey} -> ${r2Key} (${mime}, ${formatBytes(outputBytes.length)})`,
  );
  if (kind === 'html-sandbox') {
    log('提示：沙箱 HTML 所在独立域名/R2 响应头必须配置以下 CSP：');
    log(`  ${SANDBOX_CSP_RECOMMENDATION}`);
  }
  if (ext === '.mp4' || ext === '.webm' || ext === '.pdf') {
    log(NON_IMAGE_PRIVACY_WARNING);
  }

  return { logicalKey: finalKey, entry, uploaded };
}

async function main() {
  loadLocalEnvIfPresent();
  const { values, positionals } = parseArgs({
    args: normalizeCliArgs(),
    allowPositionals: true,
    options: {
      key: { type: 'string' },
      use: { type: 'string', multiple: true },
      origin: { type: 'string' },
    },
  });
  const filePath = positionals[0];
  if (!filePath || !values.key || !values.use?.length) {
    throw new Error('用法：pnpm media:upload <file> --key <section>/<slug>/<name> --use <image|cover|embed|download>');
  }
  const uses = values.use.flatMap(item => item.split(',')).map(item => item.trim()).filter(Boolean) as R2MediaUse[];
  const origin = values.origin as 'asset' | 'sandbox' | undefined;
  if (origin !== undefined && origin !== 'asset' && origin !== 'sandbox') {
    throw new Error('--origin 仅支持 asset 或 sandbox');
  }
  await runR2Upload({ filePath, logicalKey: values.key, uses, origin });
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
