import { createHash } from 'node:crypto';
import { siteUrl } from '@/lib/config/site';
import { postKey, sections, type Article, type Locale, type Post } from './model';
import { compareKeys } from './paths';
import type { Source } from './source';

export const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

// 正文和派生图都要拒绝完整但恢复到了错误位置的缓存。摘要用于查错，不作为发布授权。
export const cacheDigest = (name: string, data: string | Uint8Array) =>
  createHash('sha256').update(name).update('\0').update(data).digest('hex');

export type Topic = { tag: string; locale: Locale; members: string[] };
export type Manifest = {
  revision: string;
  posts: Post[];
  topics: Topic[];
  bodies: Record<string, string>;
  neighbors: Record<string, { previous?: string; next?: string }>;
};

/** 在创建路由或写入任何文件之前检查规范路径碰撞。 */
export function validateRoutes(sources: Source[]) {
  const keys = new Set<string>();
  const destinations = new Set<string>();
  const tags = new Map<string, string>();
  for (const { post, file } of sources) {
    const key = postKey(post).normalize('NFC').toLowerCase();
    const destination = new URL(post.href, siteUrl);
    if (keys.has(key) || destinations.has(destination.href)) throw new Error(file + ' [slug] 路径或目标重复');
    keys.add(key);
    destinations.add(destination.href);
    for (const tag of post.tags) {
      const folded = tag.normalize('NFC').toLowerCase();
      if (tags.has(folded) && tags.get(folded) !== tag) throw new Error(file + ' [tags] 标签路径冲突');
      tags.set(folded, tag);
    }
  }
}

export function createManifest(entries: Post[], bodies: Map<string, string>, assetRevision: string): Manifest {
  const posts = [...entries].sort((a, b) => compareKeys(b.date, a.date) || compareKeys(postKey(a), postKey(b)));
  const members = new Map<string, Post[]>();
  for (const post of posts) {
    for (const tag of post.tags) {
      const group = members.get(tag) ?? [];
      group.push(post);
      members.set(tag, group);
    }
  }
  // 使用不依赖运行环境 ICU/CLDR 版本的确定性排序，保证跨机器生成一致的 manifest.revision。
  const topics: Topic[] = [...members]
    .sort(([a], [b]) => compareKeys(a.toLowerCase(), b.toLowerCase()) || compareKeys(a, b))
    .map(([tag, group]) => ({
      tag, members: group.map(postKey),
      locale: group.every(post => post.locale === 'zh-CN') ? 'zh-CN' : 'en-US',
    }));
  const neighbors: Manifest['neighbors'] = {};
  const bodyIds: Manifest['bodies'] = {};
  for (const section of sections) {
    const articles = posts.filter(post => post.section === section);
    articles.forEach((post, index) => {
      const key = postKey(post);
      const id = bodies.get(key);
      if (!id || !/^[a-f0-9]{64}$/.test(id)) throw new Error(key + ' [body] 正文摘要无效');
      bodyIds[key] = id;
      const pair: { previous?: string; next?: string } = {};
      const prev = articles[index - 1];
      const next = articles[index + 1];
      if (prev) pair.previous = postKey(prev);
      if (next) pair.next = postKey(next);
      neighbors[key] = pair;
    });
  }
  const data = { posts, topics, bodies: bodyIds, neighbors };
  return { revision: digest(JSON.stringify([data, assetRevision])), ...data };
}

export function openCatalog(manifest: Manifest) {
  const articles = new Map(manifest.posts.map(article => [postKey(article), article]));
  const topics = new Map(manifest.topics.map(topic => [topic.tag, topic]));
  return {
    manifest, articles, topics,
    inTopic(topic: Topic) {
      return topic.members.map(key => {
        const post = articles.get(key);
        if (!post) throw new Error('标签清单与已发布条目不一致');
        return post;
      });
    },
    adjacent(article: Article) {
      const { previous, next } = manifest.neighbors[postKey(article)] ?? {};
      return { previous: previous ? articles.get(previous) ?? null : null, next: next ? articles.get(next) ?? null : null };
    },
  };
}

export type Catalog = ReturnType<typeof openCatalog>;
