import Link from 'next/link';
import { preload } from 'react-dom';
import BackToTop from '@/components/layout/BackToTop';
import { PAGE_CONTAINER_CLASS } from '@/components/layout/page-container';
import { Badge } from '@/components/ui/badge';
import { createTagHref } from '@/lib/config/site';
import type { Adjacent, Article, ArticleBody } from '@/lib/content/model';
import { cn } from '@/lib/utils/cn';
import { formatArticleDate, formatReadingTime } from '@/lib/utils/post-card-data';
import EnhancedMarkdown from './EnhancedMarkdown';
import ReadingProgress from './ReadingProgress';
import {
  DesktopTableOfContents,
  MobileTableOfContents,
  TableOfContentsProvider,
} from './TableOfContents';

type ArticlePageShellProps = {
  post: Article;
  body: ArticleBody;
  adjacent: Adjacent;
};

function AdjacentLink({
  post,
  label,
  alignRight = false,
}: {
  post: Article | null;
  label: string;
  alignRight?: boolean;
}) {
  if (!post) return <span className="min-h-px" aria-hidden="true" />;
  return (
    <Link
      href={post.href}
      prefetch={false}
      className={`text-foreground no-underline wrap-anywhere transition-[color,transform] duration-200 ease-[var(--ease-standard)] hover:-translate-y-0.5 hover:text-primary focus-visible:-translate-y-0.5 focus-visible:text-primary motion-reduce:hover:translate-y-0 motion-reduce:focus-visible:translate-y-0 ${alignRight ? 'text-right narrow:text-left' : ''}`}
    >
      <span className="mb-1 block text-sm text-muted-foreground">{label}</span>
      <span className="font-bold text-primary" lang={post.locale}>
        {post.title}
      </span>
    </Link>
  );
}

export default function ArticlePageShell({ post, body, adjacent }: ArticlePageShellProps) {
  const { date, updated, locale, tags } = post;
  const chinese = locale === 'zh-CN';
  const hasToc = body.toc.length > 0;
  // 中文文章标题使用 Noto Serif SC，只对英文文章预加载 Fraunces 避免无用高优请求。
  if (!chinese) {
    preload('/fonts/fraunces-latin.woff2', {
      as: 'font',
      type: 'font/woff2',
      crossOrigin: 'anonymous',
    });
  }
  const readingTime = formatReadingTime(post);

  return (
    <>
      <ReadingProgress />
      <TableOfContentsProvider
        ariaLabel={chinese ? '文章目录' : 'Table of contents'}
        items={body.toc}
        title={chinese ? '目录' : 'Contents'}
      >
        <main
          id="main-content"
          tabIndex={-1}
          className={cn(
            PAGE_CONTAINER_CLASS,
            'my-8 py-4 compact:mb-0 compact:pb-[calc(5.75rem+env(safe-area-inset-bottom))]',
            hasToc
              ? 'grid grid-cols-[minmax(0,75ch)_clamp(16rem,23vw,19.5rem)] justify-between gap-[clamp(2rem,3.5vw,3.5rem)] toc-stacked:flex toc-stacked:flex-col'
              : 'flex flex-col',
          )}
          lang={locale}
        >
          <article
            className={cn(
              'article-content col-start-1 row-start-1 min-w-0',
              hasToc ? 'toc-stacked:w-full toc-stacked:max-w-[75ch]' : 'w-full max-w-[75ch]',
            )}
            data-slot="article-content"
            lang={locale}
          >
            <header
              data-slot="article-header"
              className="mb-[clamp(1.75rem,1.4rem_+_1vw,2.65rem)]"
            >
              <h1 className="m-0 mb-[clamp(1.25rem,0.95rem_+_0.8vw,1.85rem)] font-serif text-[clamp(2rem,1.3rem_+_2.8vw,2.75rem)] font-bold leading-[1.18] tracking-[-0.02em] text-foreground wrap-anywhere">
                {post.title}
              </h1>
              <p className="m-0 flex flex-wrap items-center gap-2 text-[0.95rem] leading-[1.55] text-muted-foreground">
                <span>
                  {chinese ? '发布于:' : 'Published:'}{' '}
                  <time dateTime={date}>{formatArticleDate(date, locale)}</time>
                </span>
                {updated && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {chinese ? '更新于:' : 'Updated:'}{' '}
                      <time dateTime={updated}>{formatArticleDate(updated, locale)}</time>
                    </span>
                  </>
                )}
                {readingTime && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{readingTime}</span>
                  </>
                )}
              </p>
              {tags.length > 0 && (
                <nav
                  className="mt-[clamp(1rem,0.8rem_+_0.5vw,1.35rem)] flex flex-wrap gap-2"
                  aria-label={chinese ? '文章标签' : 'Post tags'}
                >
                  {tags.map(tag => (
                    <Badge
                      key={tag}
                      variant="secondary"
                      asChild
                      className="border-transparent bg-primary/[0.08] px-3 py-1 text-[0.84rem] font-medium leading-[1.35] text-primary-hover no-underline dark:bg-primary/[0.14] hover:border-primary/30 hover:bg-primary/[0.14] hover:text-primary-hover dark:hover:bg-primary/[0.22] focus-visible:border-primary/30 focus-visible:bg-primary/[0.14] focus-visible:text-primary-hover"
                    >
                      <Link data-slot="article-tag" href={createTagHref(tag)} prefetch={false}>
                        #{tag}
                      </Link>
                    </Badge>
                  ))}
                </nav>
              )}
            </header>

            <MobileTableOfContents />

            <EnhancedMarkdown
              htmlContent={body.contentHtml}
              hasMath={body.hasMath}
              locale={locale}
            />

            {(adjacent.previous || adjacent.next) && (
              <nav
                className="mt-12 grid grid-cols-2 gap-4 border-t border-border pt-6 narrow:grid-cols-1 narrow:gap-3"
                aria-label={chinese ? '相邻文章' : 'Adjacent articles'}
              >
                <AdjacentLink
                  post={adjacent.previous}
                  label={chinese ? '上一篇' : 'Previous'}
                />
                <AdjacentLink
                  post={adjacent.next}
                  label={chinese ? '下一篇' : 'Next'}
                  alignRight
                />
              </nav>
            )}
          </article>
          <DesktopTableOfContents />
          <BackToTop label={chinese ? '返回顶部' : 'Back to the top'} locale={locale} />
        </main>
      </TableOfContentsProvider>
    </>
  );
}
