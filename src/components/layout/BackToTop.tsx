'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils/cn';

type BackToTopProps = {
  label?: string;
  locale?: string;
};

export default function BackToTop({ label = 'Back to the top', locale }: BackToTopProps) {
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [hasFocus, setHasFocus] = useState(false);
  const frameRef = useRef<number | null>(null);
  const visibleRef = useRef(false);

  useEffect(() => {
    const updateVisibility = () => {
      frameRef.current = null;
      const shouldShow = window.scrollY > 300;

      if (visibleRef.current === shouldShow) {
        return;
      }

      visibleRef.current = shouldShow;
      setShowScrollTop(shouldShow);
    };

    const handleScroll = () => {
      if (frameRef.current !== null) {
        return;
      }

      frameRef.current = window.requestAnimationFrame(updateVisibility);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    updateVisibility();

    return () => {
      window.removeEventListener('scroll', handleScroll);

      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current);
      }
    };
  }, []);

  const scrollToTop = () => {
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const url = new URL(window.location.href);
    if (url.hash) {
      url.hash = '';
      window.history.replaceState(null, '', url);
    }
    document.getElementById('main-content')?.focus({ preventScroll: true });
    window.scrollTo({
      top: 0,
      behavior: prefersReducedMotion ? 'instant' : 'smooth',
    });
  };

  const isAccessible = showScrollTop || hasFocus;

  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      data-slot="scroll-to-top"
      data-visible={isAccessible ? 'true' : 'false'}
      className={cn(
        'fixed right-[max(30px,env(safe-area-inset-right))] bottom-[max(30px,env(safe-area-inset-bottom))] z-[1000] size-10 rounded-full border-border bg-background text-foreground shadow-[var(--shadow-2)] transition-all duration-300 ease-[var(--ease-standard)] hover:-translate-y-[3px] hover:shadow-[var(--shadow-3)] focus-visible:-translate-y-[3px] focus-visible:shadow-[var(--shadow-3)] motion-reduce:hover:translate-y-0 motion-reduce:focus-visible:translate-y-0 compact:right-[max(20px,env(safe-area-inset-right))] compact:bottom-[max(20px,env(safe-area-inset-bottom))] compact:size-11 narrow:right-[max(15px,env(safe-area-inset-right))] narrow:bottom-[max(15px,env(safe-area-inset-bottom))]',
        isAccessible ? 'visible opacity-100' : 'invisible opacity-0',
      )}
      onClick={scrollToTop}
      onFocus={() => setHasFocus(true)}
      onBlur={() => setHasFocus(false)}
      lang={locale}
      aria-label={label}
      aria-hidden={!isAccessible}
      tabIndex={isAccessible ? 0 : -1}
    >
      <ArrowUp className="size-5" aria-hidden="true" />
    </Button>
  );
}
