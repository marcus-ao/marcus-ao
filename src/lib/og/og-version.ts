import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_ROOT } from '@/lib/config/paths';
import type { ListedArticle } from '@/lib/content/model';
import { cardColors, cardText } from './og-card';
import { OG_FONT_VERSION_HASH } from './og-font';
import { createPostOgImagePath, siteDescription, siteName, siteTitle } from '@/lib/config/site';

type Card = Parameters<typeof cardText>[0];

// 凭锁定字体摘要常量计算版本，确保 content:check 与单元测试零字体二进制 I/O、零网络请求。
export function cardVersion(card: Card, template: string, fontSha256: string = OG_FONT_VERSION_HASH) {
  return createHash('sha256')
    .update(JSON.stringify([cardText(card), card.locale, template, cardColors, fontSha256]))
    .digest('hex').slice(0, 16);
}

export async function siteImagePath() {
  const template = await readFile(path.join(PROJECT_ROOT, 'src/app/opengraph-image.tsx'), 'utf8');
  const version = createHash('sha256')
    .update(JSON.stringify([siteName, siteTitle, siteDescription, template, cardColors]))
    .digest('hex').slice(0, 16);
  return '/opengraph-image?v=' + version;
}

export async function imageVersioner() {
  const [route, layout] = await Promise.all([
    readFile(path.join(PROJECT_ROOT, 'src/app/og/[section]/[...slug]/route.tsx'), 'utf8'),
    readFile(path.join(PROJECT_ROOT, 'src/lib/og/og-card.ts'), 'utf8'),
  ]);
  return (post: Pick<ListedArticle, 'slug'> & Card) =>
    createPostOgImagePath(post.section, post.slug) + '?v=' + cardVersion(post, route + layout, OG_FONT_VERSION_HASH);
}
