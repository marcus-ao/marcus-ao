import ListPageShell from '@/components/catalog/ListPageShell';
import PostGrid from '@/components/catalog/PostGrid';
import { toPostCardData } from '@/lib/utils/post-card-data';
import { getCatalog } from '@/lib/content/server';
import { createPageMetadata } from '@/lib/utils/metadata';

export const metadata = createPageMetadata({
  title: 'Share - Marcus Ao',
  description: 'Reading notes and moments from everyday life by Marcus Ao.',
  url: '/share',
});

export default function Share() {
  const sharePosts = getCatalog().manifest.posts
    .filter(post => post.section === 'share')
    .map(toPostCardData);

  return (
    <ListPageShell title="Share" tagIndexLabel="All tags" footerText="Reading widely, thinking deeply." locale="en-US">
      <PostGrid posts={sharePosts} />
    </ListPageShell>
  );
}
