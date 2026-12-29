'use client';

import { useEffect, useLayoutEffect } from 'react';
import { usePathname } from 'next/navigation';
import {
  computeRestoredScrollY,
  consumePendingListScrollRestore,
  getDocumentTop,
  isListPath,
  isPlainPrimaryClick,
  isSafeCardHref,
  saveListScrollSnapshot,
  type ListScrollSnapshot,
} from '@/lib/utils/list-scroll';

function findCardByHref(cardHref: string): HTMLAnchorElement | null {
  const cards = document.querySelectorAll<HTMLAnchorElement>('main a[data-slot="post-card"]');
  for (const card of cards) {
    if (card.getAttribute('href') === cardHref) {
      return card;
    }
  }
  return null;
}

function resolveTargetScrollY(snapshot: ListScrollSnapshot): number {
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const card = findCardByHref(snapshot.cardHref);
  const cardDocumentTop = card ? getDocumentTop(card) : null;
  return computeRestoredScrollY({
    snapshot,
    currentViewportWidth: window.innerWidth,
    maxScroll,
    cardDocumentTop,
  });
}

export default function ListScrollManager() {
  const pathname = usePathname() ?? '';

  // 监听列表页内点击文章卡片，记录离开时的精准滚动位与卡片视口偏移。
  useEffect(() => {
    if (!isListPath(pathname)) return;
    const main = document.getElementById('main-content');
    if (!main) return;

    const handleClick = (event: MouseEvent) => {
      if (!isPlainPrimaryClick(event)) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const card = target.closest<HTMLAnchorElement>('a[data-slot="post-card"]');
      if (!card || !main.contains(card)) return;

      const href = card.getAttribute('href');
      if (!href || !isSafeCardHref(href)) return;

      const scrollY = Math.max(0, window.scrollY);
      const cardTopOffset = getDocumentTop(card) - scrollY;
      saveListScrollSnapshot(pathname, {
        scrollY,
        cardHref: href,
        cardTopOffset,
        viewportWidth: window.innerWidth,
      });
    };

    main.addEventListener('click', handleClick);
    return () => main.removeEventListener('click', handleClick);
  }, [pathname]);

  // 仅在存在一次性返回意图且无 URL 锚点时，于首次绘制前同步定位（刷新时内存态自动为空，不劫持）。
  useLayoutEffect(() => {
    if (!isListPath(pathname)) return;
    const pending = consumePendingListScrollRestore(pathname);
    if (!pending) return;
    if (window.location.hash) return;

    let cancelled = false;
    let frame1 = 0;
    let frame2 = 0;
    let guardTimer = 0;
    let applying = false;

    const resolveY = () => (pending.mode === 'top' ? 0 : resolveTargetScrollY(pending.snapshot));

    const applyInstantScroll = () => {
      if (cancelled || applying) return;
      const targetY = resolveY();
      if (Math.abs(window.scrollY - targetY) > 1) {
        applying = true;
        window.scrollTo({ top: targetY, behavior: 'instant' });
        applying = false;
      }
    };

    const handleScrollGuard = () => {
      if (cancelled || applying) return;
      applyInstantScroll();
    };

    const cleanupGuard = () => {
      cancelled = true;
      if (frame1) window.cancelAnimationFrame(frame1);
      if (frame2) window.cancelAnimationFrame(frame2);
      if (guardTimer) window.clearTimeout(guardTimer);
      frame1 = 0;
      frame2 = 0;
      guardTimer = 0;
      window.removeEventListener('scroll', handleScrollGuard);
      window.removeEventListener('wheel', cleanupGuard);
      window.removeEventListener('touchstart', cleanupGuard);
      window.removeEventListener('pointerdown', cleanupGuard);
      window.removeEventListener('keydown', handleKeyDown);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'PageDown' ||
        event.key === 'PageUp' ||
        event.key === 'Home' ||
        event.key === 'End' ||
        event.key === ' '
      ) {
        cleanupGuard();
      }
    };

    applyInstantScroll();

    // 短窗口内兜底拦截上一页未结束的平滑滚动惯性或框架延迟滚顶；一旦用户主动滚动立即释放。
    window.addEventListener('scroll', handleScrollGuard, { passive: true });
    window.addEventListener('wheel', cleanupGuard, { passive: true, once: true });
    window.addEventListener('touchstart', cleanupGuard, { passive: true, once: true });
    window.addEventListener('pointerdown', cleanupGuard, { passive: true, once: true });
    window.addEventListener('keydown', handleKeyDown, { passive: true });

    frame1 = window.requestAnimationFrame(() => {
      frame1 = 0;
      applyInstantScroll();
      frame2 = window.requestAnimationFrame(() => {
        frame2 = 0;
        applyInstantScroll();
      });
    });
    guardTimer = window.setTimeout(cleanupGuard, 350);

    return cleanupGuard;
  }, [pathname]);

  return null;
}
