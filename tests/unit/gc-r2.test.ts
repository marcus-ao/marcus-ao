import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { R2MediaEntry } from '@/lib/content/assets';
import { digest } from '@/lib/content/catalog';
import type { R2Client } from '@/lib/media/r2-client';
import { normalizeGcR2CliArgs, runGcR2, runRetireMedia } from '../../scripts/media/gc-r2';
import { normalizeCliArgs } from '../../scripts/publish/shared';

test('runGcR2({ dryRun: true }) 仅汇总孤立对象与预计释放字节，不删 R2、不弹确认且不改写清单', async t => {
  const repoRoot = await mkdtemp(path.join(tmpdir(), 'gc-r2-dryrun-'));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));

  const manifestDir = path.join(repoRoot, 'manifests');
  await mkdir(manifestDir, { recursive: true });
  const manifestPath = path.join(manifestDir, 'media-r2.json');
  const entries: Record<string, R2MediaEntry> = {
    'blog/keep/active.webp': {
      r2Key: 'media/blog/keep/active.11111111.webp',
      origin: 'asset',
      kind: 'image',
      sha256: '1'.repeat(64),
      sourceSha256: '2'.repeat(64),
      mime: 'image/webp',
      bytes: 1200,
      width: 100,
      height: 100,
      uses: ['image'],
      status: 'active',
    },
    'blog/old/orphan-a.gif': {
      r2Key: 'media/blog/old/orphan-a.aaaaaaaa.gif',
      origin: 'asset',
      kind: 'animated-image',
      sha256: 'a'.repeat(64),
      sourceSha256: 'b'.repeat(64),
      mime: 'image/gif',
      bytes: 2048,
      width: 64,
      height: 64,
      uses: ['image'],
      status: 'orphaned',
    },
    'blog/old/orphan-b.mp4': {
      r2Key: 'media/blog/old/orphan-b.cccccccc.mp4',
      origin: 'asset',
      kind: 'video',
      sha256: 'c'.repeat(64),
      sourceSha256: 'd'.repeat(64),
      mime: 'video/mp4',
      bytes: 4096,
      uses: ['embed'],
      status: 'orphaned',
    },
  };
  const originalManifest = JSON.stringify(entries, null, 2) + '\n';
  await writeFile(manifestPath, originalManifest, 'utf8');

  let deleteCalls = 0;
  let confirmCalls = 0;
  const mockR2: R2Client = {
    async headObject() {
      throw new Error('dry-run 不应调用 headObject');
    },
    async uploadImmutable() {
      throw new Error('dry-run 不应调用 uploadImmutable');
    },
    async deleteObject() {
      deleteCalls += 1;
      throw new Error('dry-run 不应调用 deleteObject');
    },
  };

  const logs: string[] = [];
  const result = await runGcR2({
    repoRoot,
    dryRun: true,
    r2Client: mockR2,
    confirm: async () => {
      confirmCalls += 1;
      return true;
    },
    log: line => logs.push(line),
  });

  assert.deepEqual(result, {
    orphanedCount: 2,
    deletedKeys: [],
    freedBytes: 6144,
    cancelled: false,
  });
  assert.equal(deleteCalls, 0);
  assert.equal(confirmCalls, 0);
  assert.equal(await readFile(manifestPath, 'utf8'), originalManifest);
  assert.ok(logs.some(line => line.includes('dry-run')));
});

test('normalizeCliArgs 仅剥离单个前导 --，保留后续 -- 作为位置参数分隔符', () => {
  assert.deepEqual(normalizeCliArgs(['--', '--dry-run']), ['--dry-run']);
  assert.deepEqual(normalizeCliArgs(['--', '--dry-run', '--', 'pos']), ['--dry-run', '--', 'pos']);
  assert.deepEqual(normalizeCliArgs(['--retire', '--', '--literal-key']), ['--retire', '--', '--literal-key']);
  assert.deepEqual(normalizeCliArgs(['--dry-run']), ['--dry-run']);
});

test('normalizeGcR2CliArgs 兼容 media:retire -- --dry-run 透传并保留双 -- 分隔', () => {
  assert.deepEqual(normalizeGcR2CliArgs(['--retire', '--', '--dry-run']), ['--retire', '--dry-run']);
  assert.deepEqual(normalizeGcR2CliArgs(['--retire', '--', 'blog/post/a.png']), ['--retire', 'blog/post/a.png']);
  assert.deepEqual(normalizeGcR2CliArgs(['--retire', '--', '--', '--literal']), ['--retire', '--', '--literal']);
  assert.deepEqual(normalizeGcR2CliArgs(['--', '--dry-run']), ['--dry-run']);
});

test('runRetireMedia 按大小写折叠查找规范键，清理磁盘/本地与 R2 清单并把 sourceSha256 写入黑名单', async t => {
  const repoRoot = await mkdtemp(path.join(tmpdir(), 'gc-r2-retire-casefold-'));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));

  const manifestDir = path.join(repoRoot, 'manifests');
  const contentDir = path.join(repoRoot, 'content/blog/Demo');
  await mkdir(manifestDir, { recursive: true });
  await mkdir(contentDir, { recursive: true });

  const localBytes = Buffer.from('local-secret-webp-bytes');
  const localSha = digest(localBytes);
  const localSourceSha = digest('original-unoptimized-source-bytes');
  const canonicalLocalKey = 'blog/Demo/SecretPhoto.png.webp';
  await writeFile(path.join(repoRoot, 'content', canonicalLocalKey), localBytes);
  await writeFile(
    path.join(manifestDir, 'asset-approvals.json'),
    JSON.stringify({
      [canonicalLocalKey]: {
        sha256: localSha,
        sourceSha256: localSourceSha,
        uses: ['image'],
      },
    }, null, 2) + '\n',
  );

  const canonicalR2Key = 'blog/Demo/SecretClip.gif';
  const r2Sha = 'e'.repeat(64);
  const r2SourceSha = 'f'.repeat(64);
  const r2ObjectKey = 'media/blog/Demo/SecretClip.eeeeeeee.gif';
  await writeFile(
    path.join(manifestDir, 'media-r2.json'),
    JSON.stringify({
      [canonicalR2Key]: {
        r2Key: r2ObjectKey,
        origin: 'asset',
        kind: 'animated-image',
        sha256: r2Sha,
        sourceSha256: r2SourceSha,
        mime: 'image/gif',
        bytes: 1024,
        width: 32,
        height: 32,
        uses: ['image'],
        status: 'active',
      },
    }, null, 2) + '\n',
  );

  const deletedR2Objects: string[] = [];
  const mockR2: R2Client = {
    async headObject() {
      return { exists: false };
    },
    async uploadImmutable() {
      return { uploaded: false };
    },
    async deleteObject(key) {
      deletedR2Objects.push(key);
    },
  };

  // 1. 传入全小写路径撤回含大写规范键的本地资源。
  const localResult = await runRetireMedia({
    repoRoot,
    logicalKey: 'blog/demo/secretphoto.png.webp',
    r2Client: mockR2,
    log: () => {},
  });
  assert.equal(localResult.deletedLocalFile, true);
  assert.equal(existsSync(path.join(repoRoot, 'content', canonicalLocalKey)), false);
  const approvalsAfter = JSON.parse(await readFile(path.join(manifestDir, 'asset-approvals.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(approvalsAfter), []);

  // 2. 传入全小写路径撤回含大写规范键的 R2 资源。
  const r2Result = await runRetireMedia({
    repoRoot,
    logicalKey: 'blog/demo/secretclip.gif',
    r2Client: mockR2,
    log: () => {},
  });
  assert.equal(r2Result.deletedR2Key, r2ObjectKey);
  assert.deepEqual(deletedR2Objects, [r2ObjectKey]);
  const mediaR2After = JSON.parse(await readFile(path.join(manifestDir, 'media-r2.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(mediaR2After), []);

  // 校验所有成品与 sourceSha256 均已持久化至 retired-hashes.json。
  const retiredHashes = JSON.parse(await readFile(path.join(manifestDir, 'retired-hashes.json'), 'utf8')) as string[];
  assert.ok(retiredHashes.includes(localSha));
  assert.ok(retiredHashes.includes(localSourceSha));
  assert.ok(retiredHashes.includes(r2Sha));
  assert.ok(retiredHashes.includes(r2SourceSha));
});
