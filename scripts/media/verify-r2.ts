import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PROJECT_ROOT } from '@/lib/config/paths';
import type { R2MediaEntry } from '@/lib/content/assets';
import { digest } from '@/lib/content/catalog';
import { compareKeys } from '@/lib/content/paths';
import { optimizeAndSanitizeImage } from '@/lib/media/image-optimize';
import { createR2Client, type R2Client } from '@/lib/media/r2-client';
import { scanVaultAttachmentsAndNotes, validateVaultRoot } from '../publish/obsidian-reader';
import { loadLocalEnvIfPresent, normalizeCliArgs, readJsonFileOrDefault, readMediaR2Record } from '../publish/shared';

const VERIFY_CONCURRENCY = 8;

export type VerifyR2Issue = {
  logicalKey: string;
  r2Key: string;
  reason: string;
};

export type VerifyR2Result = {
  checked: number;
  ok: number;
  restored: string[];
  issues: VerifyR2Issue[];
};

export type VerifyR2Options = {
  repoRoot?: string;
  restore?: boolean;
  vaultPath?: string;
  r2Client?: R2Client;
  concurrency?: number;
  log?: (line: string) => void;
};

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const count = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        const item = items[index];
        if (item !== undefined) await worker(item);
      }
    }),
  );
}

/**
 * 对账 manifests/media-r2.json 中所有 active 条目（并发度受控 8）；
 * 传入 --restore 时自动从私人 Vault 按 sourceSha256 确定性重建脱敏成品并回灌 R2。
 */
export async function runVerifyR2(options: VerifyR2Options = {}): Promise<VerifyR2Result> {
  const repoRoot = path.resolve(options.repoRoot ?? PROJECT_ROOT);
  const restore = options.restore ?? false;
  const concurrency = options.concurrency ?? VERIFY_CONCURRENCY;
  const log = options.log ?? ((line: string) => console.log(line));

  const mediaR2 = await readMediaR2Record(repoRoot);
  const activeEntries = Object.entries(mediaR2)
    .filter(([, entry]) => entry.status === 'active')
    .sort(([a], [b]) => compareKeys(a, b));

  if (!activeEntries.length) {
    log('manifests/media-r2.json 当前无 active 媒体条目，无需对账。');
    return { checked: 0, ok: 0, restored: [], issues: [] };
  }

  const r2 = options.r2Client ?? createR2Client();
  const missing: Array<[string, R2MediaEntry]> = [];
  const issues: VerifyR2Issue[] = [];
  let okCount = 0;

  await runWithConcurrency(activeEntries, concurrency, async ([logicalKey, entry]) => {
    const head = await r2.headObject(entry.r2Key);
    if (!head.exists) {
      missing.push([logicalKey, entry]);
      return;
    }
    const problems: string[] = [];
    if (head.bytes !== entry.bytes) {
      problems.push(`字节数不符（远端 ${head.bytes ?? '未知'} != 清单 ${entry.bytes}）`);
    }
    if (head.contentType !== entry.mime) {
      problems.push(`Content-Type 不符（远端 ${head.contentType ?? '缺失'} != 清单 ${entry.mime}）`);
    }
    if (!head.cacheControl?.includes('immutable')) {
      problems.push(`Cache-Control 缺少 immutable（远端 ${head.cacheControl ?? '缺失'}）`);
    }
    if (problems.length) {
      issues.push({ logicalKey, r2Key: entry.r2Key, reason: problems.join('；') });
    } else {
      okCount++;
    }
  });

  const restored: string[] = [];

  if (missing.length > 0 && restore) {
    const retiredHashes = new Set(
      await readJsonFileOrDefault<string[]>(path.join(repoRoot, 'manifests/retired-hashes.json'), []),
    );
    const retiredPaths = new Set(
      (await readJsonFileOrDefault<string[]>(path.join(repoRoot, 'manifests/retired-paths.json'), [])).map(p => p.toLowerCase()),
    );
    const isRetiredPath = (key: string) => retiredPaths.has(key.toLowerCase().split('/').slice(-2).join('/'));
    const vaultPath = options.vaultPath ?? process.env.OBSIDIAN_VAULT_PATH ?? '';
    const vaultRealRoot = await validateVaultRoot(vaultPath, repoRoot);
    const { attachmentIndex } = await scanVaultAttachmentsAndNotes(vaultRealRoot);
    const neededHashes = new Set(missing.map(([, entry]) => entry.sourceSha256));
    const sourceByHash = new Map<string, { filePath: string; bytes: Buffer }>();

    for (const records of attachmentIndex.values()) {
      for (const rec of records) {
        const raw = await readFile(rec.absolutePath);
        const sha = digest(raw);
        if (neededHashes.has(sha) && !sourceByHash.has(sha)) {
          sourceByHash.set(sha, { filePath: rec.absolutePath, bytes: raw });
        }
      }
    }

    for (const [logicalKey, entry] of missing) {
      if (
        retiredHashes.has(entry.sha256)
        || retiredHashes.has(entry.sourceSha256)
        || isRetiredPath(logicalKey)
        || isRetiredPath(entry.r2Key)
      ) {
        issues.push({
          logicalKey,
          r2Key: entry.r2Key,
          reason: '资源已登记在 retired-hashes.json 或 retired-paths.json，禁止回灌恢复',
        });
        continue;
      }
      const matched = sourceByHash.get(entry.sourceSha256);
      if (!matched) {
        issues.push({
          logicalKey,
          r2Key: entry.r2Key,
          reason: `远端缺失且 Vault 中未找到 sourceSha256=${entry.sourceSha256.slice(0, 12)} 原文件`,
        });
        continue;
      }

      let bodyToUpload: Buffer;
      if (entry.kind === 'image' || entry.kind === 'animated-image') {
        const srcExt = path.extname(matched.filePath).toLowerCase();
        // 若清单逻辑键是 `<name>.<srcExt>.webp`，还原输入逻辑键以触发确定性重编。
        const inputKey = logicalKey.toLowerCase().endsWith(srcExt + '.webp')
          ? logicalKey.slice(0, -'.webp'.length)
          : logicalKey;
        const rebuilt = await optimizeAndSanitizeImage(inputKey, matched.bytes, { maxLocalBytes: 0 });
        if (rebuilt.sha256 !== entry.sha256 || rebuilt.bytes !== entry.bytes) {
          issues.push({
            logicalKey,
            r2Key: entry.r2Key,
            reason: `重建成品摘要或体积不一致（期望 ${entry.sha256.slice(0, 12)}/${entry.bytes}，实测 ${rebuilt.sha256.slice(0, 12)}/${rebuilt.bytes}）`,
          });
          continue;
        }
        bodyToUpload = rebuilt.outputBytes;
      } else {
        const actualSha = digest(matched.bytes);
        if (actualSha !== entry.sha256 || matched.bytes.length !== entry.bytes) {
          issues.push({
            logicalKey,
            r2Key: entry.r2Key,
            reason: '非图片原文件摘要与清单成品摘要不匹配',
          });
          continue;
        }
        bodyToUpload = matched.bytes;
      }

      await r2.uploadImmutable({
        key: entry.r2Key,
        body: bodyToUpload,
        contentType: entry.mime,
        sha256: entry.sha256,
      });
      restored.push(logicalKey);
      okCount++;
      log(`已确定性重建并回灌 R2：${logicalKey} -> ${entry.r2Key}`);
    }
  } else {
    for (const [logicalKey, entry] of missing) {
      issues.push({ logicalKey, r2Key: entry.r2Key, reason: '远端 R2 对象不存在' });
    }
  }

  log(`R2 对账完成：共核验 ${activeEntries.length} 项，正常 ${okCount} 项，回灌 ${restored.length} 项，异常 ${issues.length} 项。`);
  if (issues.length > 0) {
    const detail = issues.map(item => `  - ${item.logicalKey} (${item.r2Key}): ${item.reason}`).join('\n');
    throw new Error(`R2 媒体对账发现 ${issues.length} 项异常：\n${detail}`);
  }

  return { checked: activeEntries.length, ok: okCount, restored, issues };
}

async function main() {
  loadLocalEnvIfPresent();
  const { values } = parseArgs({
    args: normalizeCliArgs(),
    options: {
      restore: { type: 'boolean', default: false },
      vault: { type: 'string' },
    },
  });
  await runVerifyR2({ restore: values.restore, vaultPath: values.vault });
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
