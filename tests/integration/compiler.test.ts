import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { compile, type Resolver } from '@/lib/content/markdown';
import { parseSource, readSources } from '@/lib/content/source';

function example(body: string, file = 'share/note.md') {
  const raw = ['---', 'status: published', 'title: Demo', 'date: 2024-02-29', '---', '', body].join('\n');
  return parseSource(file, raw)!;
}

const resolve: Resolver = async ref => ({ href: ref.url, width: 20, height: 10 });
const render = (body: string) => compile(example(body), [], resolve);

function prose(node: DefaultTreeAdapterMap['node']): string {
  if ('tagName' in node && (node.tagName === 'pre' || node.attrs.some(attr =>
    attr.name === 'data-code-chrome'
    || (attr.name === 'class' && ['code-block-header', 'code-block-footer', 'code-block-expand-button'].includes(attr.value))))) return '';
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(prose).join('') : '';
}

test('脚注引用、重复引用、中文目标、回链和辅助名称均有单一真实目标', async () => {
  const { contentHtml, ids, links, toc } = await render('## 章节\n\n测试[^一] [^一] [^a]\n\n[^一]: 说明\n[^a]: hello');
  assert.doesNotMatch(contentHtml, /user-content-user-content-/);
  assert.match(contentHtml, /aria-describedby="user-content-footnote-label"/);
  assert.match(contentHtml, /aria-label="返回脚注引用 1-2"/);
  assert.ok(ids.includes('user-content-footnote-label'));
  assert.equal(links.length, 7);
  for (const url of links) assert.equal(ids.filter(id => id === decodeURIComponent(url.slice(1))).length, 1);
  assert.deepEqual(toc.map(h => h.id), ['章节']);
});

test('标题保留行内格式，目录不含 HTML、自动锚点或重复的数学文本', async () => {
  const result = await render('## **Title** and `x`\n\n## Title and x\n\n数学 $x^2$');
  assert.deepEqual(result.toc.map(h => h.id), ['title-and-x', 'title-and-x-1']);
  assert.deepEqual(result.toc.map(h => h.text), ['Title and x', 'Title and x']);
  assert.match(result.contentHtml, /<strong>Title<\/strong>/);
  assert.equal(result.text, 'Title and x Title and x 数学 x^2');
  assert.equal(result.readingTime, 1);
  await assert.rejects(render('# 第二个一级标题'), /heading/);
  await assert.rejects(render('<div id="same">一</div><span id="same">二</span>'), /id/);
});

test('WikiLink 保持目录与下划线，缺失与重名定位到文字节点，代码不参与匹配', async () => {
  const source = example('[[250504/america_independence|阅读]]\n\n![[test image.webp|图片]]\n\n`[[不存在]]`');
  const known = example('demo', 'share/250504/america_independence.md');
  const { contentHtml } = await compile(source, [source, known], resolve);
  assert.match(contentHtml, /href="\/share\/250504\/america_independence">阅读/);
  assert.match(contentHtml, /src="test%20image.webp" alt="图片" width="20" height="10"/);
  assert.match(contentHtml, /<figcaption class="markdown-figure-caption">图片<\/figcaption>/);
  assert.match(contentHtml, /<code>\[\[不存在\]\]<\/code>/);
  const nested = example('[[america_independence]]');
  await assert.rejects(compile(nested, [known, example('demo', 'share/folder/america_independence.md')], resolve), /目标不唯一/);
  await assert.rejects(compile(source, [], resolve), /share\/note.md:7 \[WikiLink\] 找不到/);
});

test('节点 Callout、原始 HTML 清洗、外链限制与数学拒绝策略同时有效', async () => {
  const { contentHtml, text } = await render([
    '> [!TIP]+ 标题', '> **保留加粗**', '', '<script>SECRET</script>', '<style>SECRET</style>',
    '<a href="javascript:alert(1)" onclick="SECRET">链接</a>', '',
    '[外链](https://example.invalid/)', '',
    '```js', 'const secret = "<img>";', '```',
  ].join('\n'));
  assert.match(contentHtml, /<details class="callout callout-tip" open>/);
  assert.match(contentHtml, /<strong>保留加粗<\/strong>/);
  assert.match(contentHtml, /target="_blank"/);
  assert.match(contentHtml, /rel="noopener noreferrer"/);
  assert.doesNotMatch(contentHtml, /<script|<style|onclick|javascript:/);
  assert.doesNotMatch(text, /SECRET|const secret/);
  assert.match(text, /Tip 标题/);
  await assert.rejects(render('$\\notARealFunction{x}$'), /math/);
  await assert.rejects(render('$\\href{https://example.invalid/bad}{bad}$'), /math/);
  await assert.rejects(render('$\\url{javascript:alert(1)}$'), /math/);
  await assert.rejects(render('$\\htmlStyle{color:red}{x}$'), /math/);
});

test('真实正文均能编译，长文后段关键词保留于正文纯文本中', async () => {
  const { sources } = await readSources('content');
  const textsBySlug = new Map<string, string>();
  for (const source of sources) {
    const { contentHtml, text, toc } = await compile(source, sources, resolve);
    assert.doesNotMatch(contentHtml, /katex-error/);
    for (const heading of toc) assert.ok(contentHtml.includes('id="' + heading.id + '"'));
    if (!text.length) {
      // 无题注的图片和块代码不进入索引，真实段落则必须仍能搜到。
      assert.equal(prose(parseFragment(contentHtml)).trim(), '', source.file);
    }
    textsBySlug.set(source.post.slug, text);
  }
  const optimizerSlug = 'optimization-learning-methods-in-deep-learning';
  const optimizerText = textsBySlug.get(optimizerSlug);
  if (optimizerText) {
    for (const q of ['Adam', 'Adadelta', 'RMSprop', '偏差校正']) {
      assert.ok(optimizerText.includes(q), `缺少长文关键词：${q}`);
    }
  }
  for (const [targetSlug, q] of [
    ['keras-classical-neural-network-projects', 'K折交叉验证'],
    ['nlp-series-introduction-basic-core-concepts', '专家混合模型'],
    ['what-is-transformer-and-how-it-works', '掩码多头注意力'],
  ] as const) {
    const bodyText = textsBySlug.get(targetSlug);
    if (bodyText) {
      assert.ok(bodyText.includes(q), `${targetSlug} 缺少关键词：${q}`);
    }
  }
});

test('WikiLink 不改写嵌套链接、HTML 代码、转义内容和同行的正常目标', async () => {
  const source = example([
    '[**[[标签]]**](/)', '<code>[[原文]]</code>', '<a href="/">[[原文]]</a>',
    '\\[\\[原文]] [[target|目标]]',
  ].join('\n\n'));
  const result = await compile(source, [source, example('示例', 'share/target.md')], resolve);
  assert.match(result.contentHtml, /<strong>\[\[标签\]\]<\/strong>/);
  assert.match(result.contentHtml, /<code>\[\[原文\]\]<\/code>/);
  assert.equal(result.contentHtml.match(/\[\[原文\]\]/g)?.length, 3);
  assert.ok(result.links.includes('/share/target'));
});

test('折叠提示的格式标题与正文分开，主区锚点不重复，原始 HTML 片段跟随清洗后的 ID', async () => {
  const result = await render([
    '> [!TIP]+ 请看 **说明**', '> 这里是正文', '', '## Main content', '', '## Main content', '',
    '<div id="section">说明</div>', '', '[指向](#section)',
  ].join('\n'));
  assert.match(result.contentHtml, /<summary[^>]*>.*请看 <strong>说明<\/strong>.*<\/summary>/);
  assert.match(result.contentHtml, /<p>这里是正文<\/p>/);
  assert.ok(!result.ids.includes('main-content'));
  assert.equal(new Set(result.toc.map(x => x.id)).size, 2);
  assert.ok(result.links.includes('#user-content-section'));
  assert.ok(result.ids.includes('user-content-section'));
});

test('拒绝清洗后没有可读内容的文章，同时接受纯图、纯代码和公式', async () => {
  await assert.rejects(render('<!-- 不公开 -->'), /正文为空/);
  await assert.rejects(render('<script>bad()</script>'), /正文为空/);
  for (const input of ['![图](a.webp)', '```js\nconst a = 1;\n```']) {
    const result = await render(input);
    assert.ok(result.contentHtml);
    assert.equal(result.text, '');
  }
  assert.equal((await render('$x$')).text, 'x');
});

test('缺少语法高亮只提示位置并保留字面值，同篇中的无效数学仍须失败', async () => {
  const input = ['```unknownlang', 'name,value', 'a,"<b> & c"', '```'].join('\n');
  const { warnings, contentHtml } = await render(input);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? '', /share\/note.md:\d+ \[code\]/);
  assert.match(contentHtml, /name,value\na,"(?:&#x3C;|&lt;)b> (?:&#x26;|&amp;) c"/);
  await assert.rejects(render(input + '\n\n$\\notARealFunction{x}$'), /math/);
});

test('WikiLink 的别名可以含强调和代码，实体、转义和普通括号互不干扰', async () => {
  const input = [
    '[[two|**bold**]]、[[two|a *b*]]、[[two|x `a`]]。', '',
    '&#91;&#91;two&#93;&#93; \\[\\[literal]] [[two]]',
  ].join('\n');
  const source = example(input);
  const { contentHtml, links } = await compile(source, [source, example('目标', 'share/two.md')], resolve);
  assert.deepEqual(links, Array(5).fill('/share/two'));
  assert.ok(contentHtml.includes('><strong>bold</strong></a>'));
  assert.ok(contentHtml.includes('>a <em>b</em></a>'));
  assert.ok(contentHtml.includes('>x <code>a</code></a>。'));
  assert.ok(contentHtml.includes('[[literal]]'));
});

test('单列对齐公式不输出空列间距，多列保留有效间距和原始 TeX', async () => {
  for (const [formula, columns] of [['a=b \\\\ c=d', 1], ['a&=b \\\\ c&=d', 2]] as const) {
    const tex = '\\begin{aligned}' + formula + '\\end{aligned}';
    const { contentHtml } = await render(['$$', tex, '$$'].join('\n'));
    assert.match(contentHtml, /<mtable\b/);
    assert.doesNotMatch(contentHtml, /columnspacing=""/);
    if (columns > 1) assert.match(contentHtml, /columnspacing="0em"/);
    assert.ok(contentHtml.includes(tex.replaceAll('&', '&#x26;')) || contentHtml.includes(tex.replaceAll('&', '&amp;')));
  }
});
