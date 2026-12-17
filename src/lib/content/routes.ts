import type { MetadataRoute } from 'next';
import { createAbsoluteUrl, createTagHref } from '@/lib/config/site';
import type { Catalog } from './catalog';
import { type Post, type Section } from './model';
import { validSegment } from './paths';

// Next 的静态参数和 metadata 可以是原值，页面参数还可能保留 URL 编码。
// 源端拒绝形似 %HH 的原始文件名，因此两种形式不会对应不同文章。
export function routeSegment(value: string): string | undefined {
  let raw = value;
  if (!validSegment(raw)) {
    try {
      raw = decodeURIComponent(value);
    } catch {
      return;
    }
  }
  if (validSegment(raw)) return raw.normalize('NFC');
}

export function articleFor(catalog: Catalog, section: Section, slug: string[]) {
  const segments = slug.map(routeSegment);
  if (!segments.length || segments.some(segment => !segment)) return;
  return catalog.articles.get(section + '/' + segments.join('/'));
}

export function articleParams(catalog: Catalog, section?: Section) {
  return [...catalog.articles.values()]
    .filter(post => !section || post.section === section)
    .map(post => ({ section: post.section, slug: post.slug.split('/') }));
}

function modified(posts: Post[]) {
  let latest = '';
  for (const post of posts) {
    const date = post.updated ?? post.date;
    if (date > latest) latest = date;
  }
  return latest ? { lastModified: latest } : {};
}

export function siteMapEntries(catalog: Catalog): MetadataRoute.Sitemap {
  const { posts } = catalog.manifest;
  const entries: MetadataRoute.Sitemap = [
    { url: createAbsoluteUrl('/'), priority: 1, changeFrequency: 'weekly' },
  ];
  for (const section of ['blog', 'share'] as const) {
    entries.push({
      url: createAbsoluteUrl('/' + section), priority: 0.8, changeFrequency: 'weekly',
      ...modified(posts.filter(post => post.section === section)),
    });
  }
  entries.push({
    url: createAbsoluteUrl('/tags'), priority: 0.6, changeFrequency: 'weekly',
    ...modified(posts.filter(post => post.tags.length)),
  });
  for (const article of catalog.articles.values()) {
    entries.push({
      url: article.canonical, priority: 0.7, changeFrequency: 'monthly', ...modified([article]),
    });
  }
  for (const topic of catalog.topics.values()) {
    entries.push({
      url: createAbsoluteUrl(createTagHref(topic.tag)), priority: 0.5, changeFrequency: 'monthly',
      ...modified(catalog.inTopic(topic)),
    });
  }
  return entries;
}
