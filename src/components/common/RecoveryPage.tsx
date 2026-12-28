import React from 'react';
import { Button } from '@/components/ui/button';

const destinations = [
  { href: '/', label: 'Home' },
  { href: '/blog', label: 'Blog' },
  { href: '/share', label: 'Share' },
];

// 新版 Next 会同时提供可重新请求数据的 retry，旧版仅支持重新渲染。
export type BoundaryProps = {
  error: unknown;
  reset: () => void;
  retry?: () => void;
};

export default function RecoveryPage({ onRetry }: { onRetry?: () => void }) {
  return (
    <main
      id="main-content"
      lang="en"
      tabIndex={-1}
      className="mx-auto w-full max-w-5xl flex-1 px-5 py-[clamp(2rem,12vh,8rem)]"
    >
      <div role={onRetry ? 'alert' : undefined}>
        <h1 className="font-serif text-[clamp(2rem,1.3rem_+_2.6vw,2.5rem)] leading-[1.18] tracking-[-0.02em]">
          {onRetry ? 'This page couldn’t load' : '404 · Page not found'}
        </h1>
        <p className="mt-4 text-muted-foreground">
          {onRetry
            ? 'Try again, or open another page.'
            : 'Check the address, or browse the blog and recent shares.'}
        </p>
      </div>
      {onRetry && (
        <Button
          type="button"
          className="mt-6 min-h-11 px-5 font-semibold"
          onClick={() => onRetry()}
        >
          Try again
        </Button>
      )}
      <nav aria-label="Browse the site" className="mt-5">
        <ul className="flex flex-wrap gap-x-6">
          {destinations.map(({ href, label }) => (
            <li key={href}>
              {/* 出错时整页导航，避免依赖已损坏的客户端路由状态。 */}
              <a
                href={href}
                className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 transition-colors duration-200 ease-[var(--ease-standard)] hover:text-primary-hover"
              >
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </main>
  );
}
