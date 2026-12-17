import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPostDate, toPostDate, toPostTimestamp } from '@/lib/utils/dates';
import { parseFrontmatter } from '@/lib/utils/frontmatter';
import { createPostHref, createTagHref } from '@/lib/config/site';
import { safeSegments, externalUrl } from '@/lib/content/paths';
import { markdownToHtml } from '../fixtures/compiler';

test('日历闰日和日期排序不受时区影响', () => {
  assert.equal(toPostDate('2024-02-29')?.toISOString(), '2024-02-29T00:00:00.000Z');
  for (const date of ['2025-02-29', '2024-02-30', '2024-13-01', '', '2024-00-01']) {
    assert.equal(toPostDate(date), null);
  }
  assert.ok(toPostTimestamp('2025-01-01') > toPostTimestamp('2024-12-31'));
  assert.equal(formatPostDate('2024-02-29', 'en-US', { day: 'numeric' }), '29');
});

test('允许 BOM 和 CRLF，保留正文首行', () => {
  const { data, content } = parseFrontmatter('\ufeff---\r\ntitle: Header\r\n---\r\n正文\r\n');
  assert.equal(data.title, 'Header');
  assert.equal(content, '正文\r\n');
});

test('拒绝越界段与非网页协议，路径和标签只编码一次', () => {
  for (const slug of ['../secret', 'a/./b', 'a/../b', '/root', 'a\0b', '']) {
    assert.equal(safeSegments(slug), null);
  }
  for (const url of ['data:text/plain,x', 'javascript:void(0)', '//example.invalid', 'relative']) {
    assert.equal(externalUrl(url), undefined);
  }
  assert.equal(createPostHref('blog', 'a/图 1%'), '/blog/a/%E5%9B%BE%201%25');
  assert.equal(safeSegments('a/my%20file.webp'), null);
  assert.equal(createTagHref('C++'), '/tags/C%2B%2B');
});

test('原始 HTML 先清洗，代码、公式、提示框、同名标题仍可用', async () => {
  const { contentHtml, toc } = await markdownToHtml([
    '## 同名', '', '## 同名', '', '<script>bad()</script>', '',
    '<a href="javascript:bad()" onclick="bad()">链接</a>', '',
    '> [!NOTE]', '> 说明', '', '$x^2$', '', '```bash', 'echo abc', '```',
  ].join('\n'));
  assert.doesNotMatch(contentHtml, /<script|onclick|javascript:|katex-error/i);
  assert.match(contentHtml, /class="katex"/);
  assert.match(contentHtml, /class="callout/);
  assert.match(contentHtml, /abc/);
  assert.deepEqual(toc.map(item => item.id), ['同名', '同名-1']);
});

test('数学插件和页面使用相同的 KaTeX，不允许公式写入任意链接', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const math = createRequire(require.resolve('remark-math'));
  for (const plugin of [require.resolve('rehype-katex'), math.resolve('micromark-extension-math')]) {
    assert.equal(createRequire(plugin).resolve('katex'), require.resolve('katex'));
  }
  await assert.rejects(markdownToHtml(String.raw`$\href{https://example.invalid/}{hidden}$`), /math/);
  await assert.rejects(markdownToHtml(String.raw`$\htmlStyle{color:red}{x}$`), /math/);
});
