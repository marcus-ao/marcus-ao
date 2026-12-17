import assert from 'node:assert/strict';
import test from 'node:test';
import { openCatalog } from '@/lib/content/catalog';
import { articleFor, articleParams, routeSegment, siteMapEntries } from '@/lib/content/routes';
import { createAbsoluteUrl, createPostHref, createTagHref } from '@/lib/config/site';
import { fixture } from '../fixtures/site';

test('静态参数保留原值，页面及元数据只在需要时解码一次', async t => {
  const { build, put } = await fixture(t);
  await put('content/blog/目录/100% 笔记.md',
    '---\nstatus: published\ntitle: Demo\ndate: 2025-01-01\ntags: ["C++", "测试 100%"]\n---\n\n正文');
  const catalog = openCatalog((await build()).manifest);
  const slug = ['目录', '100% 笔记'];
  assert.deepEqual(articleParams(catalog, 'blog')[0], { section: 'blog', slug });
  const raw = articleFor(catalog, 'blog', slug);
  assert.equal(raw?.href, createPostHref('blog', slug.join('/')));
  assert.equal(raw, articleFor(catalog, 'blog', slug.map(encodeURIComponent)));
  assert.equal(articleFor(catalog, 'blog', slug.map(part => encodeURIComponent(encodeURIComponent(part)))), undefined);
  assert.equal(articleFor(catalog, 'blog', [slug.join('/')]), undefined);
  for (const hidden of ['draft', '.hidden']) assert.equal(articleFor(catalog, 'share', [hidden]), undefined);
  assert.equal(routeSegment('C%2B%2B'), 'C++');
  assert.equal(routeSegment('100%25'), '100%');
  for (const input of ['', 'a/b', 'a%2fb', '%252f', '%2e%2e', '%5C', '%00', '%FF']) {
    assert.equal(routeSegment(input), undefined, input);
  }
});

test('站点地图按真实成员和更新时间取值，撤稿后不保留旧标签或虚构日期', async t => {
  const { build, put } = await fixture(t);
  const entries = async () => new Map(siteMapEntries(openCatalog((await build()).manifest))
    .map(entry => [new URL(entry.url).pathname, entry.lastModified]));
  const before = await entries();
  assert.equal(before.size, 10);
  assert.equal(before.get('/'), undefined);
  assert.equal(before.get('/blog'), '2024-03-03');
  assert.equal(before.get('/share'), '2024-03-01');
  assert.equal(before.get(createTagHref('合集')), '2024-03-03');
  assert.equal(before.get(createPostHref('blog', '笔记/入门 一')), '2024-03-03');
  assert.equal(before.get('/share/reading-list'), '2024-03-01');
  assert.equal(before.has(createTagHref('草稿独有')), false);
  await put('content/blog/笔记/入门 一.md', '---\nstatus: draft\n---\n');
  const after = await entries();
  assert.equal(after.get('/blog'), undefined);
  assert.equal(after.get('/tags'), '2024-03-01');
  assert.equal(after.has(createTagHref('入门')), false);
  assert.equal(after.size, 8);
  const map = siteMapEntries(openCatalog((await build()).manifest));
  assert.ok(map.every(item => item.url === createAbsoluteUrl(new URL(item.url).pathname)));
});
