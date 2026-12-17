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
  assert.ok(hasClass('hljs')(fenced));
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
  for (const source of sources) {
    const { slug } = source.post;
    const post = await compile(source, sources, sampleResolver);
    const nodes = elements(parseFragment(post.contentHtml));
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
});

test('静态代码工具栏区分 20 与 21 行，锚点不重名，复制区与索引不含控件文本', async () => {
  const lines = Array.from({ length: 21 }, (_, i) => '  // <' + i + '> & " ' + '\t');
  const snippet = '~~~ts\n' + lines.slice(0, 20).join('\n') + '\n~~~';
  const long = '~~~\n' + lines.join('\n') + '\n~~~';
  const { contentHtml, text: searchable, ids } = await markdownToHtml(['## post-code-1', snippet, long].join('\n\n'));
  const nodes = elements(parseFragment(contentHtml));
  assert.equal(searchable, 'post-code-1');
  assert.deepEqual(ids, ['post-code-1', 'post-code-2', 'post-code-3']);
  assert.deepEqual(nodes.filter(tag('pre')).map(text), [lines.slice(0, 20).join('\n') + '\n', lines.join('\n') + '\n']);
  assert.deepEqual(nodes.filter(hasClass('code-block-language')).map(text), ['TypeScript', 'Code']);
  assert.deepEqual(nodes.filter(tag('button')).map(node => attr(node, 'aria-controls')), [ids[1], ids[2], ids[2]]);
  assert.ok(nodes.filter(tag('button')).every(node => attr(node, 'disabled') === ''));
  assert.ok(nodes.filter(tag('pre')).every(node =>
    attr(node, 'tabindex') === '0' && attr(node, 'role') === 'group' && attr(node, 'aria-label')));
  assert.equal(nodes.filter(hasClass('is-long')).length, 1);
  assert.equal(nodes.filter(node => attr(node, 'aria-expanded') === 'false').length, 1);
  assert.equal(nodes.filter(node => attr(node, 'role') === 'status').length, 2);
});

test('手写代码中的换行参与复制和折叠，保留带锚点的行与原生交互内容', async () => {
  const lines = Array.from({ length: 21 }, (_, index) => '  ' + index);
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
