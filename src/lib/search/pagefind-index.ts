import path from 'node:path';
import * as pagefind from 'pagefind';
import { createPostHref } from '@/lib/config/site';
import { safeSegments } from '@/lib/content/paths';

// 构建期顺带产出的极轻量空查询兜底条目（写入 build/content/search-defaults.json）
export type SearchDefaultItem = {
  href: string;
  section: 'blog' | 'share';
  title: string;
  description: string;
  date: string;
  tags: string[];
};

// 写入 Pagefind Node API addCustomRecord 的严格参数契约
export type PagefindRecordInput = {
  url: string;
  language: 'zh-cn';
  content: string;
  filters: {
    section: [string];
    tag: string[];
  };
  meta: {
    title: string;
    description: string;
    date: string;
    section: 'blog' | 'share';
    tags: string;
  };
};

// 仅接受公开清单中的白名单字段，禁止直接展开内部对象。
type SearchSource = {
  href: string;
  section: 'blog' | 'share';
  title: string;
  description: string;
  date: string;
  tags: string[];
};

export function isSafePostHref(section: 'blog' | 'share', href: string): boolean {
  const prefix = `/${section}/`;
  if (!href.startsWith(prefix)) return false;
  const encodedSlug = href.slice(prefix.length);
  if (!encodedSlug) return false;
  const parts = encodedSlug.split('/');
  const decoded: string[] = [];
  for (const part of parts) {
    if (!part) return false;
    try {
      decoded.push(decodeURIComponent(part));
    } catch {
      return false;
    }
  }
  const slug = decoded.join('/');
  if (!safeSegments(slug)) return false;
  return href === createPostHref(section, slug);
}

export function toSearchDefaultItem(post: SearchSource): SearchDefaultItem {
  const { href, section, title, description, date, tags } = post;
  return { href, section, title, description, date, tags: [...tags] };
}

export function isSearchDefaultItem(record: unknown): record is SearchDefaultItem {
  if (!record || typeof record !== 'object') return false;
  const item = record as Partial<SearchDefaultItem>;
  if (
    (item.section !== 'blog' && item.section !== 'share') ||
    typeof item.href !== 'string' ||
    typeof item.title !== 'string' ||
    typeof item.description !== 'string' ||
    typeof item.date !== 'string' ||
    !Array.isArray(item.tags) ||
    !item.tags.every(tag => typeof tag === 'string')
  ) {
    return false;
  }
  return isSafePostHref(item.section, item.href);
}

export function toPagefindRecord(
  post: SearchSource,
  bodyText: string,
  searchKeywords: readonly string[] = [],
): PagefindRecordInput {
  const { href, section, title, description, date, tags } = post;
  if (!isSafePostHref(section, href)) {
    throw new Error(`Pagefind 记录包含非法站内链接：${href}`);
  }
  const normalizedTags = [...tags];
  const baseParts = [title, normalizedTags.join(' '), description, bodyText].filter(Boolean);
  const baseLower = baseParts.join('\n').toLowerCase();
  const extraTerms: string[] = [];
  const seenExtra = new Set<string>();
  for (const raw of searchKeywords) {
    const term = raw.trim();
    if (!term) continue;
    const lower = term.toLowerCase();
    if (seenExtra.has(lower) || baseLower.includes(lower)) continue;
    seenExtra.add(lower);
    extraTerms.push(term);
  }
  const fullContent = [...baseParts, extraTerms.join(' ')]
    .filter(Boolean)
    .join('\n');
  return {
    url: href,
    language: 'zh-cn',
    content: fullContent,
    filters: {
      section: [section],
      tag: normalizedTags,
    },
    meta: {
      title,
      description,
      date,
      section,
      tags: normalizedTags.join('\t'),
    },
  };
}

/** 使用单一 zh-cn 索引构建 Pagefind 产物，每一步均校验 errors 并在结束时关闭后台服务。 */
export async function writePagefindIndex(stage: string, records: PagefindRecordInput[]): Promise<void> {
  let index: pagefind.PagefindIndex | undefined;
  try {
    const created = await pagefind.createIndex({ forceLanguage: 'zh-cn' });
    if (!created.index || created.errors.length > 0) {
      throw new Error(`Pagefind 初始化索引失败：${created.errors.join('; ') || '未知错误'}`);
    }
    index = created.index;

    for (const record of records) {
      const added = await index.addCustomRecord({
        url: record.url,
        content: record.content,
        language: 'zh-cn',
        filters: {
          section: [...record.filters.section],
          tag: [...record.filters.tag],
        },
        meta: { ...record.meta },
      });
      if (added.errors.length > 0) {
        throw new Error(`Pagefind 写入记录失败 (${record.url})：${added.errors.join('; ')}`);
      }
    }

    const written = await index.writeFiles({
      outputPath: path.join(stage, 'public/pagefind'),
    });
    if (written.errors.length > 0) {
      throw new Error(`Pagefind 写盘失败：${written.errors.join('; ')}`);
    }
  } finally {
    if (index) {
      await index.deleteIndex().catch(() => {});
    }
    await pagefind.close();
  }
}
