import NextImage from 'next/image';
import { Calendar, Clock } from 'lucide-react';
import IntentLink from '@/components/common/IntentLink';
import { Badge } from '@/components/ui/badge';
import { BLUR_DATA_URL } from '@/lib/utils/image-placeholder';
import type { PostCardData } from '@/lib/utils/post-card-data';

// 在 package.json 声明 "type": "module" 后，Node ESM 直接导入 CJS 模块 next/image 会得到 { default: Image }。
const Image = 'default' in NextImage
  ? (NextImage as unknown as { default: typeof NextImage }).default
  : NextImage;

export type { PostCardData };

type PostCardProps = {
  post: PostCardData;
};

export default function PostCard({ post }: PostCardProps) {
  const cardClassName =
    'group grid grid-cols-[180px_minmax(0,1fr)] items-start gap-7 w-full cursor-pointer text-inherit no-underline transition-transform duration-300 ease-[var(--ease-standard)] animate-[fade-up_0.45s_var(--ease-standard)_both] motion-safe:hover:-translate-y-1 motion-safe:focus-visible:-translate-y-1 motion-reduce:animate-none motion-reduce:transition-none compact:grid-cols-[140px_minmax(0,1fr)] compact:gap-5 narrow:grid-cols-1 narrow:gap-4';
  const tags = (post.tags ?? []).slice(0, 3);
  const albumSubline = [post.artist, post.albumDate].filter(Boolean).join(' · ');
  const hasAlbumMeta = Boolean(post.album || albumSubline);
  const hasInfoRow = Boolean(tags.length || post.date || post.readingTime);
  const isBypassOptimizer =
    process.env.NODE_ENV === 'development' ||
    post.image.startsWith('https://') ||
    /\.gif(?:$|\?)/i.test(post.image);

  return (
    <IntentLink
      data-slot="post-card"
      className={cardClassName}
      href={post.link}
      lang={post.locale}
    >
      <div className="narrow:mx-auto narrow:w-full narrow:max-w-[200px]">
        <div
          data-slot="post-image-frame"
          className="relative aspect-square w-full overflow-hidden rounded-lg bg-accent shadow-[var(--shadow-1)] transition-shadow duration-300 ease-[var(--ease-standard)] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-black/[0.08] dark:after:ring-white/[0.12] group-hover:shadow-[var(--shadow-3)] group-focus-visible:shadow-[var(--shadow-3)]"
        >
          <Image
            src={post.image}
            unoptimized={isBypassOptimizer}
            alt=""
            fill
            sizes="(max-width: 480px) 200px, (max-width: 768px) 140px, 180px"
            placeholder="blur"
            blurDataURL={BLUR_DATA_URL}
            className="object-cover"
          />
        </div>
        {hasAlbumMeta && (
          <div className="mt-2.5 text-left narrow:text-center">
            {post.album && (
              <p className="m-0 line-clamp-1 text-[0.82rem] font-medium leading-snug text-foreground">
                {post.album}
              </p>
            )}
            {albumSubline && (
              <p className="mt-0.5 mb-0 line-clamp-1 text-[0.75rem] leading-snug text-muted-foreground">
                {albumSubline}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="min-w-0 wrap-anywhere">
        <h2 className="mt-0 mb-2.5 break-words font-serif text-[1.5rem] text-foreground transition-colors duration-200 group-hover:text-primary group-focus-visible:text-primary compact:text-[1.3rem] narrow:text-[1.2rem]">
          {post.title}
        </h2>
        {post.description && (
          <p className="mb-3 line-clamp-2 leading-[1.6] text-muted-foreground narrow:text-[0.9rem]">
            {post.description}
          </p>
        )}
        {hasInfoRow && (
          <div className="flex flex-wrap items-center gap-2 text-[0.9rem] text-muted-foreground narrow:text-[0.8rem]">
            {tags.map(tag => (
              <Badge
                key={tag}
                variant="secondary"
                className="border-transparent bg-primary/[0.08] px-2.5 py-0.5 text-[0.75rem] font-medium leading-none text-primary-hover dark:bg-primary/[0.14] hover:border-transparent hover:bg-primary/[0.12] hover:text-primary-hover"
              >
                {tag}
              </Badge>
            ))}
            {post.date && (
              <span className="inline-flex items-center gap-1 leading-none">
                <Calendar className="size-3.5 shrink-0" aria-hidden="true" />
                {post.date}
              </span>
            )}
            {post.readingTime && (
              <span className="inline-flex items-center gap-1 leading-none">
                <Clock className="size-3.5 shrink-0" aria-hidden="true" />
                {post.readingTime}
              </span>
            )}
          </div>
        )}
      </div>
    </IntentLink>
  );
}
