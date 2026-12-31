import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compiler } from '@/lib/content/cache';
import { parseSource } from '@/lib/content/source';
import { markdownToHtml, sampleResolver } from '../fixtures/compiler';

test('索引包含行内与块公式原式，跳过普通代码围栏和手写 pre', async () => {
  const { text } = await markdownToHtml([
    '前文 $x+y$', '', '$$', 'a=b', '+c', '$$', '', '~~~math', 'd=e', '~~~', '',
    '~~~ts', 'const hidden = true', '~~~', '', '<pre><code>hidden</code></pre>', '', '后文',
  ].join('\n'));
  assert.equal(text, '前文 x+y a=b +c d=e 后文');
  assert.equal((await markdownToHtml('$$\nabc=1\n$$')).text, 'abc=1');
});

test('HTML 标签属性中的大于号和结束标签内的空格都不改变 WikiLink 保护范围', async () => {
  const { contentHtml, links } = await markdownToHtml([
    '<CODE title="a > b">[[test]]</code > [[test|正常链接]]',
    "<a title='a > b' href='/'>[[missing]]</a > [[test|第二条]]",
    '<pre><code>[[missing]]</code></pre>', '[[test|第三条]]',
  ].join('\n\n'));
  assert.match(contentHtml, /<code title="a > b">\[\[test\]\]<\/code>/);
  assert.equal(contentHtml.match(/\[\[missing\]\]/g)?.length, 2);
  assert.deepEqual(links, ['/blog/test', '/', '/blog/test', '/blog/test']);
  await assert.rejects(markdownToHtml('<code>[[test]]</code > [[missing]]'), /找不到公开目标/);
});

test('含字面百分号的标题与普通 fn- 标识保留原值，脚注仍有唯一正反向目标', async () => {
  const { toc, ids, links } = await markdownToHtml([
    '<h2 id="sample%20name">示例</h2>', '<h2 id="fn-100%">百分号</h2>',
    '<div id="fnref-50%">普通标识</div>', '[跳转](#fnref-50%25)', '说明[^中文] [^75%]',
    '[^中文]: 第一条', '[^75%]: 第二条',
  ].join('\n\n'));
  assert.deepEqual(toc.map(item => item.id), ['user-content-sample%20name', 'user-content-fn-100%']);
  assert.ok(ids.includes('user-content-fnref-50%'));
  assert.ok(ids.includes('user-content-fn-中文'));
  assert.ok(links.includes('#user-content-sample%2520name'));
  assert.ok(links.includes('#user-content-fn-100%25'));
  assert.equal(links.length, 7);
  for (const link of links) assert.equal(ids.filter(id => id === decodeURIComponent(link.slice(1))).length, 1);
  const collision = await markdownToHtml('<h2 id="fn-100%">标题</h2>\n\n说明[^100%]\n\n[^100%]: 注释');
  assert.ok(collision.links.includes('#user-content-fn-100%25-1'));
  assert.ok(collision.links.includes('#user-content-fn-100%25'));
});

test('只改头部行数时，缓存中的警告和附件位置仍然指向当前原稿', async t => {
  const root = await mkdtemp(join(tmpdir(), 'compiler-locations-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  function sources(extra: string[]) {
    const header = ['---', 'status: published', 'title: Test', 'date: 2025-01-01', ...extra, '---'];
    return ['~~~unknownlang\nx,y\n~~~', '![图片](a.webp)'].map((body, i) =>
      parseSource('blog/test-' + i + '.md', [...header, body].join('\n'))!);
  }
  const [oldFirst, oldSecond] = sources([]);
  assert.ok(oldFirst && oldSecond);
  const first = await compiler(root, join(root, 'build/content'), [oldFirst, oldSecond]);
  assert.match((await first.render(oldFirst, sampleResolver)).warnings[0] ?? '', /test-0\.md:6 \[code\]/);
  await first.render(oldSecond, sampleResolver);
  const [currentFirst, currentSecond] = sources(['tags:', '  - New']);
  assert.ok(currentFirst && currentSecond);
  const warm = await compiler(root, join(root, 'next'), [currentFirst, currentSecond]);
  const lines: number[] = [];
  await warm.render(currentSecond, ref => { lines.push(ref.line); return sampleResolver(ref); });
  assert.deepEqual(lines, [8]);
  assert.equal(warm.compiled(), 0);
  assert.match((await warm.render(currentFirst, sampleResolver)).warnings[0] ?? '', /test-0\.md:8 \[code\]/);
});

test('脚注的字面百分号不参与 URL 解码，引用次数也不挤占另一个脚注的 ID', async () => {
  for (const names of [['25%off'], ['a', '%61'], ['a', 'a', 'a-2', 'a-2', 'a-2-note'],
    ['a', 'a', 'a-2', 'a-2', 'a-2-note-2']]) {
    const { links, ids } = await markdownToHtml([
      names.map(name => '[^' + name + ']').join(' '),
      ...[...new Set(names)].map(name => '[^' + name + ']: Label ' + name),
    ].join('\n\n'));
    assert.equal(links.length, names.length * 2);
    const targets = links.map(link => decodeURIComponent(link.slice(1)));
    for (const target of targets) assert.equal(ids.filter(id => id === target).length, 1);
    assert.equal(new Set(targets.filter(id => id.startsWith('user-content-fnref-'))).size, names.length);
    assert.equal(new Set(targets.filter(id => id.startsWith('user-content-fn-'))).size, new Set(names).size);
  }
});

test('跨段原始 HTML 与注释不触发 WikiLink，闭合后的正文照常转换', async () => {
  for (const tag of ['a href="/blog/test"', 'code']) {
    const { contentHtml, links } = await markdownToHtml([
      '<' + tag + '>\ntext', '[[missing]]', '</' + tag.split(' ')[0] + '>', '<!-- <code> -->', '[[test]]',
    ].join('\n\n'));
    assert.ok(contentHtml.includes('[[missing]]'));
    assert.deepEqual(links, tag === 'code' ? ['/blog/test'] : ['/blog/test', '/blog/test']);
  }
});

test('同行出现空括号或未闭合括号时，WikiLink 转义与真实目标不发生错位', async () => {
  const { contentHtml, links } = await markdownToHtml([
    'Empty [[]] and escaped \\[[test]] and real [[test]]',
    'Unclosed [[a|b and escaped \\[[test]] and real [[test|显示]]',
    '[[test|**粗体**]] and escaped \\[[test]] and real [[test]]',
    '<style>[[missing]]</style>',
  ].join('\n\n'));
  assert.equal(links.length, 4);
  assert.deepEqual(links, ['/blog/test', '/blog/test', '/blog/test', '/blog/test']);
  assert.match(contentHtml, /Empty \[\[\]\] and escaped \[\[test\]\] and real <a href="\/blog\/test">test<\/a>/);
  assert.match(contentHtml, /Unclosed \[\[a\|b and escaped \[\[test\]\] and real <a href="\/blog\/test">显示<\/a>/);
  assert.match(contentHtml, /<strong>粗体<\/strong><\/a> and escaped \[\[test\]\] and real <a href="\/blog\/test">test<\/a>/);
});
