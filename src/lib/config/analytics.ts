import type { BeforeSendEvent } from '@vercel/analytics/react';

// 仅在生产构建时读取开关，不向浏览器传递平台环境。
export const analyticsEnabled = process.env.NODE_ENV === 'production' && process.env.VERCEL_ENV === 'production'
  && process.env.BLOG_ANALYTICS === 'on';

function normalizePathname(pathname: string): string | null {
  if (pathname === '/') return '/';
  const normalized: string[] = [];
  for (const segment of pathname.slice(1).split('/')) {
    try {
      normalized.push(encodeURIComponent(decodeURIComponent(segment)));
    } catch {
      return null;
    }
  }
  return '/' + normalized.join('/');
}

export function publicPageView(event: BeforeSendEvent, origin: string, paths: readonly string[]): BeforeSendEvent | null {
  if (event.type !== 'pageview' || typeof event.url !== 'string') return null;
  let url: URL;
  try {
    url = new URL(event.url, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin || url.username || url.password) return null;
  const pathname = normalizePathname(url.pathname);
  if (!pathname || !paths.includes(pathname)) return null;
  // 重新构造事件，排除查询、片段和未经批准的自定义字段。
  return { type: 'pageview', url: origin + pathname };
}
