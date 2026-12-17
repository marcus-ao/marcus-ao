import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { digest } from '@/lib/content/catalog';
import { optimizeAndSanitizeImage } from '@/lib/media/image-optimize';
import type { R2Client } from '@/lib/media/r2-client';
import type { R2MediaEntry } from '@/lib/content/assets';
import { runPublishPrep } from '../../scripts/publish/prep';
import { fixture } from '../fixtures/site';

function createMockR2() {
  const objects = new Map<string, { body: Uint8Array; contentType: string; sha256: string }>();
  let putCalls = 0;
  let deleteCalls = 0;

  const client: R2Client = {
    async headObject(key) {
      const item = objects.get(key);
      if (!item) return { exists: false };
      return {
        exists: true,
        bytes: item.body.byteLength,
        contentType: item.contentType,
        cacheControl: 'public, max-age=31536000, immutable',
      };
    },
    async uploadImmutable(params) {
      const existing = objects.get(params.key);
      if (existing && existing.body.byteLength === params.body.byteLength) {
        return { uploaded: false };
      }
      putCalls++;
      objects.set(params.key, {
        body: new Uint8Array(params.body),
        contentType: params.contentType,
        sha256: params.sha256,
      });
      return { uploaded: true };
    },
    async deleteObject(key) {
      deleteCalls++;
      objects.delete(key);
    },
  };

  return {
    client,
    objects,
    get putCalls() { return putCalls; },
    get deleteCalls() { return deleteCalls; },
    resetCounters() {
      putCalls = 0;
      deleteCalls = 0;
    },
  };
}

async function makeTestPng(width = 32, height = 24, r = 64, g = 128, b = 200): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r, g, b } },
  }).png().toBuffer();
}

async function makeAnimatedGif(): Promise<Buffer> {
  const width = 8;
  const height = 8;
  const raw = Buffer.alloc(width * height * 2 * 4);
  for (let i = 0; i < width * height; i++) {
    raw[i * 4] = 255; raw[i * 4 + 3] = 255;
  }
  for (let i = width * height; i < width * height * 2; i++) {
    raw[i * 4 + 2] = 255; raw[i * 4 + 3] = 255;
  }
  return sharp(raw, { raw: { width, height: height * 2, channels: 4, pageHeight: height } }).gif().toBuffer();
}

async function snapshotDir(root: string): Promise<Map<string, { mtimeMs: number; sha256: string }>> {
  const map = new Map<string, { mtimeMs: number; sha256: string }>();
  async function walk(rel: string) {
    const entries = await readdir(path.join(root, rel), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      const abs = path.join(root, next);
      if (entry.isDirectory()) {
        await walk(next);
      } else if (entry.isFile()) {
        const stat = await lstat(abs);
        map.set(next, { mtimeMs: stat.mtimeMs, sha256: digest(await readFile(abs)) });
      }
    }
  }
  await walk('');
  return map;
}

test('publish:prep 保持 Vault 100% 只读脱敏、O(1) 增量幂等、保留代码块原文、支持撤稿与 orphaned 自动恢复', async t => {
  const site = await fixture(t);
  const vaultRoot = await mkdtemp(path.join(tmpdir(), 'mock-obsidian-vault-'));
  t.after(() => rm(vaultRoot, { recursive: true, force: true }));

  const heroPng = await makeTestPng(48, 32, 30, 140, 210);
  const animGif = await makeAnimatedGif();

  // 构建隔离 Mock Vault：含私人草稿、隐藏目录、公开笔记、代码块示例、管道符尺寸与动图。
  await mkdir(path.join(vaultRoot, '.obsidian'), { recursive: true });
  await writeFile(path.join(vaultRoot, '.obsidian/workspace.json'), '{"secret":"ignored"}');
  await mkdir(path.join(vaultRoot, 'private-journal'), { recursive: true });
  await writeFile(
    path.join(vaultRoot, 'private-journal/Private Idea.md'),
    '---\ntitle: 绝密日记\nsecret_note: TOP_SECRET\n---\n\n绝对不能公开的内容。\n',
  );
  await mkdir(path.join(vaultRoot, '01-writing/articles/hello-obsidian'), { recursive: true });
  await writeFile(path.join(vaultRoot, '01-writing/articles/hello-obsidian/hero.png'), heroPng);
  await writeFile(path.join(vaultRoot, '01-writing/articles/hello-obsidian/anim.gif'), animGif);

  const notePath = path.join(vaultRoot, '01-writing/articles/hello-obsidian.md');
  const noteMarkdown = [
    '---',
    'publish: true',
    'publish_section: blog',
    'publish_slug: hello-obsidian',
    'title: Obsidian 原子发稿测试',
    'description: 验证只读扫描与增量复用',
    'date: "2026-04-02"',
    'tags:',
    '  - Obsidian',
    'image: "[[hero.png]]"',
    'aliases:',
    '  - 私人别名',
    'secret_note: NEVER_LEAK',
    'rating: 5',
    '---',
    '',
    '欢迎阅读 [[/share/reading-list|读书清单]]。',
    '',
    '![[hero.png|600]]',
    '',
    '![[hero.png|架构图|600x400]]',
    '',
    '![[anim.gif|动图演示]]',
    '',
    '```markdown',
    '![示例保留](hero.png)',
    '![[hero.png|600]]',
    '[[Private Idea]]',
    '```',
    '',
  ].join('\n');
  await writeFile(notePath, noteMarkdown);

  const beforeVault = await snapshotDir(vaultRoot);
  const mockR2 = createMockR2();
  let optimizeCalls = 0;
  const spyOptimize: typeof optimizeAndSanitizeImage = async (key, bytes, opts) => {
    optimizeCalls++;
    return optimizeAndSanitizeImage(key, bytes, opts);
  };

  // 第一次运行：写入公开文章 + 本地 WebP + 上传动图至 R2。
  const first = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    optimizeImage: spyOptimize,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.equal(first.cancelled, false);
  assert.equal(first.noChanges, false);
  assert.equal(first.uploadedCount, 1);
  assert.equal(optimizeCalls, 2); // hero.png + anim.gif
  assert.equal(mockR2.putCalls, 1);
  assert.equal(existsSync(site.at('build/publish-stage')), false);

  // 1. 验证 Vault 100% 只读（全部文件的 mtime 与 SHA-256 零变化）。
  const afterVault = await snapshotDir(vaultRoot);
  assert.deepEqual(afterVault, beforeVault);

  // 2. 验证隐私脱敏、代码块原文保留、管道符尺寸剥离、obsidian-managed 零明文路径。
  const publishedMd = await site.text('content/blog/hello-obsidian.md');
  assert.doesNotMatch(publishedMd, /NEVER_LEAK|私人别名|rating:|publish_section|publish_slug|Private Idea_LEAK/);
  assert.ok(publishedMd.includes('```markdown\n![示例保留](hero.png)\n![[hero.png|600]]\n[[Private Idea]]\n```'));
  assert.ok(publishedMd.includes('![[hello-obsidian/hero.png.webp]]'));
  assert.ok(publishedMd.includes('![[hello-obsidian/hero.png.webp|架构图]]'));
  assert.ok(!publishedMd.includes('hello-obsidian/hero.png.webp|600'));
  assert.ok(!existsSync(site.at('content/blog/Private Idea.md')));

  const managedRaw = await site.text('manifests/obsidian-managed.json');
  assert.doesNotMatch(managedRaw, /01-writing|hello-obsidian\.md/);
  assert.ok(managedRaw.includes(digest('01-writing/articles/hello-obsidian.md')));

  // 编译后的正文无 <figcaption>600</figcaption>，且保留“架构图”。
  const manifest = JSON.parse(await site.text('build/content/manifest.json')) as { bodies: Record<string, string> };
  const bodyHash = manifest.bodies['blog/hello-obsidian']!;
  const body = JSON.parse(await site.text(`build/content/bodies/${bodyHash}.json`)) as { contentHtml: string };
  assert.doesNotMatch(body.contentHtml, /<figcaption[^>]*>600/);
  assert.ok(body.contentHtml.includes('<figcaption class="markdown-figure-caption">架构图</figcaption>'));

  // 3. 连续运行第二次：O(1) 增量幂等，转码次数为 0，R2 PutObject 为 0，所有清单与 .md 字节级不变。
  const approvalsBefore = await site.text('manifests/asset-approvals.json');
  const mediaR2Before = await site.text('manifests/media-r2.json');
  optimizeCalls = 0;
  mockR2.resetCounters();

  const second = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    optimizeImage: spyOptimize,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.equal(second.noChanges, true);
  assert.equal(optimizeCalls, 0);
  assert.equal(mockR2.putCalls, 0);
  assert.equal(await site.text('content/blog/hello-obsidian.md'), publishedMd);
  assert.equal(await site.text('manifests/asset-approvals.json'), approvalsBefore);
  assert.equal(await site.text('manifests/media-r2.json'), mediaR2Before);

  // 4. 撤稿闭环：改为 publish: false 后删除本地 .md 与独占小图，并将独占 R2 条目标为 orphaned（不删远端对象）。
  await writeFile(notePath, noteMarkdown.replace('publish: true', 'publish: false'));
  const retracted = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    optimizeImage: spyOptimize,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.deepEqual(retracted.retractedPosts, ['blog/hello-obsidian']);
  assert.equal(existsSync(site.at('content/blog/hello-obsidian.md')), false);
  assert.equal(existsSync(site.at('content/blog/hello-obsidian/hero.png.webp')), false);
  assert.equal(mockR2.deleteCalls, 0);
  const mediaAfterRetract = JSON.parse(await site.text('manifests/media-r2.json')) as Record<string, R2MediaEntry>;
  assert.equal(mediaAfterRetract['blog/hello-obsidian/anim.gif']?.status, 'orphaned');

  // 5. 重新发布已撤稿笔记：orphaned R2 条目自动恢复为 active，且零重复上传！
  await writeFile(notePath, noteMarkdown);
  optimizeCalls = 0;
  mockR2.resetCounters();
  const restored = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    optimizeImage: spyOptimize,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.equal(restored.uploadedCount, 0);
  assert.equal(mockR2.putCalls, 0);
  assert.equal(optimizeCalls, 1); // 仅重编本地已删的 hero.png，R2 anim.gif 直接 O(1) 恢复
  const mediaAfterRestore = JSON.parse(await site.text('manifests/media-r2.json')) as Record<string, R2MediaEntry>;
  assert.equal(mediaAfterRestore['blog/hello-obsidian/anim.gif']?.status, 'active');
});

test('防串稿歧义、未公开 WikiLink、越界符号链接、黑名单与人工取消/dry-run 均按规范阻断', async t => {
  const site = await fixture(t);
  const vaultRoot = await mkdtemp(path.join(tmpdir(), 'mock-vault-guards-'));
  const outsideFile = path.join(tmpdir(), `outside-secret-${process.pid}.png`);
  t.after(async () => {
    await rm(vaultRoot, { recursive: true, force: true });
    await rm(outsideFile, { force: true });
  });

  const pngA = await makeTestPng(20, 20, 10, 20, 30);
  const pngB = await makeTestPng(20, 20, 200, 100, 50);
  await writeFile(outsideFile, pngA);

  await mkdir(path.join(vaultRoot, 'private-dir'), { recursive: true });
  await mkdir(path.join(vaultRoot, 'shared-dir'), { recursive: true });
  await mkdir(path.join(vaultRoot, 'blog'), { recursive: true });
  await writeFile(path.join(vaultRoot, 'private-dir/chart.png'), pngA);
  await writeFile(path.join(vaultRoot, 'shared-dir/chart.png'), pngB);
  await writeFile(path.join(vaultRoot, 'private-dir/Private Idea.md'), '# Private\n');

  const baseHeader = [
    '---',
    'publish: true',
    'title: 安全测试',
    'date: "2026-04-02"',
    '---',
    '',
  ].join('\n');
  const notePath = path.join(vaultRoot, 'blog/guard-post.md');
  const mockR2 = createMockR2();

  // 1. 同名短文件名歧义阻断。
  await writeFile(notePath, baseHeader + '![[chart.png]]\n');
  await assert.rejects(
    () => runPublishPrep({ repoRoot: site.root, vaultPath: vaultRoot, yes: true, r2Client: mockR2.client, log: () => {} }),
    /歧义.*private-dir\/chart\.png.*shared-dir\/chart\.png/,
  );

  // 2. 未标 publish: true 的 WikiLink 报错并指出行号。
  await writeFile(notePath, baseHeader + '第一行\n\n参考 [[Private Idea]]。\n');
  await assert.rejects(
    () => runPublishPrep({ repoRoot: site.root, vaultPath: vaultRoot, yes: true, r2Client: mockR2.client, log: () => {} }),
    /blog\/guard-post\.md:8 \[WikiLink\] 指向未标 publish: true 的私人笔记/,
  );

  // 3. 指向 Vault 外部的符号链接附件立即拒绝。
  const symlinkPath = path.join(vaultRoot, 'blog/evil-link.png');
  await symlink(outsideFile, symlinkPath);
  await writeFile(notePath, baseHeader + '![越界](./evil-link.png)\n');
  await assert.rejects(
    () => runPublishPrep({ repoRoot: site.root, vaultPath: vaultRoot, yes: true, r2Client: mockR2.client, log: () => {} }),
    /符号链接/,
  );
  await rm(symlinkPath);

  // 4. Vault 路径与仓库目录重叠拒绝。
  await assert.rejects(
    () => runPublishPrep({ repoRoot: site.root, vaultPath: site.at('content'), yes: true, r2Client: mockR2.client, log: () => {} }),
    /重叠或嵌套/,
  );

  // 5. 命中 retired-hashes.json 在审阅前立即阻断。
  await writeFile(path.join(vaultRoot, 'blog/unique.png'), pngA);
  await writeFile(notePath, baseHeader + '![[unique.png]]\n');
  await site.put('manifests/retired-hashes.json', JSON.stringify([digest(pngA)], null, 2));
  await assert.rejects(
    () => runPublishPrep({ repoRoot: site.root, vaultPath: vaultRoot, yes: true, r2Client: mockR2.client, log: () => {} }),
    /黑名单/,
  );
  await site.put('manifests/retired-hashes.json', '[]\n');

  // 6. 人工审阅输入 n 取消：R2 上传为 0、content/ 零改动、build/publish-stage 已清理。
  const gifBytes = await makeAnimatedGif();
  await writeFile(path.join(vaultRoot, 'blog/anim.gif'), gifBytes);
  await writeFile(notePath, baseHeader + '![[unique.png]]\n\n![[anim.gif]]\n');
  const cancelled = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: false,
    confirm: async () => false,
    r2Client: mockR2.client,
    log: () => {},
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(mockR2.putCalls, 0);
  assert.equal(existsSync(site.at('content/blog/guard-post.md')), false);
  assert.equal(existsSync(site.at('build/publish-stage')), false);

  // 7. --dry-run 同样零写入、零上传且清理暂存区。
  const preview = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    dryRun: true,
    r2Client: mockR2.client,
    log: () => {},
  });
  assert.equal(preview.dryRun, true);
  assert.equal(mockR2.putCalls, 0);
  assert.equal(existsSync(site.at('content/blog/guard-post.md')), false);
  assert.equal(existsSync(site.at('build/publish-stage')), false);

  // 8. 暂存互斥锁 build/publish-stage 已存在时拒绝并发运行。
  await mkdir(site.at('build/publish-stage'), { recursive: true });
  await assert.rejects(
    () => runPublishPrep({ repoRoot: site.root, vaultPath: vaultRoot, yes: true, r2Client: mockR2.client, log: () => {} }),
    /build\/publish-stage 已存在/,
  );
  await rm(site.at('build/publish-stage'), { recursive: true, force: true });

  // 9. 阈值调低迁移（本地 -> R2）不触发双源冲突，且全站构建通过。
  const firstLocal = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.equal(firstLocal.cancelled, false);
  const migrated = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    maxLocalBytes: 10,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.ok(migrated.uploadedCount >= 1);
  const approvalsAfterMigrate = JSON.parse(await site.text('manifests/asset-approvals.json')) as Record<string, unknown>;
  const mediaR2AfterMigrate = JSON.parse(await site.text('manifests/media-r2.json')) as Record<string, R2MediaEntry>;
  const migratedKey = Object.keys(mediaR2AfterMigrate).find(k => k.startsWith('blog/guard-post/unique.png'));
  assert.ok(migratedKey);
  assert.equal(approvalsAfterMigrate[migratedKey], undefined);

  // 10. 阈值调高回迁本地时，显式输出脱离 media-r2.json 管理的 r2Key 清理提醒。
  const migrateBackLogs: string[] = [];
  const migratedBack = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    maxLocalBytes: 1_048_576,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: line => migrateBackLogs.push(line),
  });
  assert.equal(migratedBack.detachedR2Keys.length, 1);
  assert.ok(migrateBackLogs.some(line => line.includes(migratedBack.detachedR2Keys[0]!)));
});

test('父路径托管文章更新/撤稿不误删嵌套子目录存量资产，且本地复用同步刷新 uses', async t => {
  const site = await fixture(t);
  const vaultRoot = await mkdtemp(path.join(tmpdir(), 'mock-vault-nested-'));
  t.after(() => rm(vaultRoot, { recursive: true, force: true }));

  const keepPng = await makeTestPng(24, 24, 90, 180, 120);
  const parentPng = await makeTestPng(28, 28, 120, 80, 200);

  // 构造未托管的存量嵌套子目录文章 blog/notes/sub-guide 及其本地图与 R2 图。
  const nestedLocalKey = 'blog/notes/sub-guide/keep.png';
  await site.put('content/' + nestedLocalKey, keepPng);
  site.approvals[nestedLocalKey] = { sha256: digest(keepPng), uses: ['image'] };
  await site.approve();
  await site.put(
    'content/blog/notes/sub-guide.md',
    ['---', 'status: published', 'title: 嵌套存量指南', 'date: "2026-03-01"', '---', '', '![保留图](sub-guide/keep.png)', ''].join('\n'),
  );
  const nestedR2Key = 'blog/notes/sub-guide/keep-r2.gif';
  await site.put(
    'manifests/media-r2.json',
    JSON.stringify({
      [nestedR2Key]: {
        r2Key: 'media/blog/notes/sub-guide/keep-r2.11111111.gif',
        origin: 'asset',
        kind: 'animated-image',
        sha256: '1'.repeat(64),
        sourceSha256: '2'.repeat(64),
        mime: 'image/gif',
        bytes: 4096,
        width: 16,
        height: 16,
        uses: ['image'],
        status: 'active',
      },
    }, null, 2),
  );

  // 在 Vault 发布父路径文章 blog/notes（封面+正文图共用 parent.png）。
  await mkdir(path.join(vaultRoot, 'blog/notes'), { recursive: true });
  await writeFile(path.join(vaultRoot, 'blog/notes/parent.png'), parentPng);
  const parentNotePath = path.join(vaultRoot, 'blog/notes.md');
  await writeFile(
    parentNotePath,
    [
      '---',
      'publish: true',
      'title: 父路径托管文章',
      'date: "2026-04-02"',
      'image: "[[parent.png]]"',
      '---',
      '',
      '![[parent.png]]',
      '',
    ].join('\n'),
  );

  const mockR2 = createMockR2();
  await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });

  // 1. 本地复用刷新 uses：去掉封面仅保留正文引用后，approvals.uses 不应再残留 cover。
  await writeFile(
    parentNotePath,
    ['---', 'publish: true', 'title: 父路径托管文章', 'date: "2026-04-02"', '---', '', '![[parent.png]]', ''].join('\n'),
  );
  await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  const approvalsAfterUnCover = JSON.parse(await site.text('manifests/asset-approvals.json')) as Record<string, { uses: string[] }>;
  const parentKey = Object.keys(approvalsAfterUnCover).find(k => k.startsWith('blog/notes/parent.png'));
  assert.ok(parentKey);
  assert.deepEqual(approvalsAfterUnCover[parentKey]?.uses, ['image']);

  // 2. 撤稿父路径托管文章 blog/notes 后，嵌套子目录文章的本地文件、approvals 与 R2 active 状态必须完好无损。
  await writeFile(
    parentNotePath,
    ['---', 'publish: false', 'title: 父路径托管文章', 'date: "2026-04-02"', '---', '', '已撤稿', ''].join('\n'),
  );
  await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });

  assert.equal(existsSync(site.at('content/' + nestedLocalKey)), true);
  const approvalsAfterRetract = JSON.parse(await site.text('manifests/asset-approvals.json')) as Record<string, unknown>;
  assert.ok(approvalsAfterRetract[nestedLocalKey]);
  const mediaR2AfterRetract = JSON.parse(await site.text('manifests/media-r2.json')) as Record<string, R2MediaEntry>;
  assert.equal(mediaR2AfterRetract[nestedR2Key]?.status, 'active');
});

test('拦截隐藏目录相对路径绕过、私密草稿正文 publish:true 不误报、支持链接包裹图片并阻断不可嵌入下载类型', async t => {
  const site = await fixture(t);
  const vaultRoot = await mkdtemp(path.join(tmpdir(), 'mock-vault-edges-'));
  t.after(() => rm(vaultRoot, { recursive: true, force: true }));

  const badgePng = await makeTestPng(24, 24, 240, 120, 40);
  await mkdir(path.join(vaultRoot, '.trash'), { recursive: true });
  await writeFile(path.join(vaultRoot, '.trash/secret.png'), badgePng);

  // 私密草稿含损坏 YAML 且正文有 `publish: true` 示例，绝不能阻断其他公开笔记发稿。
  await mkdir(path.join(vaultRoot, 'drafts'), { recursive: true });
  await writeFile(
    path.join(vaultRoot, 'drafts/broken-private.md'),
    ['---', 'title: [unclosed yaml', '---', '', '文档示例：', 'publish: true', ''].join('\n'),
  );

  await mkdir(path.join(vaultRoot, 'blog'), { recursive: true });
  await writeFile(path.join(vaultRoot, 'blog/badge.png'), badgePng);
  await writeFile(path.join(vaultRoot, 'blog/data.csv'), 'a,b\n1,2\n');
  await writeFile(path.join(vaultRoot, 'blog/data.json'), '{"a":1}\n');

  const notePath = path.join(vaultRoot, 'blog/edge-post.md');
  const header = ['---', 'publish: true', 'title: 边界测试', 'date: "2026-04-02"', '---', ''].join('\n');
  const mockR2 = createMockR2();

  // 1. 相对路径指向 .trash 隐藏目录必须被拒。
  await writeFile(notePath, header + '![泄露](../.trash/secret.png)\n');
  await assert.rejects(
    () => runPublishPrep({ repoRoot: site.root, vaultPath: vaultRoot, yes: true, r2Client: mockR2.client, log: () => {} }),
    /隐藏段/,
  );

  // 2. 不可嵌入的下载类型（CSV / JSON）使用嵌入语法在 Step 2 审阅前即报错阻断。
  for (const badEmbed of ['![[data.csv]]', '![表格](data.json)']) {
    await writeFile(notePath, header + badEmbed + '\n');
    await assert.rejects(
      () => runPublishPrep({ repoRoot: site.root, vaultPath: vaultRoot, yes: true, r2Client: mockR2.client, log: () => {} }),
      /改用普通下载链接/,
    );
  }

  // 3. 链接包裹图片 [![badge](badge.png)](https://example.invalid) 正常同步并改写路径，同时跳过链接内 [[Private]] 展开。
  await writeFile(
    notePath,
    header + '[![徽章](badge.png)](https://example.invalid) 与 [[[未公开]]](https://example.invalid)\n',
  );
  const done = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.equal(done.cancelled, false);
  const md = await site.text('content/blog/edge-post.md');
  assert.match(md, /\[!\[徽章\]\(edge-post\/badge\.png(?:\.webp)?\)\]\(https:\/\/example\.invalid\)/);
  assert.equal(existsSync(site.at('content/blog/edge-post/badge.png.webp')) || existsSync(site.at('content/blog/edge-post/badge.png')), true);
});

test('本地与 R2 附件仅改大小写重跑不误删、无大小写冲突且 buildContent 通过；本地复用命中黑名单立即阻断', async t => {
  const site = await fixture(t);
  const vaultRoot = await mkdtemp(path.join(tmpdir(), 'mock-vault-casefold-'));
  t.after(() => rm(vaultRoot, { recursive: true, force: true }));

  const localWebp = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#2288cc' } })
    .webp()
    .toBuffer();
  const animGif = await makeAnimatedGif();

  await mkdir(path.join(vaultRoot, 'blog/case-post'), { recursive: true });
  await writeFile(path.join(vaultRoot, 'blog/case-post/Hero.webp'), localWebp);
  await writeFile(path.join(vaultRoot, 'blog/case-post/Anim.gif'), animGif);

  const notePath = path.join(vaultRoot, 'blog/case-post.md');
  const makeMd = (imgName: string, gifName: string) => [
    '---',
    'publish: true',
    'title: 大小写重命名回归',
    'date: "2026-04-02"',
    '---',
    '',
    `![[${imgName}]]`,
    '',
    `![[${gifName}]]`,
    '',
  ].join('\n');
  await writeFile(notePath, makeMd('Hero.webp', 'Anim.gif'));

  const mockR2 = createMockR2();
  await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.equal(existsSync(site.at('content/blog/case-post/Hero.webp')), true);

  // 1. 仅改附件大小写（Hero.webp -> hero.webp，Anim.gif -> anim.gif），通过两步删写兼容大小写不敏感 APFS。
  await rm(path.join(vaultRoot, 'blog/case-post/Hero.webp'));
  await writeFile(path.join(vaultRoot, 'blog/case-post/hero.webp'), localWebp);
  await rm(path.join(vaultRoot, 'blog/case-post/Anim.gif'));
  await writeFile(path.join(vaultRoot, 'blog/case-post/anim.gif'), animGif);
  await writeFile(notePath, makeMd('hero.webp', 'anim.gif'));

  const renamed = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.equal(renamed.cancelled, false);
  assert.equal(renamed.noChanges, false);

  // 本地附件必须完好存在，目录项呈小写新大小写，asset-approvals.json 仅保留新键。
  const diskEntries = await readdir(site.at('content/blog/case-post'));
  assert.deepEqual(diskEntries, ['hero.webp']);
  const approvals = JSON.parse(await site.text('manifests/asset-approvals.json')) as Record<string, unknown>;
  assert.ok(approvals['blog/case-post/hero.webp']);
  assert.equal(approvals['blog/case-post/Hero.webp'], undefined);

  // R2 清单仅保留新键且无大小写冲突的 orphaned 旧键，旧 r2Key 记入 detachedR2Keys。
  const mediaR2 = JSON.parse(await site.text('manifests/media-r2.json')) as Record<string, R2MediaEntry>;
  assert.equal(mediaR2['blog/case-post/anim.gif']?.status, 'active');
  assert.equal(mediaR2['blog/case-post/Anim.gif'], undefined);
  assert.ok(renamed.detachedR2Keys.some(key => key.includes('case-post/Anim.')));

  // 2. 本地 O(1) 复用分支命中 retired-paths.json 时必须立即抛出 [retired]，而非静默跳过。
  await site.put('manifests/retired-paths.json', JSON.stringify(['case-post/hero.webp'], null, 2));
  await assert.rejects(
    () => runPublishPrep({
      repoRoot: site.root,
      vaultPath: vaultRoot,
      yes: true,
      r2Client: mockR2.client,
      runBuild: async () => { await site.build(true); },
      log: () => {},
    }),
    /\[retired\]/,
  );
  await site.put('manifests/retired-paths.json', '[]\n');

  // 3. 本地成品哈希命中 retired-hashes.json（原图与成品不同哈希时）在本地复用分支同样立即阻断。
  const localBytes = await readFile(site.at('content/blog/case-post/hero.webp'));
  const fakeDifferentSource = Buffer.concat([localBytes, Buffer.from('\0')]);
  const approvalsForHashCheck = JSON.parse(await site.text('manifests/asset-approvals.json')) as Record<string, { sha256: string; sourceSha256?: string }>;
  approvalsForHashCheck['blog/case-post/hero.webp']!.sourceSha256 = digest(fakeDifferentSource);
  await site.put('manifests/asset-approvals.json', JSON.stringify(approvalsForHashCheck, null, 2));
  await writeFile(path.join(vaultRoot, 'blog/case-post/hero.webp'), fakeDifferentSource);
  await site.put('manifests/retired-hashes.json', JSON.stringify([digest(localBytes)], null, 2));
  await assert.rejects(
    () => runPublishPrep({
      repoRoot: site.root,
      vaultPath: vaultRoot,
      yes: true,
      r2Client: mockR2.client,
      runBuild: async () => { await site.build(true); },
      log: () => {},
    }),
    /\[retired\].*本地成品命中黑名单/,
  );
});

test('撤稿托管文章时保护非托管存量已发布文章跨篇引用的共享图与 R2 媒体，且 buildContent 通过', async t => {
  const site = await fixture(t);
  const vaultRoot = await mkdtemp(path.join(tmpdir(), 'mock-vault-crossref-'));
  t.after(() => rm(vaultRoot, { recursive: true, force: true }));

  const sharedPng = await makeTestPng(64, 48, 30, 120, 210);
  const exclusivePng = await makeTestPng(32, 32, 210, 80, 60);
  const sharedGif = await makeAnimatedGif();

  await mkdir(path.join(vaultRoot, 'blog/managed-post'), { recursive: true });
  await writeFile(path.join(vaultRoot, 'blog/managed-post/shared.png'), sharedPng);
  await writeFile(path.join(vaultRoot, 'blog/managed-post/exclusive.png'), exclusivePng);
  await writeFile(path.join(vaultRoot, 'blog/managed-post/shared-r2.gif'), sharedGif);

  const managedNotePath = path.join(vaultRoot, 'blog/managed-post.md');
  const managedMd = [
    '---',
    'publish: true',
    'title: 托管文章',
    'date: "2026-04-02"',
    '---',
    '',
    '![[shared.png]]',
    '',
    '![[exclusive.png]]',
    '',
    '![[shared-r2.gif]]',
    '',
  ].join('\n');
  await writeFile(managedNotePath, managedMd);

  const mockR2 = createMockR2();
  await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.equal(existsSync(site.at('content/blog/managed-post/shared.png.webp')), true);
  assert.equal(existsSync(site.at('content/blog/managed-post/exclusive.png.webp')), true);

  // 在仓库中写入非托管手写公开文章 blog/handwritten.md，跨篇引用托管文章目录下的共享图与共享动图。
  await site.put(
    'content/blog/handwritten.md',
    [
      '---',
      'status: published',
      'title: 手写存量文章',
      'date: "2026-04-03"',
      '---',
      '',
      '![跨篇共享图](managed-post/shared.png.webp)',
      '',
      '![跨篇共享动图](managed-post/shared-r2.gif)',
      '',
    ].join('\n'),
  );

  // 将托管文章改为 publish: false 撤稿：独占图被清理，但被非托管文章跨篇引用的共享图与 R2 媒体必须完好保留。
  await writeFile(managedNotePath, managedMd.replace('publish: true', 'publish: false'));
  const retracted = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    yes: true,
    r2Client: mockR2.client,
    runBuild: async () => { await site.build(true); },
    log: () => {},
  });
  assert.deepEqual(retracted.retractedPosts, ['blog/managed-post']);
  assert.equal(existsSync(site.at('content/blog/managed-post.md')), false);
  assert.equal(existsSync(site.at('content/blog/managed-post/exclusive.png.webp')), false);
  assert.equal(existsSync(site.at('content/blog/managed-post/shared.png.webp')), true);

  const approvals = JSON.parse(await site.text('manifests/asset-approvals.json')) as Record<string, unknown>;
  assert.ok(approvals['blog/managed-post/shared.png.webp']);
  assert.equal(approvals['blog/managed-post/exclusive.png.webp'], undefined);

  const mediaR2 = JSON.parse(await site.text('manifests/media-r2.json')) as Record<string, R2MediaEntry>;
  assert.equal(mediaR2['blog/managed-post/shared-r2.gif']?.status, 'active');
});

test('publish:prep 拦截后缀伪装的 PDF/MP4/WebM 并对合法视频/PDF 输出未自动脱敏警示', async t => {
  const site = await fixture(t);
  const vaultRoot = await mkdtemp(path.join(tmpdir(), 'mock-vault-magic-'));
  t.after(() => rm(vaultRoot, { recursive: true, force: true }));

  await mkdir(path.join(vaultRoot, 'blog/magic-post'), { recursive: true });
  await writeFile(path.join(vaultRoot, 'blog/magic-post/fake.pdf'), 'not a real pdf');
  const notePath = path.join(vaultRoot, 'blog/magic-post.md');
  const header = ['---', 'publish: true', 'title: 魔数校验测试', 'date: "2026-04-02"', '---', ''].join('\n');
  const mockR2 = createMockR2();

  await writeFile(notePath, header + '[假文档](fake.pdf)\n');
  await assert.rejects(
    () => runPublishPrep({ repoRoot: site.root, vaultPath: vaultRoot, yes: true, r2Client: mockR2.client, log: () => {} }),
    /PDF 文件头魔数校验失败/,
  );

  // 替换为合法 PDF 与合法 MP4（ftyp box），干跑审阅摘要必须打印手动脱敏警示。
  await writeFile(path.join(vaultRoot, 'blog/magic-post/real.pdf'), '%PDF-1.7\n%%EOF\n');
  const validMp4 = Buffer.from([
    0x00, 0x00, 0x00, 0x10, // boxSize = 16
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // 'isom'
    0x00, 0x00, 0x02, 0x00,
  ]);
  await writeFile(path.join(vaultRoot, 'blog/magic-post/clip.mp4'), validMp4);
  await writeFile(notePath, header + '[手册](real.pdf)\n\n![[clip.mp4]]\n');

  const logs: string[] = [];
  const preview = await runPublishPrep({
    repoRoot: site.root,
    vaultPath: vaultRoot,
    dryRun: true,
    r2Client: mockR2.client,
    log: line => logs.push(line),
  });
  assert.equal(preview.dryRun, true);
  assert.ok(logs.some(line => line.includes('ffmpeg -map_metadata -1 -c copy')));
  assert.ok(logs.some(line => line.includes('blog/magic-post/real.pdf')));
  assert.ok(logs.some(line => line.includes('blog/magic-post/clip.mp4')));
});
