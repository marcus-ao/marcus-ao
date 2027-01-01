import { createHash } from 'node:crypto';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { getPublicEnv } from '@/lib/config/env';

type DocumentNode = DefaultTreeAdapterMap['document'];
type ElementNode = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];

export type InspectPost = {
  title: string;
  tags: string[];
  date: string;
};

export type PageImageSummary = {
  src: string;
  width: number | null;
  height: number | null;
  altHash: string;
  inBody: boolean;
};

export type PageSummary = {
  title: string;
  lang: string | undefined;
  og: string;
  images: PageImageSummary[];
  cards: string[];
  tags: { href: string | undefined; count: number }[];
  body?: string;
  code?: string[];
  headings?: (string | undefined)[];
  math?: number;
  callouts?: number;
};

export type PageInspection = {
  ids: Set<string>;
  links: URL[];
  cards: (string | undefined)[];
  summary: PageSummary;
};

export const digest = (data: string | NodeJS.ArrayBufferView) => createHash('sha256').update(data).digest('hex');

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function sameMembers(found: readonly string[], expected: readonly string[], message: string) {
  const actual = new Set(found);
  check(actual.size === found.length && actual.size === expected.length && new Set(expected).size === expected.length
    && expected.every(item => actual.has(item)), message);
}

function isElement(node: ChildNode | ParentNode | DocumentNode | null | undefined): node is ElementNode {
  return Boolean(node && 'tagName' in node);
}

function elements(root: ParentNode): ElementNode[] {
  const result: ElementNode[] = [];
  function visit(node: ParentNode | ChildNode) {
    if (isElement(node)) result.push(node);
    if ('childNodes' in node && node.childNodes) {
      for (const child of node.childNodes) visit(child);
    }
  }
  visit(root);
  return result;
}

const attr = (node: ElementNode | null | undefined, key: string) =>
  node?.attrs?.find(a => a.name === key)?.value;
const byTag = (tag: string) => (node: ElementNode) => node.tagName === tag;
const byClass = (name: string) => (node: ElementNode) => Boolean(attr(node, 'class')?.split(/\s+/).includes(name));
const bySlot = (slot: string) => (node: ElementNode) => attr(node, 'data-slot') === slot;

function isInsideMarkdownBody(node: ElementNode): boolean {
  let current: ParentNode | null | undefined = node.parentNode;
  while (current) {
    if (isElement(current) && (bySlot('markdown-body')(current) || byClass('markdown-body')(current))) return true;
    current = 'parentNode' in current ? current.parentNode : null;
  }
  return false;
}

function text(node: ChildNode | ElementNode | undefined): string {
  if (!node) return '';
  if ('value' in node && typeof node.value === 'string') return node.value;
  if ('childNodes' in node && node.childNodes) return node.childNodes.map(text).join('');
  return '';
}

// 发布快照只比较作者的正文，工具栏与嵌入控件另查目标。
function articleText(node: ChildNode | ElementNode): string {
  if (isElement(node)) {
    if (
      attr(node, 'data-code-chrome') !== undefined
      || attr(node, 'data-link-chrome') !== undefined
      || byClass('code-block-header')(node)
      || byClass('code-block-footer')(node)
      || byClass('code-block-expand-button')(node)
    ) return '';
    if (attr(node, 'data-embed-chrome') !== undefined) {
      if (node.tagName === 'figure') {
        return (node.childNodes ?? [])
          .filter(child => isElement(child) && child.tagName === 'figcaption')
          .map(articleText)
          .join('');
      }
      return '';
    }
  }
  if ('value' in node && typeof node.value === 'string') return node.value;
  if ('childNodes' in node && node.childNodes) return node.childNodes.map(articleText).join('');
  return '';
}

const href = (node: ElementNode) => attr(node, 'href');
const meta = (nodes: ElementNode[], name: string) => nodes.filter(node => node.tagName === 'meta'
  && (attr(node, 'property') === name || attr(node, 'name') === name));
const noIndex = (nodes: ElementNode[]) =>
  meta(nodes, 'robots').some(node => /\bnoindex\b/i.test(attr(node, 'content') ?? ''));

function only<T>(nodes: T[], message: string): T {
  check(nodes.length === 1, message);
  return nodes[0]!;
}

export function checkMissingPage(html: string, route: string) {
  const nodes = elements(parse(html));
  check(noIndex(nodes), route + ' 缺页没有 noindex');
  const main = only(nodes.filter(byTag('main')), route + ' 缺页缺少正文');
  check(attr(main, 'id') === 'main-content' && elements(main).some(n => href(n) === '/'),
    route + ' 缺页的跳转目标或返回链接缺失');
}

export function inspectPage(html: string, url: URL, post?: InspectPost): PageInspection {
  const nodes = elements(parse(html));
  const route = url.pathname;
  const expect: (value: unknown, reason: string) => asserts value = (value, reason) => check(value, route + ' ' + reason);
  const canonical = only(nodes.filter(n => n.tagName === 'link' && attr(n, 'rel') === 'canonical'),
    route + ' canonical 数量错误');
  const canonicalHref = href(canonical);
  expect(canonicalHref && new URL(canonicalHref).href === url.href, 'canonical 不一致');
  expect(!noIndex(nodes), '站点地图中的页面禁止索引');
  const h1 = only(nodes.filter(byTag('h1')), route + ' h1 数量错误');
  let level = 0;
  for (const node of nodes.filter(n => /^h[1-6]$/.test(n.tagName))) {
    const depth = Number(node.tagName[1]);
    expect(depth <= level + 1, '标题跳级到 ' + node.tagName);
    level = depth;
  }
  const main = only(nodes.filter(byTag('main')), route + ' main 数量错误');
  expect(attr(main, 'id') === 'main-content' && text(h1).trim(), '缺少正文入口或标题');
  const ids = nodes.map(n => attr(n, 'id')).filter((id): id is string => id !== undefined);
  const idSet = new Set(ids);
  expect(idSet.size === ids.length && !idSet.has(''), '重复或空的 ID');
  for (const node of nodes) {
    for (const key of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
      const refs = attr(node, key);
      if (refs) expect(refs.split(/\s+/).every(ref => idSet.has(ref)), key + ' 目标缺失');
    }
  }
  const metadata = (key: string) => attr(only(meta(nodes, key), route + ' ' + key + ' 数量错误'), 'content') ?? '';
  const og = new URL(metadata('og:image'));
  expect(metadata('og:type') === (post ? 'article' : 'website'), '分享页面类型不一致');
  expect(og.origin === url.origin && og.href === metadata('twitter:image'), '分享图地址不一致');
  expect(og.pathname === (post ? '/og' + route : '/opengraph-image'), '分享图未指向对应文章或站点');
  expect(/^\?v=[0-9a-f]{16}$/.test(og.search), '分享图没有有效的版本');
  const links: URL[] = [];
  const images: PageImageSummary[] = [];
  for (const node of nodes) {
    const linkHref = href(node);
    if (node.tagName === 'a' && linkHref !== undefined) {
      const target = new URL(linkHref, url);
      expect(linkHref.trim() && ['http:', 'https:', 'mailto:', 'tel:'].includes(target.protocol),
        '空链接或不支持的协议');
      if (target.origin === url.origin) links.push(target);
      if (attr(node, 'target') === '_blank') {
        const rel = attr(node, 'rel')?.split(/\s+/);
        expect(rel?.includes('noopener') && rel.includes('noreferrer'), '新窗口链接缺少隔离属性');
      }
    }
    if (node.tagName === 'img') {
      const rawSrc = attr(node, 'src');
      const alt = attr(node, 'alt');
      expect(rawSrc && alt !== undefined, '图片缺少 src 或 alt');
      const src = new URL(rawSrc, url);
      const { assetCdnOrigin } = getPublicEnv();
      const isLocal = src.origin === url.origin;
      expect(isLocal || src.origin === assetCdnOrigin, '需要单独核验的站外图片');
      images.push({
        src: isLocal ? src.pathname + src.search : src.href,
        width: Number(attr(node, 'width')) || null,
        height: Number(attr(node, 'height')) || null,
        altHash: digest(alt),
        inBody: isInsideMarkdownBody(node),
      });
    }
  }
  const cards = nodes.filter(bySlot('post-card'));
  const tags = nodes.filter(bySlot('tag-cloud-link'));
  if (route === '/blog' || route === '/share' || route.startsWith('/tags/')) {
    expect(nodes.some(node => byTag('a')(node) && href(node) === '/tags' && text(node).trim()), '缺少标签总览入口');
  }
  for (const card of cards) {
    const cardHref = href(card);
    expect(cardHref, '卡片缺少目标');
    if (new URL(cardHref, url).origin !== url.origin) {
      expect(!/min read|分钟阅读/.test(text(card)), '外链卡片不应显示未知阅读时间');
      const hint = elements(card).find(byClass('sr-only'));
      expect(attr(card, 'target') === '_blank' && /(在新标签页打开|opens in a new tab)/.test(text(hint))
        && !attr(card, 'aria-label'), '外链卡片缺少新窗口说明或可见文字被覆盖');
    } else {
      expect(/min read|分钟阅读/.test(text(card)), '站内卡片缺少阅读时间');
    }
  }
  const summary: PageSummary = {
    title: digest(text(h1)),
    lang: attr(main, 'lang'),
    og: og.pathname + og.search,
    images,
    cards: cards.map(node => digest(href(node) ?? '')),
    tags: tags.map(node => ({ href: href(node), count: Number(text(elements(node).find(bySlot('tag-cloud-count')))) })),
  };
  if (post) {
    const body = only(nodes.filter(bySlot('markdown-body')), route + ' 正文数量错误');
    const content = elements(body);
    const prose = articleText(body).replace(/\s+/g, ' ').trim();
    expect(
      text(h1) === post.title
      && (prose || content.some(n => n.tagName === 'img' || n.tagName === 'video' || attr(n, 'data-embed-kind') !== undefined)),
      '标题与索引不一致或正文为空',
    );
    expect(!content.some(byClass('katex-error')), '公式渲染失败');
    const header = only(nodes.filter(bySlot('article-header')), route + ' 文章页头数量错误');
    const dates = elements(header).filter(byTag('time')).map(node => attr(node, 'datetime'));
    expect(dates[0] === post.date && metadata('article:published_time') === post.date, '发布日期与索引或分享日期不一致');
    const updates = meta(nodes, 'article:modified_time').map(node => attr(node, 'content'));
    const firstUpdate = updates[0];
    expect(dates.length <= 2 && dates.length === updates.length + 1 && firstUpdate === dates[1]
      && (!updates.length || (firstUpdate !== undefined && firstUpdate >= post.date)), '页面与分享更新时间不一致');
    sameMembers(
      nodes.filter(bySlot('article-tag')).map(node => href(node) ?? ''),
      post.tags.map(tag => '/tags/' + encodeURIComponent(tag)),
      route + ' 文章标签与索引不一致',
    );
    summary.body = digest(prose);
    summary.code = content.filter(byTag('pre')).map(node =>
      digest(text(elements(node).find(byTag('code')) ?? node).replace(/\n$/, '')));
    const footnoteLabel = (node: ElementNode) =>
      byClass('sr-only')(node) && isElement(node.parentNode) && attr(node.parentNode, 'data-footnotes') !== undefined;
    summary.headings = content.filter(n => /^h[2-6]$/.test(n.tagName) && !footnoteLabel(n)).map(n => attr(n, 'id'));
    expect(summary.headings.every(id => id && links.some(link =>
      link.pathname === route && decodeURIComponent(link.hash.slice(1)) === id)), '小节缺少锚点链接');
    summary.math = content.filter(byClass('katex')).length;
    summary.callouts = content.filter(byClass('callout')).length;
  }
  return { ids: idSet, links, cards: cards.map(href), summary };
}

// 先收集所有页面再查跨页面片段，避免只看到目标页面返回 200 就放过错误锚点。
export function checkLinks(
  pages: Map<string, Pick<PageInspection, 'ids' | 'links'>>,
  resources: Set<string>,
) {
  for (const [route, page] of pages) {
    for (const target of page.links) {
      const destination = pages.get(target.pathname);
      if (!destination) {
        const resource = target.pathname + target.search;
        check(resources.has(resource), route + ' 有未发布的站内链接 ' + target.pathname);
      } else if (target.hash) {
        check(destination.ids.has(decodeURIComponent(target.hash.slice(1))), route + ' 存在悬空锚点');
      }
    }
  }
}
