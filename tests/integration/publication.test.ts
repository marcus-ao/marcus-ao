import assert from 'node:assert/strict';
import test from 'node:test';
import { jsx } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import PostGrid from '@/components/catalog/PostGrid';
import { toPostDate } from '@/lib/utils/dates';
import { parseFrontmatter } from '@/lib/utils/frontmatter';
import {
  isSearchDefaultItem,
  toPagefindRecord,
  toSearchDefaultItem,
} from '@/lib/search/pagefind-index';
import { createAbsoluteUrl, createPostHref, createTagHref } from '@/lib/config/site';
import { expectedEntries, publicationSources, rejectedSources } from '../fixtures/publication';

test('所有站内文章的 URL 与 canonical 使用同一编码', () => {
  const sources: Record<string, string | Buffer> = publicationSources;
  for (const entry of expectedEntries) {
    const raw = sources[`${entry.section}/${entry.slug}.md`];
    assert.equal(typeof raw, 'string');
    const { data } = parseFrontmatter(String(raw));
    assert.equal(data.status, 'published');
    assert.equal(data.title, entry.title);
    assert.equal(data.date, entry.date);
    assert.equal(data.updated, entry.updated);
    assert.equal(data.locale ?? (entry.section === 'share' ? 'zh-CN' : 'en-US'), entry.locale);
    assert.deepEqual([...new Set((data.tags as string[]).map(tag => tag.trim()))], entry.tags);
    assert.equal(createPostHref(entry.section, entry.slug), entry.href);
    assert.equal(createAbsoluteUrl(entry.href), entry.canonical);
  }
  assert.equal(createTagHref('合集'), '/tags/%E5%90%88%E9%9B%86');
  assert.equal(toPostDate(String(parseFrontmatter(rejectedSources['blog/invalid-date.md']).data.date)), null);
});

test('Pagefind 索引记录与默认条目仅输出公开白名单字段，不混入私有信息', () => {
  for (const entry of expectedEntries) {
    const withPrivateFields = { ...entry, sourcePath: 'draft-only.csv', sourceText: 'DRAFT_ONLY' };
    const defaultItem = toSearchDefaultItem(withPrivateFields);
    assert.deepEqual(Object.keys(defaultItem).sort(), ['date', 'description', 'href', 'section', 'tags', 'title']);
    assert.equal(isSearchDefaultItem(defaultItem), true);
    assert.equal(defaultItem.href, entry.href);
    assert.doesNotMatch(JSON.stringify(defaultItem), /draft-only|DRAFT_ONLY|草稿独有/);

    const record = toPagefindRecord(withPrivateFields, '索引正文');
    assert.equal(record.url, entry.href);
    assert.equal(record.language, 'zh-cn');
    assert.deepEqual(record.filters, { section: [entry.section], tag: entry.tags });
    assert.deepEqual(record.meta, {
      title: entry.title,
      description: entry.description,
      date: entry.date,
      section: entry.section,
      tags: entry.tags.join('\t'),
    });
    assert.ok(record.content.includes('索引正文'));
    assert.doesNotMatch(JSON.stringify(record), /draft-only|DRAFT_ONLY|草稿独有/);
  }
});

test('无效的索引目标、外链地址和错误类型均应被拒绝', () => {
  const first = expectedEntries[0];
  assert.ok(first);
  const local = toSearchDefaultItem(first);
  for (const record of [
    { ...local, href: '//example.invalid' },
    { ...local, href: 'https://example.invalid/outside' },
    { ...local, href: 'javascript:alert(1)' },
    { ...local, section: 'other' },
    { ...local, tags: [false] },
    { ...local, href: '/blog/..' },
    { ...local, href: '/blog/%ED%A0%80' },
  ]) {
    assert.equal(isSearchDefaultItem(record), false);
  }
  assert.throws(
    () => toPagefindRecord({ ...local, href: 'javascript:alert(1)' }, '正文'),
    /非法站内链接/,
  );
});

test('合成栏目与标签列表只渲染已公开的站内条目', () => {
  const posts = expectedEntries.filter(entry => entry.tags.includes('合集')).map(entry => ({
    ...entry, link: entry.href,
    readingTime: entry.locale === 'zh-CN' ? '约 1 分钟阅读' : '1 min read',
  }));
  const html = renderToStaticMarkup(jsx(PostGrid, { posts }));
  assert.equal((html.match(/<a\b/g) ?? []).length, 2);
  assert.equal((html.match(/>合集</g) ?? []).length, 2);
  assert.doesNotMatch(html, /target="_blank"|External/);
  assert.match(html, /约 1 分钟阅读/);
  assert.match(html, /1 min read/);
  assert.doesNotMatch(html, /草稿独有|DRAFT_ONLY|隐藏文章/);
});
