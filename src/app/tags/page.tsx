import { getCatalog } from '@/lib/content/server';
import ListPageShell from '@/components/catalog/ListPageShell';
import IntentLink from '@/components/common/IntentLink';
import { Badge } from '@/components/ui/badge';
import { createPageMetadata } from '@/lib/utils/metadata';
import { createTagHref } from '@/lib/config/site';

export const metadata = createPageMetadata({
  title: 'Tags - Marcus Ao',
  description: 'Browse posts by tag on Marcus Ao\'s blog.',
  url: '/tags',
});

export default function TagsPage() {
  const tags = getCatalog().manifest.topics.map(({ tag, members }) => ({ tag, count: members.length }));

  return (
    <ListPageShell title="Tags" footerText="Browse by theme, then wander with intent." locale="en-US">
      <div className="flex flex-wrap gap-3">
        {tags.map(({ tag, count }) => (
          <Badge
            key={tag}
            variant="outline"
            asChild
            className="group gap-2 px-3.5 py-2 text-sm font-normal no-underline transition-[border-color,color,transform] duration-200 ease-[var(--ease-standard)] hover:-translate-y-0.5 hover:border-primary hover:text-primary focus-visible:-translate-y-0.5 focus-visible:border-primary focus-visible:text-primary motion-reduce:hover:translate-y-0 motion-reduce:focus-visible:translate-y-0"
          >
            <IntentLink href={createTagHref(tag)} data-slot="tag-cloud-link">
              <span>{tag}</span>{' '}
              <span
                data-slot="tag-cloud-count"
                className="min-w-[1.6em] rounded-full bg-accent px-1.5 py-0.5 text-center text-[0.78em] font-bold leading-snug text-muted-foreground transition-colors duration-200 group-hover:bg-primary group-hover:text-primary-foreground group-focus-visible:bg-primary group-focus-visible:text-primary-foreground"
              >
                {count}
              </span>
              <span className="sr-only"> {count === 1 ? 'post' : 'posts'}</span>
            </IntentLink>
          </Badge>
        ))}
      </div>
    </ListPageShell>
  );
}
