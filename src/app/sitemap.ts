import { siteMapEntries } from '@/lib/content/routes';
import { getCatalog } from '@/lib/content/server';

export default function sitemap() {
  return siteMapEntries(getCatalog());
}
