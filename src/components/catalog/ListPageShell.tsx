import type { ReactNode } from 'react';
import { preload } from 'react-dom';
import Link from 'next/link';
import BackToTop from '@/components/layout/BackToTop';
import { PAGE_CONTAINER_CLASS } from '@/components/layout/page-container';
import { cn } from '@/lib/utils/cn';
import ListScrollManager from './ListScrollManager';

type ListPageShellProps = {
  backToTopLabel?: string;
  children: ReactNode;
  footerText: string;
  locale?: string;
  tagIndexLabel?: string;
  title: string;
};

export default function ListPageShell({
  backToTopLabel = 'Back to the top',
  children,
  footerText,
  locale,
  tagIndexLabel,
  title,
}: ListPageShellProps) {
  preload('/fonts/fraunces-latin.woff2', { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' });
  return (
    <>
      <main
        id="main-content"
        tabIndex={-1}
        className={cn(PAGE_CONTAINER_CLASS, 'mt-2 flex-1 compact:mt-6 narrow:mt-5')}
        lang={locale}
      >
        <div className="mb-6 flex w-full flex-wrap items-baseline justify-between gap-x-4 text-left">
          <h1 className="m-0 min-w-0 wrap-anywhere font-serif text-[clamp(2rem,1.3rem_+_2.6vw,2.5rem)] leading-[1.18] tracking-[-0.02em] text-foreground">
            {title}
          </h1>
          {tagIndexLabel && (
            <Link href="/tags" className="text-sm font-medium text-primary underline-offset-4 transition-colors duration-200 ease-[var(--ease-standard)] hover:text-primary-hover hover:underline focus-visible:text-primary-hover focus-visible:underline">
              {tagIndexLabel}
            </Link>
          )}
        </div>

        {children}
      </main>

      <ListScrollManager />
      <BackToTop label={backToTopLabel} locale={locale} />

      <footer lang={locale} className={cn(PAGE_CONTAINER_CLASS, 'mt-7 pb-6 text-center compact:pb-[calc(5.75rem+env(safe-area-inset-bottom))]')}>
        <div className="w-full border-t border-border pt-5 text-center">
          <p className="m-0 p-0 text-[0.9rem] text-muted-foreground narrow:text-[0.8rem]">
            {footerText}
          </p>
        </div>
      </footer>
    </>
  );
}
