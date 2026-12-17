import { getPublicEnv } from './env';

export const siteName = 'Marcus Ao';
export const siteTitle = 'Diamonds and Pearls';
export const siteDescription = "Marcus Ao's notes on AI, data science, reading, and life.";
export const siteUrl = getPublicEnv().siteUrl;

export function encodePathSegment(segment: string): string {
  return encodeURIComponent(segment);
}

export function encodeSlugPath(slug: string): string {
  return slug
    .split('/')
    .filter(Boolean)
    .map(encodePathSegment)
    .join('/');
}

export function createPostHref(section: string, slug: string): string {
  return `/${section}/${encodeSlugPath(slug)}`;
}

export function createPostOgImagePath(section: string, slug: string): string {
  return `/og/${section}/${encodeSlugPath(slug)}`;
}

export function createTagHref(tag: string): string {
  return `/tags/${encodePathSegment(tag)}`;
}

export function createAbsoluteUrl(pathOrUrl: string): string {
  return new URL(pathOrUrl, siteUrl).toString();
}
