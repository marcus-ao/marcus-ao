import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import rehypeStringify from 'rehype-stringify';
import { unified } from 'unified';
import { DEFAULT_ASSET_CDN_ORIGIN, DEFAULT_SITE_URL } from '@/lib/config/env';
import { digest } from '@/lib/content/catalog';
import { defaultEmbedRegistry, htmlSandboxEmbedAdapter } from '@/lib/content/embeds';
import { compile, type Resolver } from '@/lib/content/markdown';
import { parseSource } from '@/lib/content/source';
import { inspectPage } from '../../scripts/verify/checks/dom';
import { fixture } from '../fixtures/site';
import { publicationSources } from '../fixtures/publication';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

function elements(node: Node): Element[] {
  const children = 'childNodes' in node ? node.childNodes.flatMap(elements) : [];
  return 'tagName' in node ? [node, ...children] : children;
}

const attr = (node: Element, key: string) => node.attrs.find(a => a.name === key)?.value;

function makeSource(body: string, locale: 'zh-CN' | 'en-US' = 'zh-CN') {
  const raw = [
    '---',
    'status: published',
    'title: 嵌入测试',
    'date: 2026-04-01',
    `locale: ${locale}`,
    '---',
    '',
    body,
  ].join('\n');
  return parseSource('blog/embed-demo.md', raw)!;
}

test('手写原始 iframe / video / audio / embed / object 标签被 rehype-sanitize 彻底剥离', async () => {
  const source = makeSource([
    '保留这段正文。',
    '',
    '<iframe src="https://evil.invalid/x"></iframe>',
    '<video src="https://evil.invalid/v.mp4" controls></video>',
    '<audio src="https://evil.invalid/a.mp3" controls></audio>',
    '<embed src="https://evil.invalid/e.swf">',
    '<object data="https://evil.invalid/o.pdf"></object>',
  ].join('\n'));
  const resolver: Resolver = async ({ url }) => ({ href: url, width: 10, height: 10 });
  const result = await compile(source, [source], resolver);
  assert.doesNotMatch(result.contentHtml, /<(?:iframe|video|audio|embed|object)\b/i);
  assert.equal(result.text, '保留这段正文。');
});

test('Obsidian 嵌图管道符尺寸参数被剥离，保留真实图注且不渲染 <figcaption>600</figcaption>', async () => {
  const source = makeSource([
    '![[hero.png|600]]',
    '',
    '![[hero.png|架构图|600x400]]',
    '',
    '![[hero.png|说明文字]]',
  ].join('\n'));
  const resolver: Resolver = async ({ url }) => ({
    href: '/content/blog/' + url,
    width: 600,
    height: 400,
    origin: 'local',
    kind: 'image',
  });
  const result = await compile(source, [source], resolver);
  const nodes = elements(parseFragment(result.contentHtml));
  const captions = nodes
    .filter(n => n.tagName === 'figcaption')
    .map(n => (n.childNodes[0] && 'value' in n.childNodes[0] ? n.childNodes[0].value : ''));
  assert.deepEqual(captions, ['架构图', '说明文字']);
  assert.doesNotMatch(result.contentHtml, /<figcaption[^>]*>600/);
});

test('普通 PDF 链接维持下载行为，显式嵌入替换外层 figure 无双层嵌套且控件文案不污染检索文本', async t => {
  const site = await fixture(t);
  const postFile = 'blog/笔记/入门 一.md' as const;
  const pdfKey = 'blog/笔记/files/sample.pdf';
  const pdfBytes = Buffer.from('%PDF-1.4\n%sample\n%%EOF\n', 'utf8');
  await site.put('content/' + pdfKey, pdfBytes);
  site.approvals[pdfKey] = { sha256: digest(pdfBytes), uses: ['download'] };
  await site.approve();

  await site.put(
    'content/' + postFile,
    String(publicationSources[postFile]) + [
      '',
      '[下载原文件](files/sample.pdf)',
      '',
      '![[files/sample.pdf|附带图注]]',
    ].join('\n'),
  );

  const built = await site.build(true);
  const bodyHash = built.manifest.bodies['blog/笔记/入门 一']!;
  const body = JSON.parse(await site.text(`build/content/bodies/${bodyHash}.json`)) as { contentHtml: string };
  const record = site.getSearchRecords().find(item => item.url === '/blog/%E7%AC%94%E8%AE%B0/%E5%85%A5%E9%97%A8%20%E4%B8%80');
  assert.ok(record);

  const nodes = elements(parseFragment(body.contentHtml));
  // 1. 普通链接仍保留原有下载链接。
  assert.ok(body.contentHtml.includes('>下载原文件</a>'));
  // 2. 显式 PDF 嵌入生成单层 <figure data-embed-kind="pdf">，绝无双层 <figure> 嵌套。
  const pdfFigures = nodes.filter(n => n.tagName === 'figure' && attr(n, 'data-embed-kind') === 'pdf');
  assert.equal(pdfFigures.length, 1);
  assert.equal(elements(pdfFigures[0]!).filter(n => n.tagName === 'figure').length, 1);
  // 3. 本地 PDF 仅提供“下载 PDF”按钮，不提供误导性的“打开阅读”。
  assert.ok(body.contentHtml.includes('下载 PDF'));
  assert.ok(!body.contentHtml.includes('打开阅读'));
  // 4. 控件文案不污染检索文本，但作者图注保留。
  assert.ok(!record.content.includes('下载 PDF'));
  assert.ok(!record.content.includes('sample.pdf'));
  assert.ok(record.content.includes('附带图注'));

  // 5. 行内混排非图片嵌入必须编译报错要求独占一行。
  await site.put(
    'content/' + postFile,
    String(publicationSources[postFile]) + '\n\n请看 ![PDF](files/sample.pdf) 详情\n',
  );
  await assert.rejects(() => site.build(false), /非图片嵌入必须独占一行书写/);
});

test('R2 视频与 R2 PDF 嵌入生成合法受控标签，且纯视频短贴通过 compile 与 verify:site dom 巡检', async () => {
  const videoResolver: Resolver = async ({ role }) => {
    assert.equal(role, 'embed');
    return {
      logicalKey: 'blog/embed-demo/clip.mp4',
      href: `${DEFAULT_ASSET_CDN_ORIGIN}/media/blog/embed-demo/clip.11111111.mp4`,
      mime: 'video/mp4',
      kind: 'video',
      origin: 'asset',
      bytes: 2_500_000,
    };
  };
  const pureVideo = makeSource('![演示视频](clip.mp4)');
  const compiled = await compile(pureVideo, [pureVideo], videoResolver);
  assert.equal(compiled.text, '');
  assert.match(compiled.contentHtml, /<figure class="markdown-figure markdown-embed-video" data-embed-kind="video"/);
  assert.match(compiled.contentHtml, /<video controls preload="metadata" playsinline/);

  // 同步验证 scripts/verify/checks/dom.ts 的 inspectPage 放行纯视频短贴。
  const pageHtml = `<!doctype html><html lang="zh-CN"><head>
    <link rel="canonical" href="${DEFAULT_SITE_URL}/blog/embed-demo">
    <meta property="og:type" content="article">
    <meta property="og:image" content="${DEFAULT_SITE_URL}/og/blog/embed-demo?v=0123456789abcdef">
    <meta name="twitter:image" content="${DEFAULT_SITE_URL}/og/blog/embed-demo?v=0123456789abcdef">
    <meta property="article:published_time" content="2026-04-01">
  </head><body><main id="main-content" lang="zh-CN">
    <header data-slot="article-header"><h1>嵌入测试</h1><time datetime="2026-04-01">2026-04-01</time></header>
    <div data-slot="markdown-body" class="markdown-body">${compiled.contentHtml}</div>
  </main></body></html>`;
  const inspected = inspectPage(pageHtml, new URL(`${DEFAULT_SITE_URL}/blog/embed-demo`), {
    title: '嵌入测试',
    tags: [],
    date: '2026-04-01',
  });
  assert.ok(inspected.summary.body);

  // R2 托管 PDF 渲染“打开阅读”与“下载 PDF”双链接。
  const pdfEl = defaultEmbedRegistry.render(
    {
      logicalKey: 'blog/embed-demo/spec.pdf',
      href: `${DEFAULT_ASSET_CDN_ORIGIN}/media/blog/embed-demo/spec.22222222.pdf`,
      mime: 'application/pdf',
      kind: 'pdf',
      origin: 'asset',
      bytes: 3_145_728,
    },
    { file: 'blog/embed-demo.md', line: 10, locale: 'zh-CN', alt: '规格书', isLeadCover: false },
  );
  const pdfHtml = unified().use(rehypeStringify).stringify({ type: 'root', children: [pdfEl] });
  assert.ok(pdfHtml.includes('打开阅读'));
  assert.ok(pdfHtml.includes('下载 PDF'));
  assert.ok(pdfHtml.includes('rel="noopener noreferrer"'));
});

test('HTML 沙箱嵌入强制要求独立 eTLD+1 根域，拒绝同父域子域或同源，合法时仅授 allow-scripts', () => {
  const prevSandbox = process.env.NEXT_PUBLIC_SANDBOX_ORIGIN;
  const ctx = { file: 'blog/demo.md', line: 12, locale: 'zh-CN' as const, alt: '交互演示', isLeadCover: false };
  const makeMedia = (originBase: string) => ({
    logicalKey: 'blog/demo/widget.html',
    href: `${originBase}/sandbox/blog/demo/widget.aaaaaaaa.html`,
    mime: 'text/html',
    kind: 'html-sandbox' as const,
    origin: 'sandbox' as const,
  });

  try {
    // 1. 未配置 NEXT_PUBLIC_SANDBOX_ORIGIN 拒绝。
    delete process.env.NEXT_PUBLIC_SANDBOX_ORIGIN;
    assert.throws(
      () => htmlSandboxEmbedAdapter.render(makeMedia('https://marcus-sandbox.pages.dev'), ctx),
      /NEXT_PUBLIC_SANDBOX_ORIGIN/,
    );

    // 2. 同父域子域名拒绝。
    process.env.NEXT_PUBLIC_SANDBOX_ORIGIN = 'https://sandbox.marcusao.stream';
    assert.throws(
      () => htmlSandboxEmbedAdapter.render(makeMedia('https://sandbox.marcusao.stream'), ctx),
      /独立可注册根域/,
    );

    // 3. 与 siteUrl 或 assetCdnOrigin 同源拒绝。
    process.env.NEXT_PUBLIC_SANDBOX_ORIGIN = DEFAULT_SITE_URL;
    assert.throws(
      () => htmlSandboxEmbedAdapter.render(makeMedia(DEFAULT_SITE_URL), ctx),
      /同源/,
    );
    process.env.NEXT_PUBLIC_SANDBOX_ORIGIN = DEFAULT_ASSET_CDN_ORIGIN;
    assert.throws(
      () => htmlSandboxEmbedAdapter.render(makeMedia(DEFAULT_ASSET_CDN_ORIGIN), ctx),
      /同源/,
    );

    // 4. 独立根域通过，且 iframe 严格锁定 sandbox="allow-scripts" 与零危险权限。
    process.env.NEXT_PUBLIC_SANDBOX_ORIGIN = 'https://marcus-sandbox.pages.dev';
    const rendered = htmlSandboxEmbedAdapter.render(makeMedia('https://marcus-sandbox.pages.dev'), {
      ...ctx,
      caption: '沙箱图注',
    });
    const iframe = rendered.children.find(child => child.type === 'element' && child.tagName === 'iframe');
    assert.ok(iframe && iframe.type === 'element');
    assert.deepEqual(iframe.properties.sandbox, ['allow-scripts']);
    assert.equal(iframe.properties.allow, '');
    assert.equal(iframe.properties.referrerPolicy, 'no-referrer');
    assert.equal(iframe.properties.loading, 'lazy');
    const html = unified().use(rehypeStringify).stringify({ type: 'root', children: [rendered] });
    assert.ok(html.includes('sandbox="allow-scripts"'));
    assert.ok(html.includes('allow=""'));
    assert.ok(html.includes('referrerpolicy="no-referrer"'));
    assert.ok(html.includes('loading="lazy"'));
    assert.doesNotMatch(html, /allow-same-origin|allow-top-navigation|allow-popups/);
  } finally {
    if (prevSandbox === undefined) delete process.env.NEXT_PUBLIC_SANDBOX_ORIGIN;
    else process.env.NEXT_PUBLIC_SANDBOX_ORIGIN = prevSandbox;
  }
});
