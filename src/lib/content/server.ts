import 'server-only';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import staticPublication from '@generated/version.json';
import staticSearchDefaults from '@generated/search-defaults.json';
import type { SearchDefaultItem } from '@/lib/search/pagefind-index';
import { openCatalog, type Catalog, type Manifest } from './catalog';
import { applyCoverImageQuery } from './view';

export type PublicationVersion = typeof staticPublication;

let snapshot: Catalog | undefined;

/** 生产环境沿用构建期打包的版本信息；开发模式与清单同步从磁盘读取最新值，避免热更新滞后。 */
export function getPublicationVersion(): PublicationVersion {
  if (process.env.NODE_ENV === 'production') return staticPublication;
  try {
    return JSON.parse(readFileSync(path.join(process.cwd(), 'build/content/version.json'), 'utf8')) as PublicationVersion;
  } catch {
    return staticPublication;
  }
}

const compiledSearchDefaults: SearchDefaultItem[] = staticSearchDefaults.map(item => ({
  href: item.href,
  section: item.section === 'share' ? 'share' : 'blog',
  title: item.title,
  description: item.description,
  date: item.date,
  tags: [...item.tags],
}));

/** 获取空查询搜索默认文章列表；开发模式同步从磁盘读取最新生成结果。 */
export function getSearchDefaults(): SearchDefaultItem[] {
  if (process.env.NODE_ENV === 'production') return compiledSearchDefaults;
  try {
    return JSON.parse(readFileSync(path.join(process.cwd(), 'build/content/search-defaults.json'), 'utf8')) as SearchDefaultItem[];
  } catch {
    return compiledSearchDefaults;
  }
}

/** 生产构建进程只载入一份清单，开发刷新后从磁盘读取最新版本。 */
export function getCatalog(): Catalog {
  if (snapshot && process.env.NODE_ENV === 'production') return snapshot;
  const data = readFileSync(path.join(process.cwd(), 'build/content/manifest.json'), 'utf8');
  const manifest: Manifest = JSON.parse(data);
  const { imageQuery } = getPublicationVersion();
  // 清单保留未改写的公开地址，仅对站内本地封面附加优化版本，严禁污染 R2 远程 URL。
  applyCoverImageQuery(manifest.posts, imageQuery);
  snapshot = openCatalog(manifest);
  return snapshot;
}
