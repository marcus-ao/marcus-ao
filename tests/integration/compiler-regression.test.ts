import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROJECT_ROOT } from '@/lib/config/paths';
import { compiler, getCompilerTrackedFiles } from '@/lib/content/cache';
import { parseSource } from '@/lib/content/source';
import { markdownToHtml, sampleResolver } from '../fixtures/compiler';
import { fixture } from '../fixtures/site';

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

test('编译器缓存指纹纳入 content-link 等共享依赖，未改命中、变更失效且冷暖构建产物一致', async t => {
  const root = await mkdtemp(join(tmpdir(), 'compiler-fingerprint-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // 1) 静态完备性：扫描参与正文编译的 src/lib/content/*.ts 所引用的共享模块，确保全部纳入指纹追踪。
  const tracked = new Set(await getCompilerTrackedFiles(root));
  assert.ok(tracked.has(join(PROJECT_ROOT, 'src/lib/utils/content-link.ts')), '缓存指纹必须追踪 src/lib/utils/content-link.ts');
  const contentDir = join(PROJECT_ROOT, 'src/lib/content');
  const compileModules = [
    'markdown.ts', 'structure.ts', 'wiki.ts', 'code-blocks.ts',
    'code-highlight.ts', 'code-labels.ts', 'embeds.ts', 'model.ts', 'source.ts',
  ];
  for (const name of compileModules) {
    const code = await readFile(join(contentDir, name), 'utf8');
    for (const match of code.matchAll(/from\s+['"]@\/(lib\/[^'"]+)['"]/g)) {
      const dep = join(PROJECT_ROOT, 'src', match[1]! + '.ts');
      if (dep.endsWith('/paths.ts')) continue;
      assert.ok(tracked.has(dep), `${name} 引入的共享编译依赖未纳入缓存指纹: ${dep}`);
    }
  }

  // 2) 真实命中、失效与冷暖一致验证。
  const ruleFile = join(root, 'mock-shared-rule.ts');
  await writeFile(ruleFile, 'export const version = 1;\n');
  const source = parseSource('blog/cache-check.md', [
    '---',
    'status: published',
    'title: Cache Check',
    'date: 2025-02-01',
    '---',
    '',
    '## Reference',
    '',
    '[Sample Paper](https://paper.example.org/pdf/1706.03762)',
  ].join('\n'))!;

  const cold1 = await compiler(root, join(root, 'build/content'), [source], { extraFingerprintFiles: [ruleFile] });
  const firstResult = await cold1.render(source, sampleResolver);
  assert.equal(cold1.compiled(), 1);

  // 未改内容与规则：热缓存应完整命中（compiled === 0）且输出与冷构建一致。
  const warmHit = await compiler(root, join(root, 'next-hit'), [source], { extraFingerprintFiles: [ruleFile] });
  const hitResult = await warmHit.render(source, sampleResolver);
  assert.equal(warmHit.compiled(), 0);
  assert.deepEqual(hitResult, firstResult);

  // 仅修改共享编译依赖：热缓存自动失效并重新编译。
  await writeFile(ruleFile, 'export const version = 2;\n');
  const afterRuleChange = await compiler(root, join(root, 'next-miss'), [source], { extraFingerprintFiles: [ruleFile] });
  const missResult = await afterRuleChange.render(source, sampleResolver);
  assert.equal(afterRuleChange.compiled(), 1);
  assert.deepEqual(missResult, firstResult);

  // 禁用缓存（BLOG_NO_CACHE=1）的冷构建与热缓存输出逐字段一致。
  const prevNoCache = process.env.BLOG_NO_CACHE;
  process.env.BLOG_NO_CACHE = '1';
  try {
    const noCache = await compiler(root, join(root, 'next-cold'), [source], { extraFingerprintFiles: [ruleFile] });
    const coldResult = await noCache.render(source, sampleResolver);
    assert.equal(noCache.compiled(), 1);
    assert.deepEqual(coldResult, firstResult);
  } finally {
    if (prevNoCache === undefined) delete process.env.BLOG_NO_CACHE;
    else process.env.BLOG_NO_CACHE = prevNoCache;
  }
});

test('同页与跨页锚点指向 Reference 章节中的段落/分组 ID 可完整通过全流程构建', async t => {
  const site = await fixture(t);
  await site.put(
    'content/blog/ref-target.md',
    [
      '---',
      'status: published',
      'title: Ref Anchor Target',
      'date: 2025-03-01',
      '---',
      '',
      '同页跳至 [参考条目](#target-item) 与 [分组参考](#target-group)。',
      '',
      '## Reference',
      '',
      '<p id="target-item"><a href="https://ref.example.org/a">目标一</a></p>',
      '',
      '<p id="target-group">[1]:<br><a href="https://ref.example.org/b">目标二</a></p>',
    ].join('\n'),
  );
  await site.put(
    'content/blog/ref-caller.md',
    [
      '---',
      'status: published',
      'title: Ref Anchor Caller',
      'date: 2025-03-02',
      '---',
      '',
      '跨页跳至 [目标参考](/blog/ref-target#target-item) 与 [目标分组](/blog/ref-target#target-group)。',
    ].join('\n'),
  );
  const built = await site.build(true);
  const callerHash = built.manifest.bodies['blog/ref-caller']!;
  const callerBody = JSON.parse(await site.text(`build/content/bodies/${callerHash}.json`)) as { contentHtml: string };
  assert.ok(callerBody.contentHtml.includes('href="/blog/ref-target#user-content-target-item"'));
  assert.ok(callerBody.contentHtml.includes('href="/blog/ref-target#user-content-target-group"'));
});
