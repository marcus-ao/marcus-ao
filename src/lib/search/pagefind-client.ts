import { createPostHref } from '@/lib/config/site';
import { safeSegments } from '@/lib/content/paths';
import type { SearchDefaultItem } from './pagefind-index';

export type PagefindExcerptSegment = {
  text: string;
  highlighted: boolean;
};

export type PagefindResultData = {
  url: string;
  excerpt: string;
  meta?: Record<string, string>;
};

export type PagefindSearchResultHandle = {
  id: string;
  data: () => Promise<PagefindResultData>;
};

export type PagefindSearchResponse = {
  results: PagefindSearchResultHandle[];
};

export interface PagefindModule {
  options: (opts: { basePath?: string }) => Promise<void>;
  init: () => Promise<void>;
  debouncedSearch: (
    term: string,
    options?: Record<string, unknown>,
    debounceTimeoutMs?: number,
  ) => Promise<PagefindSearchResponse | null>;
  destroy?: () => Promise<void>;
}

export type PagefindHit = SearchDefaultItem & {
  excerptSegments: PagefindExcerptSegment[];
};

const MAX_DISPLAY_RESULTS = 12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function isPagefindModule(value: unknown): value is PagefindModule {
  if (!isRecord(value)) return false;
  return (
    typeof value.options === 'function' &&
    typeof value.init === 'function' &&
    typeof value.debouncedSearch === 'function'
  );
}

/** 解码 Pagefind 摘要中的基础 HTML 实体；&amp; 必须最后解码以防双重反转义。 */
function decodeBasicHtmlEntities(input: string): string {
  return input
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

/**
 * 纯函数解析 Pagefind 高亮摘要：仅识别 <mark>...</mark> 边界并输出纯文本段，
 * 严禁使用 dangerouslySetInnerHTML。
 */
export function parsePagefindExcerpt(excerpt: string): PagefindExcerptSegment[] {
  if (!excerpt) return [];
  const segments: PagefindExcerptSegment[] = [];
  const tokenPattern = /<mark>|<\/mark>/gi;
  let lastIndex = 0;
  let depth = 0;
  let match: RegExpExecArray | null = tokenPattern.exec(excerpt);

  while (match !== null) {
    if (match.index > lastIndex) {
      const text = decodeBasicHtmlEntities(excerpt.slice(lastIndex, match.index));
      if (text) {
        segments.push({ text, highlighted: depth > 0 });
      }
    }
    if (match[0].toLowerCase() === '<mark>') {
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
    }
    lastIndex = tokenPattern.lastIndex;
    match = tokenPattern.exec(excerpt);
  }

  if (lastIndex < excerpt.length) {
    const tail = decodeBasicHtmlEntities(excerpt.slice(lastIndex));
    if (tail) {
      segments.push({ text: tail, highlighted: depth > 0 });
    }
  }

  return segments;
}

/** 与服务端 isSafePostHref 等价的客户端逐段白名单校验，防止路径穿越、反斜杠与编码歧义。 */
export function isSafeClientHref(href: string): boolean {
  let section: 'blog' | 'share';
  if (href.startsWith('/blog/')) {
    section = 'blog';
  } else if (href.startsWith('/share/')) {
    section = 'share';
  } else {
    return false;
  }
  const encodedSlug = href.slice(section.length + 2);
  if (!encodedSlug || encodedSlug.includes('?') || encodedSlug.includes('#')) {
    return false;
  }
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

export type PagefindModuleImporter = (url: string) => Promise<unknown>;

const defaultModuleImporter: PagefindModuleImporter = (url: string) =>
  import(/* webpackIgnore: true */ url);

let activeInstance: { revision: string; mod: PagefindModule } | null = null;
let inflightLoad: { revision: string; promise: Promise<PagefindModule> } | null = null;
let failedAttempts = 0;

/** 按需加载并初始化 /pagefind/pagefind.js；开发态 revision 变化时先销毁旧实例再重载。 */
export async function loadPagefind(
  revision = '',
  importer: PagefindModuleImporter = defaultModuleImporter,
): Promise<PagefindModule> {
  if (activeInstance && activeInstance.revision === revision) {
    return activeInstance.mod;
  }
  if (inflightLoad && inflightLoad.revision === revision) {
    return inflightLoad.promise;
  }

  const previous = activeInstance;
  const attempt = failedAttempts;
  const loader = (async () => {
    if (previous) {
      activeInstance = null;
      await previous.mod.destroy?.().catch(() => {});
    }

    const params = new URLSearchParams();
    if (revision) params.set('v', revision);
    // 避免浏览器 ES 模块映射缓存上次断网失败的同一 URL，确保重试与自动恢复重新发请求。
    if (attempt > 0) params.set('retry', String(attempt));
    const query = params.toString();
    const moduleUrl = query ? `/pagefind/pagefind.js?${query}` : '/pagefind/pagefind.js';
    try {
      const raw: unknown = await importer(moduleUrl);
      if (!isPagefindModule(raw)) {
        throw new Error('Pagefind 模块接口不完整');
      }
      await raw.options({ basePath: '/pagefind/' });
      await raw.init();
      activeInstance = { revision, mod: raw };
      failedAttempts = 0;
      return raw;
    } catch (error) {
      failedAttempts += 1;
      throw error;
    }
  })();

  inflightLoad = { revision, promise: loader };
  try {
    return await loader;
  } finally {
    if (inflightLoad?.promise === loader) {
      inflightLoad = null;
    }
  }
}

export function resetPagefindClient(): void {
  activeInstance = null;
  inflightLoad = null;
  failedAttempts = 0;
}

/**
 * 调用 Pagefind debouncedSearch 并并发解析前 12 条命中的展示数据；
 * 返回 null 表示请求被更新的输入取消，调用方不应清空当前列表。
 */
export async function searchPagefind(
  term: string,
  revision = '',
  debounceMs = 120,
): Promise<PagefindHit[] | null> {
  const pf = await loadPagefind(revision);
  const response = await pf.debouncedSearch(term, {}, debounceMs);
  if (response === null) return null;

  const handles = response.results.slice(0, MAX_DISPLAY_RESULTS);
  const resolved = await Promise.all(handles.map(handle => handle.data()));
  const hits: PagefindHit[] = [];

  for (const data of resolved) {
    const href = typeof data.url === 'string' ? data.url : '';
    if (!isSafeClientHref(href)) continue;
    const meta = data.meta ?? {};
    const section = meta.section === 'share' ? 'share' : 'blog';
    const tags = typeof meta.tags === 'string' && meta.tags.length > 0
      ? meta.tags.split('\t').filter(Boolean)
      : [];
    hits.push({
      href,
      section,
      title: meta.title ?? href,
      description: meta.description ?? '',
      date: meta.date ?? '',
      tags,
      excerptSegments: parsePagefindExcerpt(typeof data.excerpt === 'string' ? data.excerpt : ''),
    });
  }

  return hits;
}
