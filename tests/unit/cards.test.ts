import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { parseFragment } from 'parse5';
import { jsx } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ArticlePageShell from '@/components/article/ArticlePageShell';
import PostGrid from '@/components/catalog/PostGrid';
import { toPostCardData } from '@/lib/utils/post-card-data';
import SiteNavigation from '@/components/layout/SiteNavigation';
import SkipLink from '@/components/layout/SkipLink';
import { ThemeProvider } from '@/providers/ThemeProvider';
import type { Article, Post } from '@/lib/content/model';
import { expectedEntries } from '../fixtures/publication';

const posts: Post[] = expectedEntries.map(entry => ({ ...entry, og: '/og' + entry.href }));

test('列表和标签卡片复用发布地址、语言、日期和封面，阅读时长按语言格式化', () => {
  for (const post of posts) {
    const card = toPostCardData(post);
    assert.equal(card.link, post.href);
    assert.equal(card.locale, post.locale);
    assert.equal(card.readingTime, post.locale === 'zh-CN' ? '约 1 分钟阅读' : '1 min read');
    assert.equal(card.image, post.image);
  }
  const english = posts.find(post => post.locale === 'en-US');
  assert.ok(english);
  assert.equal(toPostCardData({ ...english, readingTime: 0 }).readingTime, undefined);
  assert.equal(toPostCardData(english).date, 'March 1, 2024');
});

test('缺封面时使用独立公共图，不能依赖某篇文章的资源目录', () => {
  const post = posts.find(item => item.slug === 'notes/no_cover');
  assert.ok(post);
  const card = toPostCardData(post);
  assert.ok(card.image.startsWith('/pics/'));
  assert.ok(existsSync('public' + card.image));
  const html = renderToStaticMarkup(jsx(PostGrid, { posts: [card] }));
  assert.match(html, /<img\b[^>]+alt=""/);
  assert.match(html, /无封面/);
  assert.doesNotMatch(html, /250504/);
});

test('混合语言标签卡片保留原生站内链接、对应语言属性与阅读时长', () => {
  const cards = posts.filter(post => post.tags.includes('合集')).map(toPostCardData);
  const markup = renderToStaticMarkup(jsx(PostGrid, { posts: cards }));
  assert.equal((markup.match(/<a\b/g) ?? []).length, 2);
  assert.equal((markup.match(/>合集</g) ?? []).length, 2);
  assert.doesNotMatch(markup, /target="_blank"|External|aria-label=/);
  assert.match(markup, /约 1 分钟阅读/);
  assert.match(markup, /1 min read/);
  assert.doesNotMatch(markup, /草稿独有|DRAFT_ONLY|隐藏文章/);
  for (const card of cards) {
    assert.ok(markup.includes(`href="${card.link}"`));
    assert.ok(markup.includes(`lang="${card.locale}"`));
  }
});

test('中文站内卡片的标题、日期及专辑字段按条目展示', () => {
  const sample = posts[1];
  assert.ok(sample);
  const card = toPostCardData({
    ...sample, locale: 'zh-CN', title: '音乐', album: '专辑', artist: '歌手', albumDate: '2020',
  });
  const html = renderToStaticMarkup(jsx(PostGrid, { posts: [card] }));
  assert.doesNotMatch(html, /<a\b[^>]*aria-label=|target="_blank"|外部/);
  assert.match(html, /专辑.*歌手.*2020.*音乐.*2024年3月1日.*约 1 分钟阅读/);
});

test('中英文 Blog、Share 详情从条目取语言，目标标题单独标注语言', () => {
  for (const source of posts) {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const chinese = locale === 'zh-CN';
      const post: Article = { ...source, locale };
      const target: Article = {
        ...source, locale: chinese ? 'en-US' : 'zh-CN', title: chinese ? 'Other post' : '另一篇',
        slug: 'other', href: '/' + source.section + '/other',
      };
      const body = {
        hasMath: false,
        contentHtml: '<h2 id="part">Part</h2>',
        toc: [{ id: 'part', text: 'Part', depth: 2 }],
      };
      const html = renderToStaticMarkup(jsx(ArticlePageShell, {
        post, body, adjacent: { previous: null, next: target },
      }));
      const card = toPostCardData(post);
      const main = parseFragment(html).childNodes.find(node => 'tagName' in node && node.tagName === 'main');
      assert.ok(main && 'attrs' in main);
      const attrs = Object.fromEntries(main.attrs.map(attr => [attr.name, attr.value]));
      assert.equal(attrs.id, 'main-content');
      assert.equal(attrs.tabindex, '-1');
      assert.equal(attrs.lang, locale);
      assert.match(attrs.class ?? '', /\bgrid\b/);
      const children = main.childNodes.map(node => 'tagName' in node ? node.tagName : '');
      assert.ok(children.includes('details') && children.indexOf('details') < children.indexOf('article'));
      assert.match(html, new RegExp(`<article[^>]*class="[^"]*article-content[^"]*"[^>]*data-slot="article-content"[^>]*lang="${locale}"`));
      assert.ok(html.includes(`<time dateTime="${post.date}">${card.date}</time>`));
      assert.equal((html.match(/<time\b/g) ?? []).length, post.updated ? 2 : 1);
      assert.equal(html.includes(chinese ? '更新于' : 'Updated'), Boolean(post.updated));
      if (post.updated) assert.ok(html.includes(chinese ? '2024年3月3日' : 'March 3, 2024'));
      const duration = chinese ? '约 1 分钟阅读' : '1 min read';
      assert.equal(card.readingTime, duration);
      assert.ok(html.includes(duration));
      assert.ok(html.includes(body.contentHtml));
      assert.equal((html.match(/href="#part"/g) ?? []).length, 2);
      for (const label of chinese
        ? ['文章标签', '目录', '文章目录', '相邻文章', '下一篇', '返回顶部']
        : ['Post tags', 'Contents', 'Table of contents', 'Adjacent articles', 'Next', 'Back to the top']) {
        assert.ok(html.includes(label), label);
      }
      assert.ok(html.includes(`href="${target.href}"`));
      assert.ok(html.includes(`lang="${target.locale}">${target.title}</span>`));
    }
  }
});

test('站点导航、跳转与搜索在初始 HTML 中保持英文', () => {
  const html = renderToStaticMarkup(jsx(ThemeProvider, {
    children: [jsx(SkipLink, {}, 'skip'), jsx(SiteNavigation, {}, 'nav')],
  }));
  assert.match(html, /href="#main-content"[^>]*>Skip to content</);
  assert.match(html, /aria-label="Main navigation"/);
  assert.match(html, />Home<.*>Blog<.*>Share</);
  assert.match(html, /aria-label="Search"/);
});
