import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isSafeClientHref,
  loadPagefind,
  parsePagefindExcerpt,
  resetPagefindClient,
  type PagefindModule,
} from '@/lib/search/pagefind-client';

test('parsePagefindExcerpt 正确切分 <mark> 高亮与普通文本片段', () => {
  const segments = parsePagefindExcerpt('前文 <mark>Adam</mark> 与 <mark>偏差校正</mark> 后文');
  assert.deepEqual(segments, [
    { text: '前文 ', highlighted: false },
    { text: 'Adam', highlighted: true },
    { text: ' 与 ', highlighted: false },
    { text: '偏差校正', highlighted: true },
    { text: ' 后文', highlighted: false },
  ]);
  assert.deepEqual(parsePagefindExcerpt(''), []);
});

test('parsePagefindExcerpt 防止 &amp;lt;script&gt; 双重反转义且不产出可执行 HTML', () => {
  const doubleEncoded = '安全示例 &amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt; <mark>&amp;quot;ok&amp;quot;</mark>';
  const segments = parsePagefindExcerpt(doubleEncoded);
  assert.deepEqual(segments, [
    { text: '安全示例 &lt;script&gt;alert(1)&lt;/script&gt; ', highlighted: false },
    { text: '&quot;ok&quot;', highlighted: true },
  ]);

  const rawXss = '原文 <script>alert(1)</script> 与 <img src=x onerror=alert(1)> <mark>&lt;img onerror=1&gt;</mark>';
  const xssSegments = parsePagefindExcerpt(rawXss);
  assert.deepEqual(xssSegments, [
    { text: '原文 <script>alert(1)</script> 与 <img src=x onerror=alert(1)> ', highlighted: false },
    { text: '<img onerror=1>', highlighted: true },
  ]);
  // 验证结果仅为纯文本数据结构（供 React 文本节点安全渲染），不会保留未转义 mark 标签结构。
  assert.equal(xssSegments.every(seg => typeof seg.text === 'string' && typeof seg.highlighted === 'boolean'), true);
});

test('isSafeClientHref 仅放行规范编码的 /blog/* 与 /share/* 站内路径，拦截穿越与编码绕过', () => {
  const valid = [
    '/blog/optimization-learning-methods-in-deep-learning',
    '/share/250504/america_independence',
    '/blog/%E7%AC%94%E8%AE%B0/%E5%85%A5%E9%97%A8%20%E4%B8%80',
  ];
  for (const href of valid) {
    assert.equal(isSafeClientHref(href), true, `应当放行合法路径：${href}`);
  }

  const invalid = [
    '/blog/%2e%2e',
    '/blog/%2f',
    '/blog/.',
    '/blog/..',
    '/blog/a\\b',
    '/blog/%ZZ',
    '/blog/demo/',
    '/blog//demo',
    '/blog/demo?x=1',
    '/blog/demo#hash',
    '/blog/demo%201%2520',
    '/tags/AI',
    '//evil.invalid/blog/a',
    'https://evil.invalid/blog/a',
    'javascript:alert(1)',
  ];
  for (const href of invalid) {
    assert.equal(isSafeClientHref(href), false, `应当拒绝非法路径：${href}`);
  }
});

test('loadPagefind 失败后重试附带 &retry=1，成功后复位且后续 revision 变更不再携带 &retry=', async t => {
  resetPagefindClient();
  t.after(() => resetPagefindClient());

  const requestedUrls: string[] = [];
  let destroyCount = 0;
  const makeMockModule = (): PagefindModule => ({
    async options() {},
    async init() {},
    async debouncedSearch() {
      return { results: [] };
    },
    async destroy() {
      destroyCount += 1;
    },
  });

  let shouldFail = true;
  const importer = async (url: string): Promise<unknown> => {
    requestedUrls.push(url);
    if (shouldFail) {
      shouldFail = false;
      throw new Error('HTTP 503');
    }
    return makeMockModule();
  };

  await assert.rejects(() => loadPagefind('rev-1', importer), /HTTP 503/);
  await loadPagefind('rev-1', importer);
  await loadPagefind('rev-2', importer);

  assert.deepEqual(requestedUrls, [
    '/pagefind/pagefind.js?v=rev-1',
    '/pagefind/pagefind.js?v=rev-1&retry=1',
    '/pagefind/pagefind.js?v=rev-2',
  ]);
  assert.equal(destroyCount, 1);
});
