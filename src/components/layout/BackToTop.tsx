'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils/cn';

const COMPACT_MEDIA_QUERY = '(max-width: 768px)';
const SHOW_AFTER_SCROLL_Y = 300;
const MOBILE_REVEAL_UP_DELTA = 24;
const MOBILE_HIDE_DOWN_DELTA = 12;
const MOBILE_BOTTOM_THRESHOLD = 24;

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
    const compactMedia = window.matchMedia(COMPACT_MEDIA_QUERY);
    const getClampedScrollY = () => {
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      return {
        currentY: Math.min(maxScroll, Math.max(0, window.scrollY)),
        maxScroll,
      };
    };

    let lastY = getClampedScrollY().currentY;
    let anchorY = lastY;
    let direction: 'up' | 'down' | null = null;
    let mobileRevealed = false;

    const updateVisibility = () => {
      frameRef.current = null;
      const { currentY, maxScroll } = getClampedScrollY();
      let shouldShow = false;

      if (currentY <= SHOW_AFTER_SCROLL_Y) {
        mobileRevealed = false;
        anchorY = currentY;
        direction = null;
      } else {
        const delta = currentY - lastY;
        if (delta > 0) {
          if (direction !== 'down') {
            direction = 'down';
            anchorY = lastY;
          }
          if (currentY - anchorY >= MOBILE_HIDE_DOWN_DELTA) {
            mobileRevealed = false;
          }
        } else if (delta < 0) {
          if (direction !== 'up') {
            direction = 'up';
            anchorY = lastY;
          }
          if (anchorY - currentY >= MOBILE_REVEAL_UP_DELTA) {
            mobileRevealed = true;
          }
        }

        if (compactMedia.matches) {
          // 手机端单列阅读时，向下浏览隐藏按钮避免遮挡正文；回滚或到达页底留白区再显示。
          const remaining = maxScroll - currentY;
          shouldShow = mobileRevealed || remaining <= MOBILE_BOTTOM_THRESHOLD;
        } else {
          shouldShow = true;
        }
      }

      lastY = currentY;

      if (visibleRef.current === shouldShow) {
        return;
      }

      visibleRef.current = shouldShow;
      setShowScrollTop(shouldShow);
    };

    const scheduleUpdate = () => {
      if (frameRef.current !== null) {
        return;
      }

      frameRef.current = window.requestAnimationFrame(updateVisibility);
    };

    const observer = new ResizeObserver(scheduleUpdate);
    observer.observe(document.body);
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate);
    compactMedia.addEventListener('change', scheduleUpdate);
    updateVisibility();

    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      compactMedia.removeEventListener('change', scheduleUpdate);

      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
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
      title="Back to top"
      aria-label={label}
      aria-hidden={!isAccessible}
      tabIndex={isAccessible ? 0 : -1}
    >
      <ArrowUp className="size-5" aria-hidden="true" />
    </Button>
  );
}
