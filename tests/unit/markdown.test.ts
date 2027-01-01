import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { compile } from '@/lib/content/markdown';
import { readSources } from '@/lib/content/source';
import { markdownToHtml, sampleResolver } from '../fixtures/compiler';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

function elements(node: Node): Element[] {
  const children = 'childNodes' in node ? node.childNodes.flatMap(elements) : [];
  return 'tagName' in node ? [node, ...children] : children;
}

// 与复制按钮读取的 textContent 一致，保留缩进、空行和转义字符。
function text(node: Node): string {
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(text).join('') : '';
}

const attr = (node: Element, key: string) => node.attrs.find(item => item.name === key)?.value;
const tag = (name: string) => (node: Element) => node.tagName === name;
const hasClass = (name: string) => (node: Element) => attr(node, 'class')?.split(/\s+/).includes(name);

async function render(source: string) {
  const { contentHtml } = await markdownToHtml(source);
  return elements(parseFragment(contentHtml));
}

test('行内代码和指定语言的围栏保留引号、空格、图片语法和 HTML 字符', async () => {
  const literal = '**"name"** ![例](my file.webp) <a> & *“正文”*';
  const nodes = await render(['`' + literal + '`', '', '```js', '  // ' + literal, '```'].join('\n'));
  const code = nodes.filter(tag('code'));
  assert.deepEqual(code.map(text), [literal, '  // ' + literal + '\n']);
  const [, fenced] = code;
  assert.ok(fenced);
  assert.ok(hasClass('language-js')(fenced));
  assert.ok(hasClass('shiki')(fenced));
  assert.ok(elements(fenced).some(node => (attr(node, 'style') ?? '').includes('--shiki-light:')));
  assert.ok(elements(fenced).some(node => (attr(node, 'style') ?? '').includes('--shiki-dark:')));
  assert.ok(!nodes.some(tag('img')));
});

test('比外层短或标记不同的围栏不会结束代码块或在图片旁插入空行', async () => {
  const blocks = [
    ['````', '```\n![例](file.webp)\n后文\n~~~'],
    ['~~~~', '```\n![[my file.webp]]\n后文\n~~~'],
  ];
  const nodes = await render(blocks.map(([fence, body]) => [fence, body, fence].join('\n')).join('\n\n'));
  assert.deepEqual(nodes.filter(tag('pre')).map(text), blocks.map(([, body]) => body + '\n'));
});

test('无语言的围栏保持普通代码，不推断 CSS 等语言', async () => {
  const [code] = (await render('```\nfunction compare(a, b) { return a === b; }\n```')).filter(tag('code'));
  assert.ok(code);
  assert.equal(attr(code, 'class'), undefined);
  assert.ok(!elements(code).some(tag('span')));
});

test('行内与块公式保留原始 TeX 和嵌入的 Markdown 字面量', async () => {
  const expressions = ['\\text{**"name"**}', '\\text{![例](my file.webp)}'];
  const nodes = await render(['$' + expressions[0] + '$', '', '$$', expressions[1], '$$'].join('\n'));
  assert.deepEqual(nodes.filter(tag('annotation')).map(text), expressions);
  assert.equal(nodes.filter(hasClass('katex-display')).length, 1);
  assert.ok(!nodes.some(hasClass('katex-error')));
});

test('普通文本尊重引号的强调范围，标准含空格图片地址正确编码', async () => {
  const nodes = await render('**"name"** 和“**正文**”。\n\n![示意图](<my file.webp> "图注")');
  assert.deepEqual(nodes.filter(tag('strong')).map(text), ['"name"', '正文']);
  assert.deepEqual(nodes.filter(tag('img')).map(node => attr(node, 'src')), ['/content/blog/my%20file.webp']);
  assert.deepEqual(nodes.filter(tag('figcaption')).map(text), ['图注']);
});

test('逐篇对照原始 Markdown 的代码、公式、章节锚点和提示框', async () => {
  const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
  const { sources } = await readSources('content');
  assert.ok(sources.length > 0);
  let totalLongBlocks = 0;
  const longSlugs: string[] = [];
  for (const source of sources) {
    const { slug } = source.post;
    const post = await compile(source, sources, sampleResolver);
    const nodes = elements(parseFragment(post.contentHtml));
    const longInPost = nodes.filter(hasClass('is-long')).length;
    totalLongBlocks += longInPost;
    if (longInPost > 0) longSlugs.push(slug);
    const code: string[] = [];
    const math: string[] = [];
    const headings: number[] = [];
    let callouts = 0;
    visit(parser.parse(source.body), node => {
      if (node.type === 'code') code.push(node.value + (node.value ? '\n' : ''));
      if (node.type === 'inlineCode') code.push(node.value);
      if (node.type === 'math' || node.type === 'inlineMath') math.push(node.value);
      if (node.type === 'heading' && node.depth > 1) headings.push(node.depth);
      if (node.type === 'blockquote') {
        const first = node.children[0];
        const marker = first?.type === 'paragraph' && first.children[0];
        if (marker && marker.type === 'text' && /^\[![\w-]+\]/.test(marker.value)) callouts++;
      }
    });
    assert.deepEqual(nodes.filter(tag('code')).map(text), code, slug);
    assert.deepEqual(nodes.filter(tag('annotation')).map(text), math, slug);
    assert.equal(nodes.filter(hasClass('katex')).length, math.length, slug);
    assert.ok(nodes.filter(hasClass('katex-display')).every(node => attr(node, 'tabindex') === '0'), slug);
    assert.ok(!nodes.some(hasClass('katex-error')), slug);
    assert.deepEqual(post.toc.map(item => item.depth), headings, slug);
    for (const heading of post.toc) {
      const target = nodes.find(node => attr(node, 'id') === heading.id);
      assert.ok(target && attr(target, 'tabindex') === '-1', slug);
    }
    assert.deepEqual(nodes.filter(hasClass('anchor-heading-link')).map(node => attr(node, 'href')),
      post.toc.map(item => '#' + item.id), slug);
    assert.equal(nodes.filter(hasClass('callout')).length, callouts, slug);
  }
  assert.equal(totalLongBlocks, 2, '桌面默认折叠块数量应严格收敛为 2 个（反向传播 109 行与 Transformer 211 行）');
  assert.deepEqual(longSlugs.sort(), [
    'computational-graphs-backpropagation',
    'what-is-transformer-and-how-it-works',
  ]);
});

test('静态代码工具栏区分 30 与 31 行（20/21 行均默认展开），锚点不重名，复制区与索引不含控件文本', async () => {
  const lines = Array.from({ length: 31 }, (_, i) => '  // <' + i + '> & " ' + '\t');
  const twenty = '~~~ts\n' + lines.slice(0, 20).join('\n') + '\n~~~';
  const twentyOne = '~~~py\n' + lines.slice(0, 21).join('\n') + '\n~~~';
  const thirty = '~~~ts\n' + lines.slice(0, 30).join('\n') + '\n~~~';
  const thirtyOne = '~~~\n' + lines.join('\n') + '\n~~~';
  const { contentHtml, text: searchable, ids } = await markdownToHtml(['## post-code-1', twenty, twentyOne, thirty, thirtyOne].join('\n\n'));
  const nodes = elements(parseFragment(contentHtml));
  assert.equal(searchable, 'post-code-1');
  assert.deepEqual(ids, ['post-code-1', 'post-code-2', 'post-code-3', 'post-code-4', 'post-code-5']);
  assert.deepEqual(nodes.filter(tag('pre')).map(text), [
    lines.slice(0, 20).join('\n') + '\n',
    lines.slice(0, 21).join('\n') + '\n',
    lines.slice(0, 30).join('\n') + '\n',
    lines.join('\n') + '\n',
  ]);
  assert.deepEqual(nodes.filter(hasClass('code-block-language')).map(text), ['TypeScript', 'Python', 'TypeScript', 'Code']);
  assert.deepEqual(nodes.filter(tag('button')).map(node => attr(node, 'aria-controls')), [
    ids[1], ids[1],
    ids[2], ids[2],
    ids[3], ids[3],
    ids[4], ids[4], ids[4],
  ]);
  assert.ok(nodes.filter(tag('button')).every(node => attr(node, 'disabled') === ''));
  assert.ok(nodes.filter(tag('pre')).every(node =>
    attr(node, 'tabindex') === '0' && attr(node, 'role') === 'group' && attr(node, 'aria-label')));
  assert.equal(nodes.filter(hasClass('is-long')).length, 1);
  assert.equal(nodes.filter(hasClass('has-line-numbers')).length, 4);
  assert.equal(nodes.filter(hasClass('code-block-wrap-button')).length, 4);
  assert.ok(nodes.filter(hasClass('code-block-copy-button')).every(node => text(node) === '' && attr(node, 'title') === 'Copy'));
  assert.equal(nodes.filter(node => attr(node, 'aria-expanded') === 'false').length, 1);
  assert.equal(nodes.filter(node => attr(node, 'role') === 'status').length, 4);
});

test('边界行数（1/3/4、99/100）与显式行号覆盖、长教学短块保留换行能力', async () => {
  const mk = (n: number) => Array.from({ length: n }, (_, i) => `const v${i} = ${i};`).join('\n');
  const nodes = await render([
    '```bash\necho hi\n```',
    '```bash\necho 1\necho 2\necho 3\n```',
    '```python\nmodel = train_model(x_train, y_train, epochs=100)\n```',
    '```python\n' + Array.from({ length: 2 }, () => 'very_long_result = some_module.compute_value(alpha=1, beta=2, gamma=3)').join('\n') + '\n```',
    '```ts\n' + mk(4) + '\n```',
    '```ts\n' + mk(99) + '\n```',
    '```ts\n' + mk(100) + '\n```',
    '```bash showLineNumbers\necho forced\n```',
  ].join('\n\n'));
  const blocks = nodes.filter(hasClass('code-block'));
  assert.equal(blocks.length, 8);
  assert.ok(hasClass('is-compact')(blocks[0]!) && !hasClass('has-line-numbers')(blocks[0]!));
  assert.ok(hasClass('is-compact')(blocks[1]!) && !hasClass('has-line-numbers')(blocks[1]!));
  // 单行较长 Python 教学代码（49 列）与 2 行超长教学代码均晋升为标准块，提供换行按钮。
  assert.ok(!hasClass('is-compact')(blocks[2]!) && elements(blocks[2]!).some(hasClass('code-block-wrap-button')));
  assert.ok(!hasClass('is-compact')(blocks[3]!) && elements(blocks[3]!).some(hasClass('code-block-wrap-button')));
  assert.ok(!hasClass('is-compact')(blocks[4]!) && hasClass('has-line-numbers')(blocks[4]!));
  assert.ok(hasClass('has-line-numbers')(blocks[5]!) && !hasClass('has-wide-gutter')(blocks[5]!));
  assert.ok(hasClass('has-line-numbers')(blocks[6]!) && hasClass('has-wide-gutter')(blocks[6]!));
  assert.ok(hasClass('has-line-numbers')(blocks[7]!) && hasClass('force-line-numbers')(blocks[7]!));
});

test('支持短命令紧凑条、围栏标题与行高亮/Diff/聚焦指令，且元信息按纯文本转义', async () => {
  const input = [
    '```bash',
    'pip install scrapy',
    '```',
    '',
    '```python title="train.py" {2}',
    'import numpy as np',
    'x = np.zeros(4)',
    'y = x + 1 # [!code ++]',
    'z = x - 1 # [!code --]',
    'print(y) # [!code focus]',
    '```',
    '',
    '```ts title="bad\\"><script>alert(1)</script>"',
    'const ok = 1;',
    '```',
  ].join('\n');
  const nodes = await render(input);
  assert.equal(nodes.filter(tag('script')).length, 0);
  const blocks = nodes.filter(hasClass('code-block'));
  assert.equal(blocks.length, 3);
  assert.ok(hasClass('is-compact')(blocks[0]!));
  assert.ok(!hasClass('has-line-numbers')(blocks[0]!));
  assert.ok(!hasClass('is-compact')(blocks[1]!));
  assert.ok(hasClass('has-line-numbers')(blocks[1]!));
  assert.ok(hasClass('has-focus')(blocks[1]!));
  assert.equal(nodes.filter(hasClass('code-block-title')).map(text)[0], 'train.py');
  assert.equal(nodes.filter(hasClass('is-highlighted')).length, 1);
  assert.equal(nodes.filter(hasClass('is-diff-add')).length, 1);
  assert.equal(nodes.filter(hasClass('is-diff-remove')).length, 1);
  assert.equal(nodes.filter(hasClass('is-focused')).length, 1);
  assert.equal(attr(nodes.find(hasClass('is-diff-add'))!, 'role'), 'insertion');
  assert.equal(attr(nodes.find(hasClass('is-diff-remove'))!, 'role'), 'deletion');
  const secondCode = nodes.filter(tag('code'))[1]!;
  assert.equal(
    text(secondCode),
    ['import numpy as np', 'x = np.zeros(4)', 'y = x + 1', 'z = x - 1', 'print(y)', ''].join('\n'),
  );
});

test('P0 回归：字符串/纯文本/未知语言中的指令字面量不被误删，引号标题内参数不误解析，支持注释转义', async () => {
  const pyTriple = [
    '```python',
    'doc = """',
    '# [!code focus]',
    '"""',
    '# \\[!code focus]',
    'x = 1 # real note [!code highlight]',
    'y = 2 # [!code ++]',
    '```',
  ].join('\n');
  const plain = ['```', '# [!code focus]', '// [!code ++]', '```'].join('\n');
  const unknown = ['```unknownlang', '# [!code focus]', '```'].join('\n');
  const trickyMeta = [
    '```python title="sample {2} noLineNumbers v1"',
    'a = 1',
    'b = 2',
    'c = 3',
    'd = 4',
    '```',
  ].join('\n');
  const quotedMeta = [
    '```ts title=\'a<b> & "c" {1}\' {2,4-5} {0} {5-2} {abc} showLineNumbers noLineNumbers',
    'const l1 = 1;',
    'const l2 = 2;',
    'const l3 = 3;',
    'const l4 = 4;',
    'const l5 = 5;',
    '```',
  ].join('\n');
  const escapedQuoteMeta = [
    '```ts title="a<b> & \\\\"c\\\\" {1}"',
    'const ok = 1;',
    '```',
  ].join('\n');

  const pyNodes = await render(pyTriple);
  const pyCode = pyNodes.filter(tag('code'))[0]!;
  assert.equal(
    text(pyCode),
    ['doc = """', '# [!code focus]', '"""', '# [!code focus]', 'x = 1 # real note', 'y = 2', ''].join('\n'),
  );
  assert.equal(pyNodes.filter(hasClass('has-focus')).length, 0);
  assert.equal(pyNodes.filter(hasClass('is-highlighted')).length, 1);
  assert.equal(pyNodes.filter(hasClass('is-diff-add')).length, 1);

  const plainNodes = await render(plain);
  assert.equal(text(plainNodes.filter(tag('code'))[0]!), '# [!code focus]\n// [!code ++]\n');
  assert.equal(plainNodes.filter(hasClass('has-focus')).length, 0);

  const unknownNodes = await render(unknown);
  assert.equal(text(unknownNodes.filter(tag('code'))[0]!), '# [!code focus]\n');
  assert.equal(unknownNodes.filter(hasClass('has-focus')).length, 0);

  const trickyNodes = await render(trickyMeta);
  assert.equal(trickyNodes.filter(hasClass('code-block-title')).map(text)[0], 'sample {2} noLineNumbers v1');
  assert.equal(trickyNodes.filter(hasClass('is-highlighted')).length, 0);
  assert.equal(trickyNodes.filter(hasClass('has-line-numbers')).length, 1);

  const quotedNodes = await render(quotedMeta);
  assert.equal(quotedNodes.filter(hasClass('code-block-title')).map(text)[0], 'a<b> & "c" {1}');
  assert.equal(quotedNodes.filter(hasClass('is-highlighted')).length, 3);
  assert.equal(quotedNodes.filter(hasClass('has-line-numbers')).length, 0);

  const escapedQuoteNodes = await render(escapedQuoteMeta);
  assert.equal(escapedQuoteNodes.filter(hasClass('code-block-title')).map(text)[0], 'a<b> & "c" {1}');
  assert.equal(escapedQuoteNodes.filter(hasClass('is-highlighted')).length, 0);

  // 验证前导缩进计算（空格=1，Tab=2，零缩进不写多余变量）与原始文本完全保留。
  const indentInput = ['```python', 'def demo():', '    a = 1', '\t\tb = 2', '  \tc = 3', '```'].join('\n');
  const indentNodes = await render(indentInput);
  const indentLines = indentNodes.filter(hasClass('code-line'));
  assert.deepEqual(
    indentLines.map(node => attr(node, 'style') ?? ''),
    ['', '--code-indent:4', '--code-indent:4', '--code-indent:4'],
  );
  assert.equal(text(indentNodes.filter(tag('code'))[0]!), 'def demo():\n    a = 1\n\t\tb = 2\n  \tc = 3\n');
});

test('P0 复核回归：跨行 JS/HTML 块注释保留分隔符、外层 Markdown 嵌套代码不被消费、标题转义与参数边界严格隔离', async () => {
  const { Script } = await import('node:vm');

  // 1) 跨行 JS 块注释：只移除指令标记，保留 /* 与 */，且输出仍为合法 JS 语法。
  const jsMultiline = [
    '```js',
    'const x = 1; /* [!code focus]',
    ' still commented */',
    'const y = 2; /* [!code highlight] */',
    'const z = 3; /* start',
    ' end [!code ++] */',
    'const tpl = `// [!code focus]`;',
    '```',
  ].join('\n');
  const jsNodes = await render(jsMultiline);
  const jsOutput = text(jsNodes.filter(tag('code'))[0]!);
  const expectedJs = [
    'const x = 1; /*',
    ' still commented */',
    'const y = 2;',
    'const z = 3; /* start',
    ' end */',
    'const tpl = `// [!code focus]`;',
    '',
  ].join('\n');
  assert.equal(jsOutput, expectedJs);
  assert.doesNotThrow(() => new Script(jsOutput), '清理后的 JS 跨行注释应保持合法语法');
  assert.equal(jsNodes.filter(hasClass('is-focused')).length, 1);
  assert.equal(jsNodes.filter(hasClass('is-highlighted')).length, 1);
  assert.equal(jsNodes.filter(hasClass('is-diff-add')).length, 1);

  // 2) 跨行 HTML 注释：保留 <!-- 与 -->，同行配对注释可整段移除。
  const htmlMultiline = [
    '```html',
    '<div> <!-- [!code focus]',
    ' still commented -->',
    '<p>ok</p> <!-- [!code ++] -->',
    '</div>',
    '```',
  ].join('\n');
  const htmlNodes = await render(htmlMultiline);
  assert.equal(
    text(htmlNodes.filter(tag('code'))[0]!),
    ['<div> <!--', ' still commented -->', '<p>ok</p>', '</div>', ''].join('\n'),
  );
  assert.equal(htmlNodes.filter(hasClass('is-focused')).length, 1);
  assert.equal(htmlNodes.filter(hasClass('is-diff-add')).length, 1);

  // 3) Shell heredoc 中的指令字面量原样保留。
  const shellHeredoc = [
    '```bash',
    "cat <<'EOF'",
    '# [!code focus]',
    'EOF',
    '```',
  ].join('\n');
  const heredocNodes = await render(shellHeredoc);
  assert.equal(text(heredocNodes.filter(tag('code'))[0]!), "cat <<'EOF'\n# [!code focus]\nEOF\n");
  assert.equal(heredocNodes.filter(hasClass('has-focus')).length, 0);

  // 4) 外层 Markdown 示例内嵌 JS 注释原样保留，不触发内层聚焦；外层自身高亮参数 {2} 仍有效。
  const outerMd = [
    '~~~~md {2}',
    '```js',
    '// [!code focus]',
    'let x = 1;',
    '```',
    '~~~~',
  ].join('\n');
  const outerMdNodes = await render(outerMd);
  assert.equal(
    text(outerMdNodes.filter(tag('code'))[0]!),
    ['```js', '// [!code focus]', 'let x = 1;', '```', ''].join('\n'),
  );
  assert.equal(outerMdNodes.filter(hasClass('has-focus')).length, 0);
  assert.equal(outerMdNodes.filter(hasClass('is-highlighted')).length, 1);

  // 5) 原始 Markdown 标题单反斜杠引号转义与紧邻闭引号参数边界（含引用、列表与实体）。
  const body4 = ['a = 1', 'b = 2', 'c = 3', 'd = 4'].join('\n');
  const metaCases = [
    String.raw`\`\`\`python title="sample \" {2} noLineNumbers v1"`,
    body4,
    '```',
    '',
    '```python title="sample"{2}',
    body4,
    '```',
    '',
    '```python title="sample"noLineNumbers',
    body4,
    '```',
    '',
    '```python title="sample" {2} noLineNumbers',
    body4,
    '```',
    '',
    '```python title="unclosed {2} noLineNumbers',
    body4,
    '```',
    '',
    String.raw`> \`\`\`python title="a &amp; \"b\" {2}"`,
    '> a = 1',
    '> b = 2',
    '> c = 3',
    '> d = 4',
    '> ```',
  ].join('\n').replaceAll('\\`', '`');

  const metaNodes = await render(metaCases);
  const metaBlocks = metaNodes.filter(hasClass('code-block'));
  assert.equal(metaBlocks.length, 6);

  // Case 0: title="sample \" {2} noLineNumbers v1"
  assert.equal(elements(metaBlocks[0]!).filter(hasClass('code-block-title')).map(text)[0], 'sample " {2} noLineNumbers v1');
  assert.equal(elements(metaBlocks[0]!).filter(hasClass('is-highlighted')).length, 0);
  assert.ok(hasClass('has-line-numbers')(metaBlocks[0]!));

  // Case 1: title="sample"{2} -> 紧邻闭引号的花括号不触发高亮
  assert.equal(elements(metaBlocks[1]!).filter(hasClass('is-highlighted')).length, 0);
  assert.ok(hasClass('has-line-numbers')(metaBlocks[1]!));

  // Case 2: title="sample"noLineNumbers -> 紧邻闭引号的开关不影响行号
  assert.ok(hasClass('has-line-numbers')(metaBlocks[2]!));

  // Case 3: title="sample" {2} noLineNumbers -> 独立参数正常生效
  assert.equal(elements(metaBlocks[3]!).filter(hasClass('code-block-title')).map(text)[0], 'sample');
  assert.equal(elements(metaBlocks[3]!).filter(hasClass('is-highlighted')).length, 1);
  assert.ok(!hasClass('has-line-numbers')(metaBlocks[3]!));

  // Case 4: 未闭合引号不泄漏内部 {2} 与 noLineNumbers
  assert.equal(elements(metaBlocks[4]!).filter(hasClass('is-highlighted')).length, 0);
  assert.ok(hasClass('has-line-numbers')(metaBlocks[4]!));

  // Case 5: 引用内围栏 + HTML 实体 + 单反斜杠转义引号
  assert.equal(elements(metaBlocks[5]!).filter(hasClass('code-block-title')).map(text)[0], 'a & "b" {2}');
  assert.equal(elements(metaBlocks[5]!).filter(hasClass('is-highlighted')).length, 0);
});

test('P1 复核回归：手写原始 HTML 不能伪造编译器元信息属性，交错合法围栏与同名源码互不串扰', async () => {
  const longTitle = 'A'.repeat(300);
  const input = [
    `<pre><code class="language-python" data-code-title="${longTitle}" data-code-ln="on" data-code-hl="1">x = 1\n</code></pre>`,
    '',
    '```python title="real.py" {1}',
    'x = 1',
    'y = 2',
    '```',
    '',
    '<pre><code data-code-title="fake" data-code-ln="on" data-code-hl="1">x = 1\n</code></pre>',
    '',
    '行内代码 <code data-code-title="inline">foo</code>。',
  ].join('\n');
  const { contentHtml } = await markdownToHtml(input);
  assert.doesNotMatch(contentHtml, /data-code-title|data-code-hl|data-code-ln|data-fence-token/);
  const nodes = elements(parseFragment(contentHtml));
  const blocks = nodes.filter(hasClass('code-block'));
  assert.equal(blocks.length, 3);
  // 第 1 和第 3 块为手写 HTML，均不得获得标题、强制行号或高亮。
  assert.equal(elements(blocks[0]!).filter(hasClass('code-block-title')).length, 0);
  assert.ok(!hasClass('has-line-numbers')(blocks[0]!));
  assert.equal(elements(blocks[0]!).filter(hasClass('is-highlighted')).length, 0);

  // 第 2 块为合法 Markdown 围栏，正常保留标题和高亮。
  assert.equal(elements(blocks[1]!).filter(hasClass('code-block-title')).map(text)[0], 'real.py');
  assert.equal(elements(blocks[1]!).filter(hasClass('is-highlighted')).length, 1);

  assert.equal(elements(blocks[2]!).filter(hasClass('code-block-title')).length, 0);
  assert.ok(!hasClass('has-line-numbers')(blocks[2]!));
  assert.equal(elements(blocks[2]!).filter(hasClass('is-highlighted')).length, 0);
});

test('手写代码中的换行参与复制和折叠，保留带锚点的行与原生交互内容', async () => {
  const lines = Array.from({ length: 31 }, (_, index) => '  ' + index);
  const nodes = await render([
    '<pre><code>' + lines.join('<br>') + '</code></pre>',
    '<pre><code class="language-js">a<br id="line"><span>b<br>c</span></code></pre>',
    '<pre><code class="language-js"><a href="/blog">链接</a></code></pre>',
  ].join('\n\n'));
  assert.deepEqual(nodes.filter(tag('pre')).map(text), [lines.join('\n'), 'a\nb\nc', '链接']);
  assert.equal(nodes.filter(hasClass('is-long')).length, 1);
  assert.equal(nodes.filter(hasClass('code-block-copy-button')).length, 2);
  assert.ok(nodes.some(node => attr(node, 'id') === 'user-content-line'));
  assert.ok(nodes.some(node => attr(node, 'href') === '/blog'));
});

test('未知语言按文本显示，显式 ID 与混合 pre 内的作者节点保持原样', async () => {
  const nodes = await render([
    '~~~constructor', 'ok', '~~~', '', '~~~x"><img/src=x>', 'a', '~~~', '',
    '<pre id="demo"><code> a &amp; b </code></pre>', '', '<pre>引言<code>word</code>后文</pre>',
  ].join('\n'));
  assert.equal(nodes.filter(tag('img')).length, 0);
  const langLabel = nodes.filter(hasClass('code-block-language'))[0];
  const pres = nodes.filter(tag('pre'));
  const thirdPre = pres[2];
  const fourthPre = pres[3];
  assert.ok(langLabel && thirdPre && fourthPre);
  assert.equal(text(langLabel), 'Constructor');
  assert.equal(attr(thirdPre, 'id'), 'user-content-demo');
  assert.equal(text(fourthPre), '引言word后文');
  assert.equal(nodes.filter(tag('button')).length, 3);
});

test('仅真实行内或块公式引入数学样式，代码与伪造类名不触发加载', async () => {
  for (const input of ['$x$', '$$\nx = y\n$$']) assert.ok((await markdownToHtml(input)).hasMath);
  for (const input of ['`$x$`', '<span class="katex">文字</span>', '~~~\n$x$\n~~~']) {
    assert.equal((await markdownToHtml(input)).hasMath, false);
  }
});

test('只给开篇独立图高优先级，其他图片保留实际尺寸并延迟加载', async () => {
  for (const prefix of ['', '## 开头', '正文', '## 标题\n\n前言']) {
    const images = (await render([prefix, '![第一张](a.webp)', '![第二张](b.webp)'].join('\n\n'))).filter(tag('img'));
    const eager = !prefix || prefix === '## 开头';
    assert.equal(images.length, 2);
    assert.deepEqual(images.map(node => attr(node, 'loading')), [eager ? 'eager' : 'lazy', 'lazy']);
    assert.deepEqual(images.map(node => attr(node, 'fetchpriority')), [eager ? 'high' : undefined, undefined]);
    assert.ok(images.every(node => attr(node, 'width') === '20' && attr(node, 'height') === '10'));
  }
});

test('开篇无标题 NOTE 标记为导语，文中无标题 NOTE 不误判，手写 HTML 无法伪造导语或注释属性', async () => {
  const md = [
    '> [!NOTE]',
    '> 这是文章开篇导语。',
    '',
    '## 正文',
    '',
    '> [!NOTE]',
    '> 这是正文中的无标题提示块，不应被当成导语。',
    '',
    '<div class="callout callout-note" data-callout-lead="true"><sup data-note-ref="true">9</sup></div>',
  ].join('\n');
  const nodes = await render(md);
  const callouts = nodes.filter(hasClass('callout'));
  assert.equal(callouts.length, 2);
  assert.equal(attr(callouts[0]!, 'data-callout-lead'), 'true');
  assert.equal(attr(callouts[1]!, 'data-callout-lead'), undefined);
  assert.equal(nodes.filter(node => attr(node, 'data-note-ref') === 'true').length, 0);
});

test('精准区分注释角标（手写数字、方括号、空底数 LaTeX）与数学上标（含中文紧邻与强调包装 R²、Wᴼ、公式指数）', async () => {
  const md = [
    '测试<strong><em>序列传导</em></strong><strong><sup>1</sup></strong>、方括号<sup>[2]</sup>、公式后 $\\theta - \\gamma v_{t-1}$<sup>3</sup> 与独立公式注释 $^{4}$、$^{10}$。',
    '',
    '数学上标保留原样：决定系数（R<sup>2</sup>）、系数为R<sup>2</sup>、**R**<sup>2</sup>、矩阵 W<sup>O</sup>、10<sup>3</sup> 以及公式 $g_t^2 + \\beta_1^t$。',
    '',
    '> 1：序列传导说明。',
    '>',
    '> 2：即使存在同编号注释，中文紧邻与粗体包装的数学底数仍不得误标为注释。',
    '>',
    '> 3：公式位置说明。',
    '>',
    '> 4：单位不一致说明。',
    '> 10：同段无空行相连的注释也能被正确识别。',
  ].join('\n');
  const nodes = await render(md);
  const sups = nodes.filter(tag('sup'));
  const markedSups = sups.filter(node => attr(node, 'data-note-ref') === 'true').map(text);
  const unmarkedSups = sups.filter(node => attr(node, 'data-note-ref') !== 'true').map(text);
  assert.deepEqual(markedSups, ['1', '[2]', '3']);
  assert.deepEqual(unmarkedSups, ['2', '2', '2', 'O', '3']);

  const katexNodes = nodes.filter(hasClass('katex'));
  const markedKatex = katexNodes.filter(node => attr(node, 'data-note-ref') === 'true');
  assert.equal(katexNodes.length, 4);
  assert.equal(markedKatex.length, 2);
  assert.deepEqual(
    markedKatex.map(node => elements(node).filter(tag('annotation')).map(text)[0]),
    ['^{4}', '^{10}'],
  );
});

test('按场景区分参考资料列表、分组书目、正文/引用链接、原始地址与独立附件，防止误判与非法嵌套且保留安全检索词', async () => {
  const rawFallback = 'https://archive.example.org/appendix/fallback.html';
  const bodyRawUrl = 'https://spec.example.org/v1';
  const slidePdf = 'https://slides.example.edu/course/lec6.pdf';
  const md = [
    '## API Reference',
    '',
    '[API 链接不应判为书目](https://api.example.org/v1)',
    '',
    '## 1. 正文段落',
    '',
    '行内提及 [论文链接](https://paper.example.org/pdf/1706.03762) 与原始地址 [' + bodyRawUrl + '](' + bodyRawUrl + ')。',
    '',
    '[**![带强调图片链接](a.webp)**](https://media.example.org/photo)',
    '',
    '[正文推荐 A](https://notes.example.org/posts/a/)',
    '',
    '[正文推荐 B](https://www.blog.example.org/tech/b/)',
    '',
    `> 11：[Lecture 6](${slidePdf})`,
    '',
    '[report.pdf](docs/report.pdf)',
    '',
    '[下载原文件](docs/manual.pdf)',
    '',
    '---',
    '',
    '### Reference',
    '',
    '[三级参考条目](https://sub.example.org/item)',
    '',
    '## 二、恢复正文章节',
    '',
    '[二级标题应退出三级参考区](https://body.example.org/after-h3)',
    '',
    '## 三、Conclusion & Reference',
    '',
    '这里是混合章节中的普通结论段落，不应被误转为参考文献列表。',
    '',
    '[Sample Paper](https://paper.example.org/pdf/1706.03762?sig=TOP_SECRET_QUERY#frag-secret)',
    '',
    '[Guide Article](https://www.datacamp.example/tutorial/sample)',
    '',
    `[${rawFallback}](${rawFallback})`,
    '',
    '\\[1\\]:<br>',
    '[Entry One](<https://en.wiki.example/wiki/Entry_One>)<br>',
    '[Entry Two](<https://www.grammar.example/blog/entry-two/>)',
    '',
    '## 附录',
    '',
    '[附录普通链接](https://appendix.example.org/note)',
  ].join('\n');

  const { contentHtml, text: searchable, searchKeywords } = await markdownToHtml(md);

  // 0. 序列化原始输出中绝不出现 <p> 嵌套 <ul> 的非法 HTML（避免仅依赖 parse5 纠错掩盖缺陷）。
  assert.doesNotMatch(contentHtml, /<p\b[^>]*>(?:(?!<\/p>)[\s\S])*?<ul\b/i, '原始 HTML 禁止在 <p> 内嵌套 <ul>');

  const fragment = parseFragment(contentHtml);
  const nodes = elements(fragment);

  // 1. API Reference、带强调包装的图片链接、h3 参考区后的 h2 正文均不误判。
  for (const label of ['API 链接不应判为书目', '二级标题应退出三级参考区', '附录普通链接', '正文推荐 A', '正文推荐 B', 'Lecture 6', '论文链接']) {
    const anchor = nodes.find(node => node.tagName === 'a' && text(node) === label);
    assert.ok(anchor, '缺少链接: ' + label);
    assert.ok(!hasClass('content-link--reference')(anchor), `${label} 不应误判为参考文献`);
    assert.ok(!hasClass('content-link--attachment')(anchor), `${label} 不应误判为附件`);
  }
  const wrappedImgLink = nodes.find(node => node.tagName === 'a' && attr(node, 'href') === 'https://media.example.org/photo');
  assert.ok(wrappedImgLink && !hasClass('content-link')(wrappedImgLink), '带强调层图片链接必须递归排除');

  // 2. 混合参考章节中的普通结论段落保留原样。
  assert.ok(nodes.some(node => node.tagName === 'p' && text(node).includes('普通结论段落')));

  // 3. 独立附件与原始技术 URL 各自精准分类，且普通 PDF 不升级为显式嵌入。
  const attachments = nodes.filter(hasClass('content-link--attachment'));
  assert.equal(attachments.length, 2);
  assert.deepEqual(attachments.map(text), ['report.pdf', '下载原文件']);
  assert.equal(attr(attachments[0]!, 'data-file-type'), undefined, '已带 .pdf 后缀的文件名不重复标注 PDF');
  assert.equal(attr(attachments[1]!, 'data-file-type'), 'PDF');
  assert.equal(nodes.filter(node => attr(node, 'data-embed-kind') === 'pdf').length, 0);

  const rawUrls = nodes.filter(hasClass('content-link--url'));
  assert.equal(rawUrls.length, 1);
  assert.equal(text(rawUrls[0]!), bodyRawUrl);

  // 4. 文末参考列表与分组书目（[1]:）正确生成语义列表、去 www. 来源域名与未核实裸 URL 单色兜底。
  const refLists = nodes.filter(hasClass('content-reference-list'));
  assert.equal(refLists.length, 3);
  const refGroups = nodes.filter(hasClass('content-reference-group'));
  assert.equal(refGroups.length, 1);
  assert.equal(text(elements(refGroups[0]!).find(hasClass('content-reference-group-label'))!), '[1]:');

  const refLinks = nodes.filter(hasClass('content-link--reference'));
  assert.equal(refLinks.length, 6);
  assert.deepEqual(
    refLinks.map(link => text(elements(link).find(hasClass('content-link-title'))!)),
    ['三级参考条目', 'Sample Paper', 'Guide Article', rawFallback, 'Entry One', 'Entry Two'],
  );
  const sources = refLinks.map(link => {
    const src = elements(link).find(hasClass('content-link-source'));
    return src ? text(src) : null;
  });
  assert.deepEqual(sources, ['sub.example.org', 'paper.example.org', 'datacamp.example', null, 'en.wiki.example', 'grammar.example']);
  assert.ok(hasClass('content-link--raw')(refLinks[3]!), '未核实裸 URL 应走单色兜底且不重复域名');

  // 5. 派生来源域名不得污染正文文本，但独立 searchKeywords 保留安全域名与论文编号且剔除查询参数与片段。
  assert.ok(searchable.includes('Sample Paper'));
  assert.ok(searchable.includes(rawFallback));
  assert.ok(!searchable.includes('datacamp.example'));
  assert.ok(!searchable.includes('en.wiki.example'));
  assert.ok(searchKeywords.includes('1706.03762'));
  assert.ok(searchKeywords.includes('datacamp.example'));
  assert.ok(!searchKeywords.some(term => term.includes('TOP_SECRET_QUERY') || term.includes('frag-secret')));
});

test('参考文献结构转换无损保留段落、分组与列表上的清洗后锚点 ID，冲突时保留原结构', async () => {
  const md = [
    '[跳单条](#single-ref) [跳二号](#second-ref) [跳分组](#group-ref) [跳列表](#list-p-ref) [跳冲突项](#li-id) [跳冲突段](#p-id)',
    '',
    '## Reference',
    '',
    '<p id="single-ref"><a href="https://one.example.org">目标一</a></p>',
    '',
    '<p id="second-ref"><a href="https://two.example.org">目标二</a></p>',
    '',
    '<p id="group-ref">[1]:<br><a href="https://three.example.org">分组目标</a></p>',
    '',
    '<ul><li><p id="list-p-ref"><a href="https://four.example.org">宽松列表迁移</a></p></li></ul>',
    '',
    '<ul><li id="li-id"><p id="p-id"><a href="https://five.example.org">双 ID 冲突保原样</a></p></li></ul>',
  ].join('\n');

  const { contentHtml, ids, links } = await markdownToHtml(md);
  for (const expectedId of [
    'user-content-single-ref',
    'user-content-second-ref',
    'user-content-group-ref',
    'user-content-list-p-ref',
    'user-content-li-id',
    'user-content-p-id',
  ]) {
    assert.ok(ids.includes(expectedId), '缺失保留的锚点 ID: ' + expectedId);
    assert.ok(links.includes('#' + expectedId), '站内锚点未对齐到清洗后 ID: ' + expectedId);
  }
  const nodes = elements(parseFragment(contentHtml));
  assert.equal(nodes.filter(hasClass('content-link--reference')).length, 4, '无冲突条目正常转为参考文献，双 ID 冲突列表保留原结构');
});
