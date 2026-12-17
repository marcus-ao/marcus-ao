export const sections = ['blog', 'share'] as const;
export type Section = typeof sections[number];
export type Locale = 'zh-CN' | 'en-US';
export const fallbackImage = '/pics/nighthawks.webp';

export interface DisplayFields {
  section: Section;
  /** 原始路径段以斜线相连。只在生成 URL 时编码。 */
  slug: string;
  href: string;
  title: string;
  description: string;
  date: string;
  updated?: string;
  locale: Locale;
  tags: string[];
  image: string;
  album?: string;
  artist?: string;
  albumDate?: string;
}

export type ListedArticle = DisplayFields & { canonical: string };
export type Article = ListedArticle & { readingTime: number; og: string };
export type Post = Article;

export type TocItem = { id: string; text: string; depth: number };
export type ArticleBody = { contentHtml: string; toc: TocItem[]; hasMath: boolean };
export type Adjacent = { previous: Article | null; next: Article | null };

export function postKey(post: Pick<DisplayFields, 'section' | 'slug'>) {
  return post.section + '/' + post.slug;
}

export function defaultLocale(section: Section): Locale {
  return section === 'share' ? 'zh-CN' : 'en-US';
}
