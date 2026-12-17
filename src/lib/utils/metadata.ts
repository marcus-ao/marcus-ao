import type { Metadata } from 'next';
import { getPublicationVersion } from '@/lib/content/server';
import { createAbsoluteUrl, siteName } from '@/lib/config/site';

type PageMetadataOptions = {
  description: string;
  images?: string[];
  locale?: string;
  title: string;
  url: string;
} & ({ type?: 'website' } | { type: 'article'; publishedTime: string; modifiedTime?: string });

export function createPageMetadata(options: PageMetadataOptions): Metadata {
  const { description, images = [getPublicationVersion().siteImage], locale = 'en-US', title, url } = options;
  const absoluteUrl = createAbsoluteUrl(url);
  const absoluteImages = images.map(image => createAbsoluteUrl(image));

  return {
    title,
    description,
    alternates: {
      canonical: absoluteUrl,
    },
    openGraph: {
      title,
      description,
      ...(options.type === 'article'
        ? { type: 'article', publishedTime: options.publishedTime, modifiedTime: options.modifiedTime }
        : { type: 'website' }),
      url: absoluteUrl,
      siteName,
      locale: locale.replace('-', '_'),
      images: absoluteImages,
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: absoluteImages,
    },
  };
}
