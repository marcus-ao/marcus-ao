import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import type { R2MediaEntry } from '@/lib/content/assets';
import { digest } from '@/lib/content/catalog';
import type { R2Client } from '@/lib/media/r2-client';
import { runGcR2, runRetireMedia } from '../../scripts/media/gc-r2';
import { runR2Upload } from '../../scripts/media/r2-upload';
import { runVerifyR2 } from '../../scripts/media/verify-r2';
import { fixture } from '../fixtures/site';

function createStatefulMockR2() {
  const store = new Map<string, { body: Uint8Array; contentType: string; sha256: string; cacheControl: string }>();
  let activeHeads = 0;
  let maxConcurrentHeads = 0;

  const client: R2Client = {
    async headObject(key) {
      activeHeads++;
      if (activeHeads > maxConcurrentHeads) maxConcurrentHeads = activeHeads;
      await new Promise(resolve => setTimeout(resolve, 5));
      activeHeads--;
      const obj = store.get(key);
      if (!obj) return { exists: false };
      return {
        exists: true,
        bytes: obj.body.byteLength,
        contentType: obj.contentType,
        cacheControl: obj.cacheControl,
      };
    },
    async uploadImmutable(params) {
      const existing = store.get(params.key);
      if (existing && existing.body.byteLength === params.body.byteLength) {
        return { uploaded: false };
      }
      store.set(params.key, {
        body: new Uint8Array(params.body),
        contentType: params.contentType,
        sha256: params.sha256,
        cacheControl: 'public, max-age=31536000, immutable',
      });
      return { uploaded: true };
    },
    async deleteObject(key) {
      store.delete(key);
    },
  };

  return {
    client,
    store,
    get maxConcurrentHeads() { return maxConcurrentHeads; },
  };
}

test('media:upload 支持手动登记脱敏图片与沙箱 HTML、拦截黑名单与双源冲突', async t => {
  const site = await fixture(t);
  const workDir = await mkdtemp(path.join(tmpdir(), 'r2-upload-test-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const pngBytes = await sharp({
    create: { width: 40, height: 30, channels: 3, background: { r: 80, g: 160, b: 90 } },
  }).png().toBuffer();
  const pngFile = path.join(workDir, 'photo.png');
  const htmlFile = path.join(workDir, 'widget.html');
  await writeFile(pngFile, pngBytes);
  await writeFile(htmlFile, '<!doctype html><title>Widget</title><script>console.log(1)</script>');

  const mock = createStatefulMockR2();
  const logs: string[] = [];

  // 1. 上传图片并自动转码脱敏登记至 media-r2.json。
  const uploadedImg = await runR2Upload({
    repoRoot: site.root,
    filePath: pngFile,
    logicalKey: 'blog/manual/photo.png',
    uses: ['image'],
    r2Client: mock.client,
    log: line => logs.push(line),
  });
  assert.equal(uploadedImg.uploaded, true);
  assert.equal(uploadedImg.entry.origin, 'asset');
  assert.equal(uploadedImg.entry.width, 40);
  assert.equal(uploadedImg.entry.height, 30);

  // 2. 上传沙箱 HTML 强制 origin=sandbox 并打印 CSP 建议。
  const uploadedHtml = await runR2Upload({
    repoRoot: site.root,
    filePath: htmlFile,
    logicalKey: 'blog/manual/widget.html',
    uses: ['embed'],
    r2Client: mock.client,
    log: line => logs.push(line),
  });
  assert.equal(uploadedHtml.entry.origin, 'sandbox');
  assert.equal(uploadedHtml.entry.kind, 'html-sandbox');
  assert.ok(uploadedHtml.entry.r2Key.startsWith('sandbox/'));
  assert.ok(logs.some(line => line.includes("default-src 'none'") && line.includes('frame-ancestors https://www.marcusao.stream')));

  // 2b. 上传伪装后缀的 MP4/WebM/PDF 必被魔数校验拒绝，合法 PDF 输出未自动脱敏隐私提示。
  const fakeMp4 = path.join(workDir, 'fake.mp4');
  await writeFile(fakeMp4, '<html>not a video</html>');
  await assert.rejects(
    () => runR2Upload({
      repoRoot: site.root,
      filePath: fakeMp4,
      logicalKey: 'blog/manual/fake.mp4',
      uses: ['embed'],
      r2Client: mock.client,
      log: () => {},
    }),
    /MP4 文件头魔数校验失败/,
  );
  const validPdfFile = path.join(workDir, 'manual.pdf');
  await writeFile(validPdfFile, '%PDF-1.7\n%%EOF\n');
  const pdfLogs: string[] = [];
  await runR2Upload({
    repoRoot: site.root,
    filePath: validPdfFile,
    logicalKey: 'blog/manual/manual.pdf',
    uses: ['download'],
    r2Client: mock.client,
    log: line => pdfLogs.push(line),
  });
  assert.ok(pdfLogs.some(line => line.includes('ffmpeg -map_metadata -1 -c copy')));

  // 3. 拦截与本地 asset-approvals.json 的双源冲突。
  const webpFile = path.join(workDir, 'cover.webp');
  await writeFile(webpFile, await sharp(pngBytes).webp().toBuffer());
  await assert.rejects(
    () => runR2Upload({
      repoRoot: site.root,
      filePath: webpFile,
      logicalKey: 'blog/shared/cover.webp',
      uses: ['cover'],
      r2Client: mock.client,
      log: () => {},
    }),
    /双源冲突/,
  );

  // 4. 拦截 manifests/media-r2.json 大小写折叠键冲突。
  await assert.rejects(
    () => runR2Upload({
      repoRoot: site.root,
      filePath: pngFile,
      logicalKey: 'blog/manual/PHOTO.png',
      uses: ['image'],
      r2Client: mock.client,
      log: () => {},
    }),
    /大小写折叠冲突/,
  );

  // 5. 拦截非图片类型声明 image/cover 或普通下载类型声明 embed。
  const pdfFile = path.join(workDir, 'doc.pdf');
  const csvFile = path.join(workDir, 'table.csv');
  await writeFile(pdfFile, '%PDF-1.4\n%%EOF\n');
  await writeFile(csvFile, 'a,b\n1,2\n');
  await assert.rejects(
    () => runR2Upload({
      repoRoot: site.root,
      filePath: pdfFile,
      logicalKey: 'blog/manual/doc.pdf',
      uses: ['cover'],
      r2Client: mock.client,
      log: () => {},
    }),
    /非图片类型/,
  );
  await assert.rejects(
    () => runR2Upload({
      repoRoot: site.root,
      filePath: csvFile,
      logicalKey: 'blog/manual/table.csv',
      uses: ['embed'],
      r2Client: mock.client,
      log: () => {},
    }),
    /不支持声明 --use embed/,
  );
});

test('media:verify 受控并发对账并支持 --restore 从 Vault 确定性重建回灌', async t => {
  const site = await fixture(t);
  const vaultRoot = await mkdtemp(path.join(tmpdir(), 'r2-verify-vault-'));
  t.after(() => rm(vaultRoot, { recursive: true, force: true }));

  const mock = createStatefulMockR2();
  const entries: Record<string, R2MediaEntry> = {};

  // 生成 10 个对象验证并发度受控在 8 以内。
  await mkdir(path.join(vaultRoot, 'assets'), { recursive: true });
  for (let i = 0; i < 10; i++) {
    const raw = await sharp({
      create: { width: 16 + i, height: 16, channels: 3, background: { r: 20 * i, g: 50, b: 100 } },
    }).png().toBuffer();
    const srcPath = path.join(vaultRoot, `assets/pic-${i}.png`);
    await writeFile(srcPath, raw);
    const res = await runR2Upload({
      repoRoot: site.root,
      filePath: srcPath,
      logicalKey: `blog/batch/pic-${i}.png`,
      uses: ['image'],
      r2Client: mock.client,
      log: () => {},
    });
    entries[res.logicalKey] = res.entry;
  }

  const healthy = await runVerifyR2({
    repoRoot: site.root,
    r2Client: mock.client,
    log: () => {},
  });
  assert.equal(healthy.checked, 10);
  assert.equal(healthy.ok, 10);
  assert.ok(mock.maxConcurrentHeads <= 8, `并发度不应超过 8，实测 ${mock.maxConcurrentHeads}`);

  // 模拟远端缺失 1 个对象：不带 --restore 必报错，带 --restore 从 Vault 确定性重建回灌成功。
  const targetEntry = Object.values(entries)[0]!;
  mock.store.delete(targetEntry.r2Key);
  await assert.rejects(
    () => runVerifyR2({ repoRoot: site.root, r2Client: mock.client, log: () => {} }),
    /远端 R2 对象不存在/,
  );

  const restored = await runVerifyR2({
    repoRoot: site.root,
    restore: true,
    vaultPath: vaultRoot,
    r2Client: mock.client,
    log: () => {},
  });
  assert.equal(restored.restored.length, 1);
  assert.equal(mock.store.has(targetEntry.r2Key), true);
  assert.equal(mock.store.get(targetEntry.r2Key)?.sha256, targetEntry.sha256);

  // 命中 manifests/retired-paths.json 的缺失对象，即使传入 --restore 也严禁回灌。
  const [targetLogicalKey] = Object.keys(entries);
  assert.ok(targetLogicalKey);
  const suffix = targetLogicalKey.toLowerCase().split('/').slice(-2).join('/');
  await site.put('manifests/retired-paths.json', JSON.stringify([suffix], null, 2));
  mock.store.delete(targetEntry.r2Key);
  await assert.rejects(
    () => runVerifyR2({
      repoRoot: site.root,
      restore: true,
      vaultPath: vaultRoot,
      r2Client: mock.client,
      log: () => {},
    }),
    /retired-paths\.json/,
  );
  assert.equal(mock.store.has(targetEntry.r2Key), false);
});

test('media:gc 仅删 orphaned 对象且需确认，media:retire 双写黑名单、删文件并列出正文残留引用', async t => {
  const site = await fixture(t);
  const workDir = await mkdtemp(path.join(tmpdir(), 'r2-gc-retire-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const mock = createStatefulMockR2();
  const pdfPath = path.join(workDir, 'leak.pdf');
  const pdfBytes = Buffer.from('%PDF-1.4\n%sensitive-test\n%%EOF\n', 'utf8');
  await writeFile(pdfPath, pdfBytes);

  const uploaded = await runR2Upload({
    repoRoot: site.root,
    filePath: pdfPath,
    logicalKey: 'blog/笔记/leak.pdf',
    uses: ['download'],
    r2Client: mock.client,
    log: () => {},
  });

  // 同时加一条 orphaned 记录测试 GC。
  const mediaR2 = JSON.parse(await site.text('manifests/media-r2.json')) as Record<string, R2MediaEntry>;
  const orphanKey = 'blog/笔记/old.pdf';
  const orphanR2Key = 'media/blog/笔记/old.aaaaaaaa.pdf';
  mediaR2[orphanKey] = {
    r2Key: orphanR2Key,
    origin: 'asset',
    kind: 'pdf',
    sha256: 'a'.repeat(64),
    sourceSha256: 'b'.repeat(64),
    mime: 'application/pdf',
    bytes: 512,
    uses: ['download'],
    status: 'orphaned',
  };
  mock.store.set(orphanR2Key, {
    body: new Uint8Array(512),
    contentType: 'application/pdf',
    sha256: 'a'.repeat(64),
    cacheControl: 'public, max-age=31536000, immutable',
  });
  await site.put('manifests/media-r2.json', JSON.stringify(mediaR2, null, 2));

  // GC 取消时不删任何对象。
  const gcCancelled = await runGcR2({
    repoRoot: site.root,
    yes: false,
    confirm: async () => false,
    r2Client: mock.client,
    log: () => {},
  });
  assert.equal(gcCancelled.cancelled, true);
  assert.equal(mock.store.has(orphanR2Key), true);

  // GC 确认后仅删除 orphaned，保留 active。
  const gcDone = await runGcR2({
    repoRoot: site.root,
    yes: true,
    r2Client: mock.client,
    log: () => {},
  });
  assert.deepEqual(gcDone.deletedKeys, [orphanKey]);
  assert.equal(mock.store.has(orphanR2Key), false);
  assert.equal(mock.store.has(uploaded.entry.r2Key), true);

  // 在文章里插入对 leak.pdf 的引用，再执行紧急撤回 media:retire。
  const postRel = 'content/blog/笔记/入门 一.md';
  const prevPost = await site.text(postRel);
  await site.put(postRel, prevPost + '\n\n[下载敏感文档](leak.pdf)\n');

  const retireLogs: string[] = [];
  const retired = await runRetireMedia({
    repoRoot: site.root,
    logicalKey: 'blog/笔记/leak.pdf',
    r2Client: mock.client,
    log: line => retireLogs.push(line),
  });
  assert.equal(retired.deletedR2Key, uploaded.entry.r2Key);
  assert.ok(retired.addedHashes.includes(digest(pdfBytes)));
  assert.ok(retired.addedPaths.includes('笔记/leak.pdf'));
  assert.ok(retired.purgeUrl?.includes(encodeURIComponent('笔记')));
  assert.ok(retireLogs.some(line => line.includes('Purge Cache')));
  assert.equal(mock.store.has(uploaded.entry.r2Key), false);
  assert.ok(retired.residualReferences.some(ref => ref.file === postRel && ref.snippet.includes('leak.pdf')));

  // 确认本地文件撤回同样双写黑名单并删除本地文件。
  const localDataKey = 'blog/笔记/files/示例 数据.csv';
  const retiredLocal = await runRetireMedia({
    repoRoot: site.root,
    logicalKey: localDataKey,
    r2Client: mock.client,
    log: () => {},
  });
  assert.equal(retiredLocal.deletedLocalFile, true);
  assert.equal(existsSync(site.at('content/' + localDataKey)), false);
  const retiredHashes = JSON.parse(await site.text('manifests/retired-hashes.json')) as string[];
  const retiredPaths = JSON.parse(await site.text('manifests/retired-paths.json')) as string[];
  assert.ok(retiredHashes.includes(digest(pdfBytes)));
  assert.ok(retiredPaths.includes('笔记/leak.pdf'));
  assert.ok(retiredPaths.includes('files/示例 数据.csv'));
});

test('media:retire 严格拦截路径穿越与符号链接目录越界，绝不删除仓库外部文件', async t => {
  const site = await fixture(t);
  const outsideDir = await mkdtemp(path.join(tmpdir(), 'retire-outside-'));
  t.after(() => rm(outsideDir, { recursive: true, force: true }));

  const victimFile = path.join(outsideDir, 'victim.txt');
  const victimContent = 'DO_NOT_DELETE';
  await writeFile(victimFile, victimContent);

  const mock = createStatefulMockR2();

  // 1. 相对路径穿越与根目录穿越均立即拒绝。
  for (const traversal of ['../../victim.txt', '/../victim.txt', '//victim.txt', 'blog/../victim.txt', 'blog/.hidden/a.png']) {
    await assert.rejects(
      () => runRetireMedia({ repoRoot: site.root, logicalKey: traversal, r2Client: mock.client, log: () => {} }),
      /无效的撤回资源逻辑路径/,
    );
  }

  // 2. 在 content/blog 下构造指向外部目录的符号链接目录，尝试撤回其中文件必须被拒且外部文件不被删除。
  const linkDir = site.at('content/blog/escape-dir');
  await symlink(outsideDir, linkDir);
  await assert.rejects(
    () => runRetireMedia({
      repoRoot: site.root,
      logicalKey: 'blog/escape-dir/victim.txt',
      r2Client: mock.client,
      log: () => {},
    }),
    /符号链接/,
  );
  assert.equal(existsSync(victimFile), true);
  assert.equal(await readFile(victimFile, 'utf8'), victimContent);
});
