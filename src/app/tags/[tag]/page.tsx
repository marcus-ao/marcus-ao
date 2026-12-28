import { notFound } from 'next/navigation';
import PostGrid from '@/components/catalog/PostGrid';
import ListPageShell from '@/components/catalog/ListPageShell';
import { toPostCardData } from '@/lib/utils/post-card-data';
import { routeSegment } from '@/lib/content/routes';
import { getCatalog } from '@/lib/content/server';
import { createPageMetadata } from '@/lib/utils/metadata';
import { createTagHref, siteName } from '@/lib/config/site';

export const dynamicParams = false;

type TagProps = { params: Promise<{ tag: string }> };

export function generateStaticParams() {
  return getCatalog().manifest.topics.map(({ tag }) => ({ tag }));
}

async function resolveTopic({ params }: TagProps) {
  const catalog = getCatalog();
  const key = routeSegment((await params).tag);
  const topic = key && catalog.topics.get(key);
  if (!topic) notFound();
  return { catalog, topic };
}

export async function generateMetadata(props: TagProps) {
  const { topic: { tag } } = await resolveTopic(props);
  return createPageMetadata({
    title: `#${tag} - ${siteName}`,
    description: `Posts tagged ${tag}.`,
    url: createTagHref(tag),
    locale: 'en-US',
  });
}

export default async function TagPage(props: TagProps) {
  const { catalog, topic } = await resolveTopic(props);
  return (
    <ListPageShell
      title={'#' + topic.tag}
      tagIndexLabel="All tags"
      footerText="Filtered notes, same thread of curiosity."
      backToTopLabel="Back to the top"
      locale="en-US"
    >
      <PostGrid posts={catalog.inTopic(topic).map(toPostCardData)} />
    </ListPageShell>
  );
}
