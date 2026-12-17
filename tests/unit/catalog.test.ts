import assert from 'node:assert/strict';
import test from 'node:test';
import { createManifest, digest, openCatalog, validateRoutes } from '@/lib/content/catalog';
import { postKey, type Article, type Post } from '@/lib/content/model';
import { parseSource, type Source } from '@/lib/content/source';
import { expectedEntries, publicationSources } from '../fixtures/publication';

function catalog(posts: Post[]) {
  const bodies = new Map(posts.map(item => [postKey(item), digest(item.title)]));
  return openCatalog(JSON.parse(JSON.stringify(createManifest(posts, bodies, digest('assets')))));
}

const examples: Post[] = expectedEntries.map(post => ({ ...post, og: '/og' + post.href }));
const first = examples[0]!;
const second: Article = { ...first, title: '第二篇', slug: 'next', href: '/blog/next', date: '2024-02-20', tags: ['合集', '第二篇独有'] };

test('清单可跨进程传递，输入顺序不改变版本，正文与清单分离', () => {
  const posts = [...examples, second];
  const a = catalog(posts);
  const b = catalog(posts.reverse());
  assert.deepEqual(a.manifest, b.manifest);
  assert.equal(a.articles.size, 4);
  assert.equal(a.manifest.posts.length, 4);
  assert.equal(a.topics.get('合集')?.locale, 'en-US');
  assert.equal(a.topics.get('入门')?.locale, 'zh-CN');
  assert.equal(a.inTopic(a.topics.get('合集')!).length, 3);
  assert.deepEqual(a.adjacent(first), { previous: null, next: second });
  assert.deepEqual(a.adjacent(second), { previous: first, next: null });
  assert.doesNotMatch(JSON.stringify(a.manifest), /sourcePath|contentHtml|\.md"|DRAFT_ONLY/);
  const after = catalog(examples);
  assert.notEqual(a.manifest.revision, after.manifest.revision);
  assert.equal(after.topics.has('第二篇独有'), false);
  assert.deepEqual(after.adjacent(first), { previous: null, next: null });
  assert.equal(after.inTopic(after.topics.get('合集')!).length, 2);
});

test('重复路径、规范等价 Unicode 与标签大小写冲突不生成第二条路由', () => {
  const source = (file: string, tags = '合集'): Source => parseSource('blog/' + file + '.md',
    String(publicationSources['blog/笔记/入门 一.md']).replace('[合集, " 合集 ", 入门]', '[' + tags + ']'))!;
  for (const [a, b] of [['same', 'same'], ['Upper', 'upper'], ['é', 'e\u0301']] as const) {
    assert.throws(() => validateRoutes([source(a), source(b)]), /slug/);
  }
  assert.throws(() => validateRoutes([source('a', 'AI'), source('b', 'ai')]), /tags/);
  assert.throws(() => createManifest(examples, new Map(), ''), /正文摘要/);
});

test('写入只包含获准条目，两个干净目录得到相同的清单摘要和正文', async t => {
  const { mkdtemp, readFile, readdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeCollection } = await import('@/lib/content/store');
  const dir = await mkdtemp(join(tmpdir(), 'content-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const body = { contentHtml: '<p>示例</p>', toc: [], hasMath: false, sourcePath: 'draft-only.csv' };
  const bodies = new Map(examples.map(item => [postKey(item), body]));
  bodies.set('share/draft', { ...body, contentHtml: 'DRAFT_ONLY' });
  const first = await writeCollection(join(dir, 'a'), examples, bodies, digest('assets'));
  const second = await writeCollection(join(dir, 'b'), [...examples].reverse(), bodies, digest('assets'));
  assert.deepEqual(first, second);
  assert.equal((await readdir(join(dir, 'a', 'bodies'))).length, 1);
  for (const hash of Object.values(first.bodies)) {
    const value = await readFile(join(dir, 'a', 'bodies', hash + '.json'), 'utf8');
    assert.equal(digest(value), hash);
    assert.deepEqual(JSON.parse(value), { contentHtml: body.contentHtml, toc: [], hasMath: false });
  }
  await assert.rejects(writeCollection(join(dir, 'c'), examples, new Map(), ''), /缺少正文/);
});
