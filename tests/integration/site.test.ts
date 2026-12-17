import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { audit, downloadType, localTarget, recordPageImages } from '../../scripts/verify/checks/audit';
import { checkLinks, inspectPage, sameMembers } from '../../scripts/verify/checks/dom';
import { DEFAULT_ASSET_CDN_ORIGIN } from '@/lib/config/env';

const home = new URL('https://example.invalid/');
function sample(links = '') {
  return `<!doctype html><html><head>
    <link rel="canonical" href="${home}">
    <meta property="og:type" content="website">
    <meta property="og:image" content="${home}opengraph-image?v=0123456789abcdef">
    <meta name="twitter:image" content="${home}opengraph-image?v=0123456789abcdef">
    </head><body><main id="main-content"><h1>Test</h1>${links}</main></body></html>`;
}

test('按最终 HTML 查找相对地址与跨页片段，坏链必须中断', () => {
  const page = (html: string) => new Map<string, { ids: Set<string>; links: URL[] }>([
    ['/', inspectPage(sample(html), home)],
    ['/blog', { ids: new Set(['章节']), links: [] }],
  ]);
  const link = '<a href="./blog#%E7%AB%A0%E8%8A%82">章节</a>';
  const files = new Set(['/data%20set.csv?version=1']);
  checkLinks(page(link + '<a href="data%20set.csv?version=1#part">下载</a>'), files);
  assert.throws(() => checkLinks(page(link.replace('./blog', './missing')), files), /未发布.*missing/);
  assert.throws(() => checkLinks(page(link.replace('#', '#wrong')), files), /悬空锚点/);
  assert.throws(() => checkLinks(page('<a href="missing.csv">文件</a>'), files), /未发布.*missing.csv/);
});

test('重复 ID、辅助引用缺目标、危险协议、伪 canonical 和双分享图分歧均失败', () => {
  for (const body of [
    '<div id="main-content"></div>', '<p aria-labelledby="removed"></p>',
    '<a href="javascript:void(0)">危险链接</a>', '<h1>另一个标题</h1>',
  ]) {
    assert.throws(() => inspectPage(sample(body), home));
  }
  assert.throws(() => inspectPage(sample().replace('opengraph-image', 'other'), home), /分享图/);
  assert.throws(() => inspectPage(sample().replaceAll('?v=0123456789abcdef', ''), home), /分享图没有有效的版本/);
  assert.throws(() => inspectPage(sample().replace('href="', 'href="wrong'), home));
});

test('栏目与标签逐项核对，数量一致不能掩盖错项或重复项', () => {
  sameMembers(['b', 'a'], ['a', 'b'], '丢失条目');
  for (const other of [['a', 'a'], ['a', 'c'], ['b']]) {
    assert.throws(() => sameMembers(['a', 'b'], other, '错误成员'), /错误成员/);
    assert.throws(() => sameMembers(other, ['a', 'b'], '错误成员'), /错误成员/);
  }
});

test('巡检拒绝外站、协议相对 URL 及通过图片优化器访问外站', () => {
  const origin = new URL('http://127.0.0.1/');
  assert.throws(() => localTarget(home, '/'), /回环/);
  assert.throws(() => localTarget(origin, '//example.invalid'), /回环/);
  assert.throws(() => localTarget(origin, '/_next/image?url=' + encodeURIComponent(home.href)), /站外/);
  assert.throws(() => localTarget(origin, '/_next/image?url=/a&url=//example.invalid'), /站外/);
  assert.equal(localTarget(origin, '/_next/image?url=%2Fsafe.webp').origin, origin.origin);
});

test('生产巡检在跳转时直接报错，不继续请求目标', async t => {
  const requests: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(302, { location: '/unexpected' }).end();
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  await assert.rejects(audit(new URL('http://127.0.0.1:' + address.port)), /HTTP 302/);
  assert.deepEqual(requests, ['/sitemap.xml']);
});

test('纯图片和脚注页可巡检，普通隐藏标题与悬空回链仍需报错', () => {
  const inspect = (body: string) => inspectPage(
    sample('<header data-slot="article-header"><time datetime="2024-02-29"></time></header><div data-slot="markdown-body" class="markdown-body">' + body + '</div>')
      .replace('content="website">', 'content="article"><meta property="article:published_time" content="2024-02-29">')
      .replaceAll('opengraph-image', 'og/'),
    home,
    { title: 'Test', tags: [], date: '2024-02-29' },
  );
  assert.equal(inspect('<img src="/cover.png" alt="封面">').summary.images.length, 1);
  const html = '<a id="ref" href="#note" aria-describedby="label">1</a><section data-footnotes>' +
    '<h2 class="sr-only" id="label">脚注</h2><a id="note" href="#ref">返回</a></section>';
  const check = (body: string) => checkLinks(new Map([['/', inspect(body)]]), new Set());
  check(html);
  assert.throws(() => check(html.replace('#ref', '#lost')), /悬空/);
  assert.throws(() => inspect(html.replace('data-footnotes', '')), /锚点/);
  assert.throws(() => inspect(''), /正文为空/);
});

test('巡检识别大小写混合的附件类型，普通图片和伪后缀不作为下载', () => {
  for (const [name, type] of [['a.CSV', 'text/csv'], ['b.JsOn', 'application/json'], ['c.xML', 'application/xml'], ['d.PdF', 'application/pdf']] as const) {
    assert.equal(downloadType('/content/Dir/' + name), type);
  }
  for (const name of ['a.svg', 'a.csv.webp', 'file.xml.x', 'foo']) assert.equal(downloadType(name), undefined);
});

test('标题层级和标签入口不能缺失，分享日期要与可见时间一致', () => {
  assert.throws(() => inspectPage(sample('<h3>跳级</h3>'), home), /标题跳级/);
  const blog = new URL('/blog', home);
  const listing = sample().replace('href="' + home, 'href="' + blog);
  assert.throws(() => inspectPage(listing, blog), /标签总览/);
  inspectPage(listing.replace('</main>', '<a href="/tags">All tags</a></main>'), blog);
  const post = { title: 'Test', tags: [], date: '2024-02-29' };
  const html = sample('<header data-slot="article-header"><time datetime="2024-02-29"></time><time datetime="2026-03-11"></time></header><div data-slot="markdown-body" class="markdown-body">Content</div>')
    .replaceAll('opengraph-image', 'og/')
    .replace('content="website">', 'content="article"><meta property="article:published_time" content="2024-02-29"><meta property="article:modified_time" content="2026-03-11">');
  inspectPage(html, home, post);
  assert.throws(() => inspectPage(html.replace('2026-03-11', '2026-03-10'), home, post), /更新时间/);
  assert.throws(() => inspectPage(html.replace('2024-02-29', '2024-02-28'), home, post), /发布日期/);
});

test('列表页 R2 fill 封面无宽高属性可通过巡检，正文内 R2 图片缺宽高仍须阻断', () => {
  const blogUrl = new URL('/blog', home);
  const coverSrc = `${DEFAULT_ASSET_CDN_ORIGIN}/media/blog/demo/cover.11111111.gif`;
  const listHtml = sample(
    `<a href="/tags">All tags</a><a data-slot="post-card" href="/blog/demo"><img src="${coverSrc}" alt=""><span>1 min read</span></a>`,
  ).replace('href="' + home, 'href="' + blogUrl);
  const listPage = inspectPage(listHtml, blogUrl);
  assert.equal(listPage.summary.images.length, 1);
  assert.equal(listPage.summary.images[0]?.inBody, false);
  const images = new Set<string>();
  const sizes = new Map<string, { width: number; height: number }>();
  recordPageImages('/blog', listPage.summary.images, images, sizes, DEFAULT_ASSET_CDN_ORIGIN);
  assert.equal(images.has(coverSrc), true);
  assert.equal(sizes.has(coverSrc), false);

  const post = { title: 'Test', tags: [], date: '2024-02-29' };
  const bodySrc = `${DEFAULT_ASSET_CDN_ORIGIN}/media/blog/demo/pic.22222222.webp`;
  const articleHtml = (imgTag: string) =>
    sample(`<header data-slot="article-header"><time datetime="2024-02-29"></time></header><div data-slot="markdown-body" class="markdown-body">${imgTag}</div>`)
      .replace('content="website">', 'content="article"><meta property="article:published_time" content="2024-02-29">')
      .replaceAll('opengraph-image', 'og/');

  const missingDims = inspectPage(articleHtml(`<img src="${bodySrc}" alt="正文图">`), home, post);
  assert.equal(missingDims.summary.images[0]?.inBody, true);
  assert.throws(
    () => recordPageImages('/blog/demo', missingDims.summary.images, new Set(), new Map(), DEFAULT_ASSET_CDN_ORIGIN),
    /正文图片未声明实际尺寸/,
  );

  const withDims = inspectPage(articleHtml(`<img src="${bodySrc}" width="800" height="600" alt="正文图">`), home, post);
  const bodySizes = new Map<string, { width: number; height: number }>();
  recordPageImages('/blog/demo', withDims.summary.images, new Set(), bodySizes, DEFAULT_ASSET_CDN_ORIGIN);
  assert.deepEqual(bodySizes.get(bodySrc), { width: 800, height: 600 });
});
