import type { Locale, Post } from '@/lib/content/model';
import { formatPostDate } from '@/lib/utils/dates';

export type PostCardData = {
  title: string;
  image: string;
  description: string;
  date: string;
  link: string;
  locale?: string;
  album?: string;
  artist?: string;
  albumDate?: string;
  tags?: string[];
  readingTime?: string;
};

export function formatArticleDate(date: string, locale: Locale) {
  return formatPostDate(date, locale, { year: 'numeric', month: 'long', day: 'numeric' });
}

export function formatReadingTime(post: Post) {
  if (post.readingTime <= 0) return undefined;
  return post.locale === 'zh-CN' ? `约 ${post.readingTime} 分钟阅读` : `${post.readingTime} min read`;
}

export function toPostCardData(post: Post): PostCardData {
  return {
    title: post.title,
    image: post.image,
    description: post.description,
    date: formatArticleDate(post.date, post.locale),
    link: post.href,
    locale: post.locale,
    album: post.album,
    artist: post.artist,
    albumDate: post.albumDate,
    tags: post.tags,
    readingTime: formatReadingTime(post),
  };
}
