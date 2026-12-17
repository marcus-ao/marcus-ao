import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { DEFAULT_ASSET_CDN_ORIGIN } from '@/lib/config/env';
import type { Resource } from '@/lib/content/assets';
import type { Manifest } from '@/lib/content/catalog';
import { applyCoverImageQuery, applyDevImageRevision } from '@/lib/content/view';
import { publicationSources } from '../fixtures/publication';
import { fixture } from '../fixtures/site';

const postFile = 'blog/笔记/入门 一.md' as const;

test('R2 清单解析输出 crossorigin="anonymous"、保留远程封面无 ?v=、不影响本地 imageQuery 与本地下载目录', async t => {
  const site = await fixture(t);

  // 先在纯本地资源下采集基线 imageQuery。
  const baseline = await site.build(true);
  const baselineVersion = JSON.parse(await site.text('build/content/version.json')) as { imageQuery: string };
  assert.ok(baseline.manifest.posts.length > 0);

  const r2Manifest = {
    'blog/笔记/r2-photo.webp': {
      r2Key: 'media/blog/note/r2-photo.11111111.webp',
      origin: 'asset',
      kind: 'image',
      sha256: '1'.repeat(64),
      sourceSha256: '2'.repeat(64),
      mime: 'image/webp',
      bytes: 1_500_000,
      width: 1280,
      height: 720,
      uses: ['image'],
      status: 'active',
    },
    'blog/笔记/anim-cover.gif': {
      r2Key: 'media/blog/note/anim-cover.33333333.gif',
      origin: 'asset',
      kind: 'animated-image',
      sha256: '3'.repeat(64),
      sourceSha256: '4'.repeat(64),
      mime: 'image/gif',
      bytes: 2_100_000,
      width: 640,
      height: 360,
      uses: ['cover', 'image'],
      status: 'active',
    },
    'blog/笔记/big-doc.pdf': {
      r2Key: 'media/blog/note/big-doc.55555555.pdf',
      origin: 'asset',
      kind: 'pdf',
      sha256: '5'.repeat(64),
      sourceSha256: '6'.repeat(64),
      mime: 'application/pdf',
      bytes: 4_800_000,
      uses: ['download'],
      status: 'active',
    },
  };
  await site.put('manifests/media-r2.json', JSON.stringify(r2Manifest));

  // 修改一篇文章使用 R2 动图封面、R2 正文大图和 R2 大 PDF 下载。
  const updatedSource = String(publicationSources[postFile])
    .replace('/content/blog/shared/cover.webp', 'anim-cover.gif')
    + '\n\n![R2大图](r2-photo.webp)\n\n[下载手册](big-doc.pdf)\n';
  await site.put('content/' + postFile, updatedSource);

  await site.build(true);
  const version = JSON.parse(await site.text('build/content/version.json')) as { imageQuery: string };
  const resources = JSON.parse(await site.text('build/content/resources.json')) as Resource[];
  const manifest = JSON.parse(await site.text('build/content/manifest.json')) as Manifest;

  // 1. imageQuery 仅受本地图集影响，加入 R2 图片后本地图集（shared/cover.webp 未被其他篇引用时）或保持严格过滤 origin === 'local'。
  const localImages = resources.filter(r => r.origin === 'local' && r.mime.startsWith('image/'));
  const r2Assets = resources.filter(r => r.origin === 'asset');
  assert.equal(r2Assets.length, 3);
  assert.ok(resources.every(r => r.origin === 'local' || r.origin === 'asset'));
  assert.match(version.imageQuery, /^\?v=[a-f0-9]{16}$/);
  // 验证如果本地图片集合不变（重新引用 shared/cover.webp），imageQuery 与基线完全一致。
  await site.put('content/' + postFile, updatedSource + '\n![本地图](../shared/cover.webp)\n');
  const latest = await site.build(true);
  const versionSameLocal = JSON.parse(await site.text('build/content/version.json')) as { imageQuery: string };
  assert.equal(versionSameLocal.imageQuery, baselineVersion.imageQuery);

  // 2. 验证正文 HTML 中 R2 图片带 crossorigin="anonymous" 与真实宽高，本地图不带多余跨域属性。
  const bodyHash = latest.manifest.bodies['blog/笔记/入门 一']!;
  const body = JSON.parse(await site.text(`build/content/bodies/${bodyHash}.json`)) as { contentHtml: string };
  assert.ok(
    body.contentHtml.includes(
      `src="${DEFAULT_ASSET_CDN_ORIGIN}/media/blog/note/r2-photo.11111111.webp"`,
    ),
  );
  assert.ok(body.contentHtml.includes('crossorigin="anonymous"'));
  assert.ok(body.contentHtml.includes('width="1280"'));
  assert.ok(body.contentHtml.includes('height="720"'));
  assert.ok(body.contentHtml.includes(`href="${DEFAULT_ASSET_CDN_ORIGIN}/media/blog/note/big-doc.55555555.pdf"`));

  // 3. 验证 R2 大 PDF 不会落盘到本地 build/content/downloads/。
  assert.equal(existsSync(site.at('build/content/downloads/blog/笔记/big-doc.pdf')), false);
  assert.ok(localImages.every(item => item.href.startsWith('/')));

  // 4. 验证 server.ts 封面版本附加逻辑：本地封面加 ?v=，R2 封面严禁加 ?v=。
  const postsCopy = structuredClone(manifest.posts);
  applyCoverImageQuery(postsCopy, version.imageQuery);
  const r2Post = postsCopy.find(p => p.slug === '笔记/入门 一');
  assert.ok(r2Post);
  assert.equal(r2Post.image, `${DEFAULT_ASSET_CDN_ORIGIN}/media/blog/note/anim-cover.33333333.gif`);
  const localPost = postsCopy.find(p => p.slug !== '笔记/入门 一');
  assert.ok(localPost);
  assert.ok(localPost.image.endsWith(version.imageQuery));

  // 5. 验证开发态 getBody() 的图片修订号附加逻辑：仅给 `/` 本地图加 ?rev=，绝不截断 R2 https:// Origin。
  const devHtml = applyDevImageRevision(
    `<img src="/content/blog/local.webp" width="10" height="10"><img src="${DEFAULT_ASSET_CDN_ORIGIN}/media/blog/note/r2-photo.11111111.webp" crossorigin="anonymous" width="1280" height="720">`,
    manifest.revision,
  );
  assert.ok(devHtml.includes(`/content/blog/local.webp?rev=${manifest.revision.slice(0, 12)}`));
  assert.ok(devHtml.includes(`src="${DEFAULT_ASSET_CDN_ORIGIN}/media/blog/note/r2-photo.11111111.webp"`));
});

test('双源冲突（同时出现在 asset-approvals 与 media-r2）及 orphaned R2 条目均被阻断', async t => {
  const site = await fixture(t);

  // 1. 双源冲突必须报错。
  await site.put(
    'manifests/media-r2.json',
    JSON.stringify({
      'blog/shared/cover.webp': {
        r2Key: 'media/blog/shared/cover.aaaaaaaa.webp',
        origin: 'asset',
        kind: 'image',
        sha256: 'a'.repeat(64),
        sourceSha256: 'b'.repeat(64),
        mime: 'image/webp',
        bytes: 100,
        width: 10,
        height: 10,
        uses: ['cover', 'image'],
        status: 'active',
      },
    }),
  );
  await assert.rejects(() => site.build(false), /同时存在于本地批准清单与 R2 媒体清单/);

  // 2. orphaned 状态条目被文章引用时必须阻断。
  await site.put(
    'manifests/media-r2.json',
    JSON.stringify({
      'blog/笔记/orphan.gif': {
        r2Key: 'media/blog/note/orphan.cccccccc.gif',
        origin: 'asset',
        kind: 'animated-image',
        sha256: 'c'.repeat(64),
        sourceSha256: 'd'.repeat(64),
        mime: 'image/gif',
        bytes: 200,
        width: 20,
        height: 20,
        uses: ['image'],
        status: 'orphaned',
      },
    }),
  );
  await site.put('content/' + postFile, String(publicationSources[postFile]) + '\n\n![孤立动图](orphan.gif)\n');
  await assert.rejects(() => site.build(false), /未激活或用途不符/);
});

test('mediaR2At 拒绝大小写冲突 r2Key、kind/mime 不匹配及重复 uses', async t => {
  const site = await fixture(t);
  const baseEntry = {
    r2Key: 'media/blog/note/item.11111111.webp',
    origin: 'asset',
    kind: 'image',
    sha256: '1'.repeat(64),
    sourceSha256: '2'.repeat(64),
    mime: 'image/webp',
    bytes: 500,
    width: 100,
    height: 100,
    uses: ['image'],
    status: 'active',
  };

  // 1. r2Key 大小写冲突
  await site.put('manifests/media-r2.json', JSON.stringify({
    'blog/笔记/a.webp': baseEntry,
    'blog/笔记/b.webp': { ...baseEntry, r2Key: 'media/blog/note/ITEM.11111111.webp' },
  }));
  await assert.rejects(() => site.build(false), /R2 媒体清单含无效或已撤回的条目/);

  // 2. kind 与 mime 不匹配
  for (const invalid of [
    { ...baseEntry, kind: 'image', mime: 'application/pdf' },
    { ...baseEntry, kind: 'pdf', mime: 'image/png', width: undefined, height: undefined, uses: ['download'] },
    { ...baseEntry, kind: 'video', mime: 'image/gif', width: undefined, height: undefined, uses: ['embed'] },
    { ...baseEntry, origin: 'sandbox', r2Key: 'sandbox/blog/note/a.html', kind: 'html-sandbox', mime: 'text/plain', width: undefined, height: undefined, uses: ['embed'] },
  ]) {
    await site.put('manifests/media-r2.json', JSON.stringify({ 'blog/笔记/bad.bin': invalid }));
    await assert.rejects(() => site.build(false), /R2 媒体清单含无效或已撤回的条目/);
  }

  // 3. uses 含重复项
  await site.put('manifests/media-r2.json', JSON.stringify({
    'blog/笔记/dup.webp': { ...baseEntry, uses: ['image', 'image'] },
  }));
  await assert.rejects(() => site.build(false), /R2 媒体清单含无效或已撤回的条目/);
});
