import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { parseFragment } from 'parse5';
import { jsx } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ArticlePageShell from '@/components/article/ArticlePageShell';
import PostGrid from '@/components/catalog/PostGrid';
import { Callout } from '@/components/ui/callout';
import { ContentLink, ContentReferenceGroup, ContentReferenceItem, ContentReferenceList } from '@/components/ui/content-link';
import { ZoomableImage } from '@/components/media/ZoomableImage';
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
      assert.ok(children.includes('article') && children.includes('aside'));
      const articleNode = main.childNodes.find(node => 'tagName' in node && node.tagName === 'article');
      assert.ok(articleNode && 'childNodes' in articleNode);
      const articleChildren = articleNode.childNodes.map(node => 'tagName' in node ? node.tagName : '');
      const headerIdx = articleChildren.indexOf('header');
      const mobileTocIdx = articleChildren.indexOf('details');
      const bodyIdx = articleChildren.indexOf('div');
      assert.ok(headerIdx >= 0 && mobileTocIdx > headerIdx && bodyIdx > mobileTocIdx, '移动端目录应位于文章页头下方、正文上方');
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

test('文章无目录时不渲染目录占位元素，且复用 Callout 与 ZoomableImage 可独立完成静态渲染', () => {
  const sample = posts[0]!;
  const noTocHtml = renderToStaticMarkup(jsx(ArticlePageShell, {
    post: { ...sample, locale: 'zh-CN' },
    body: { hasMath: false, contentHtml: '<p>正文</p>', toc: [] },
    adjacent: { previous: null, next: null },
  }));
  assert.doesNotMatch(noTocHtml, /data-slot="toc-desktop"|data-slot="toc-mobile"/);

  const calloutHtml = renderToStaticMarkup(jsx(Callout, {
    variant: 'tip',
    title: '提示标题',
    collapsible: true,
    defaultOpen: true,
    children: jsx('p', { children: '通用提示正文' }),
  }));
  assert.match(calloutHtml, /<details\b[^>]*open=""[^>]*class="[^"]*callout callout-tip[^"]*"/);
  assert.match(calloutHtml, /<summary class="callout-title">/);
  assert.match(calloutHtml, /提示标题/);

  const leadCalloutHtml = renderToStaticMarkup(jsx(Callout, {
    variant: 'note',
    lead: true,
    children: jsx('p', { children: '开篇导语' }),
  }));
  assert.match(leadCalloutHtml, /data-callout-lead="true"/);
  assert.doesNotMatch(leadCalloutHtml, /callout-title/);

  const imageHtml = renderToStaticMarkup(jsx(ZoomableImage, {
    src: '/pics/bedroom.webp',
    alt: '示例图',
    caption: '示例说明',
    locale: 'zh-CN',
  }));
  assert.match(imageHtml, /<figure class="zoomable-figure">/);
  assert.match(imageHtml, /<a\b[^>]*href="\/pics\/bedroom\.webp"[^>]*class="zoomable-image"/);
  assert.match(imageHtml, /<figcaption>示例说明<\/figcaption>/);

  const inlineLinkHtml = renderToStaticMarkup(jsx(ContentLink, {
    href: 'https://paper.example.org/abs/1706.03762',
    variant: 'inline',
    children: 'Sample Paper Title',
  }));
  assert.match(inlineLinkHtml, /class="content-link content-link--inline"/);
  assert.match(inlineLinkHtml, /data-link-variant="inline"/);
  assert.match(inlineLinkHtml, /target="_blank"/);
  assert.match(inlineLinkHtml, /rel="noopener noreferrer"/);

  // 站内 Next Link 分支完整保留显式 target / rel（新窗口自动补齐安全隔离属性）。
  const internalBlankHtml = renderToStaticMarkup(jsx(ContentLink, {
    href: '/blog/demo',
    target: '_blank',
    children: '站内新窗',
  }));
  assert.match(internalBlankHtml, /href="\/blog\/demo"/);
  assert.match(internalBlankHtml, /target="_blank"/);
  assert.match(internalBlankHtml, /rel="noopener noreferrer"/);

  const internalCustomRelHtml = renderToStaticMarkup(jsx(ContentLink, {
    href: '/blog/demo',
    rel: 'author',
    children: '站内作者',
  }));
  assert.match(internalCustomRelHtml, /href="\/blog\/demo"/);
  assert.match(internalCustomRelHtml, /rel="author"/);
  assert.doesNotMatch(internalCustomRelHtml, /target=/);

  const internalDownloadHtml = renderToStaticMarkup(jsx(ContentLink, {
    href: '/content/blog/sample.csv',
    download: 'sample.csv',
    children: '下载样例',
  }));
  assert.match(internalDownloadHtml, /download="sample\.csv"/);

  const refListHtml = renderToStaticMarkup(jsx(ContentReferenceGroup, {
    label: '[1]:',
    children: [
      jsx(ContentReferenceItem, {
        children: jsx(ContentLink, {
          href: 'https://www.guide.example.org/tutorial/how-it-works',
          variant: 'reference',
          children: 'How It Works',
        }),
      }, 'named'),
      jsx(ContentReferenceItem, {
        children: jsx(ContentLink, {
          href: 'https://archive.example.org/appendix/fallback.html',
          variant: 'reference',
        }),
      }, 'raw'),
    ],
  }));
  assert.match(refListHtml, /class="content-reference-group"/);
  assert.match(refListHtml, /<p class="content-reference-group-label">\[1\]:<\/p><ul data-slot="content-reference-list" class="content-reference-list">/);
  assert.match(refListHtml, /class="content-link content-link--reference"/);
  assert.match(refListHtml, /<span class="content-link-title">How It Works<\/span> <span class="content-link-source" data-link-chrome="true">guide\.example\.org<\/span>/);
  assert.match(refListHtml, /class="content-link content-link--reference content-link--raw"/);
  assert.doesNotMatch(refListHtml, /archive\.example\.org<\/span><\/a>/);

  const urlLinkHtml = renderToStaticMarkup(jsx(ContentLink, {
    href: 'https://paper.example.org/pdf/1706.03762',
    variant: 'url',
  }));
  assert.match(urlLinkHtml, /class="content-link content-link--url"/);
  assert.doesNotMatch(urlLinkHtml, /content-link--pdf/);

  const attachmentNamedHtml = renderToStaticMarkup(jsx(ContentLink, {
    href: '/content/blog/demo.pdf',
    variant: 'attachment',
    children: 'demo.pdf',
  }));
  assert.match(attachmentNamedHtml, /class="content-link content-link--attachment"/);
  assert.doesNotMatch(attachmentNamedHtml, /data-file-type=/);

  const fileAliasHtml = renderToStaticMarkup(jsx(ContentLink, {
    href: '/content/blog/demo.pdf',
    variant: 'file',
    children: '下载原文件',
  }));
  assert.match(fileAliasHtml, /class="content-link content-link--attachment"/);
  assert.match(fileAliasHtml, /data-link-variant="attachment"/);
  assert.match(fileAliasHtml, /data-file-type="PDF"/);
  assert.match(fileAliasHtml, />下载原文件<\/a>/);

  const bareRefListHtml = renderToStaticMarkup(jsx(ContentReferenceList, {
    children: jsx(ContentReferenceItem, {
      children: jsx(ContentLink, {
        href: 'https://en.wiki.example/wiki/Syntax',
        variant: 'reference',
        children: 'Syntax',
      }),
    }),
  }));
  assert.match(bareRefListHtml, />en\.wiki\.example<\/span>/);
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
