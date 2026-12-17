import ListPageShell from '@/components/catalog/ListPageShell';
import PostGrid from '@/components/catalog/PostGrid';
import { toPostCardData } from '@/lib/utils/post-card-data';
import { getCatalog } from '@/lib/content/server';
import { createPageMetadata } from '@/lib/utils/metadata';

export const metadata = createPageMetadata({
  title: 'Blog - Marcus Ao',
  description: 'Technical notes and essays by Marcus Ao.',
  url: '/blog',
});

export default function Blog() {
  const blogPosts = getCatalog().manifest.posts
    .filter(post => post.section === 'blog')
    .map(toPostCardData);

  return (
    <ListPageShell title="Blog" tagIndexLabel="All tags" footerText="Knowledge shared is knowledge squared." locale="en-US">
      <PostGrid posts={blogPosts} />
    </ListPageShell>
  );
}
