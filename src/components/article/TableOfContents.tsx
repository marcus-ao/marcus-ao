'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { ChevronRight } from 'lucide-react';
import type { TocItem } from '@/lib/content/model';
import { cn } from '@/lib/utils/cn';

type TableOfContentsProps = {
  ariaLabel: string;
  items: TocItem[];
  title: string;
};

type TableOfContentsContextValue = {
  ariaLabel: string;
  items: TocItem[];
  title: string;
  activeId: string;
  minDepth: number;
  handleSelect: (event: MouseEvent<HTMLAnchorElement>, id: string) => void;
};

const TableOfContentsContext = createContext<TableOfContentsContextValue | null>(null);

// 标题越过视口上方这条线后，高亮对应目录项。
const ACTIVE_LINE_OFFSET = 110;
const SMOOTH_SCROLL_IDLE_MS = 180;
const SMOOTH_SCROLL_MAX_MS = 2500;

// 章节留白放在 li 上；层级缩进统一写在 a 自身，确保左侧激活指示条始终贴合固定轨道。
const depthItemClasses: Record<number, string> = {
  2: 'mt-2.5 first:mt-0 mb-[0.06rem]',
  3: 'mt-0.5 mb-[0.05rem]',
  4: 'mb-[0.04rem]',
  5: 'mb-[0.04rem]',
  6: 'mb-[0.04rem]',
};

// H2–H5/H6 字号依次为 14 / 13.5 / 13 / 12.5px，相对缩进 0 / 10 / 20 / 30px（叠加 14px 轨道留白）；
// 全层级保留完整对比度前景色（不使用降低不透明度的 muted-foreground），确保亮暗模式均满足 WCAG AA。
const depthLinkClasses: Record<number, string> = {
  2: 'pl-[14px] text-[14px] leading-[1.42] font-semibold text-foreground',
  3: 'pl-[24px] text-[13.5px] leading-[1.42] font-medium text-foreground/82',
  4: 'pl-[34px] text-[13px] leading-[1.42] font-normal text-muted-foreground',
  5: 'pl-[44px] text-[12.5px] leading-[1.42] font-normal text-muted-foreground',
  6: 'pl-[44px] text-[12.5px] leading-[1.42] font-normal text-muted-foreground',
};

function getScrollMarginTop(element: HTMLElement) {
  const value = Number.parseFloat(window.getComputedStyle(element).scrollMarginTop);

  return Number.isFinite(value) ? value : 0;
}

function scrollToHeading(element: HTMLElement, behavior: ScrollBehavior) {
  for (let parent = element.closest('details'); parent; parent = parent.parentElement?.closest('details') ?? null) {
    parent.open = true;
  }
  element.focus({ preventScroll: true });
  const top = element.getBoundingClientRect().top + window.scrollY - getScrollMarginTop(element);

  window.scrollTo({
    top: Math.max(0, top),
    behavior,
  });
  return top + window.innerHeight >= document.documentElement.scrollHeight - 2;
}

function getDecodedHashId() {
  const hash = window.location.hash.slice(1);
  if (!hash) return '';

  try {
    return decodeURIComponent(hash);
  } catch {
    return hash;
  }
}

function getHeadingElements(ids: string[]) {
  return ids
    .map(id => document.getElementById(id))
    .filter((el): el is HTMLElement => Boolean(el?.getClientRects().length));
}

function getScrollableTocRegion(container: HTMLElement) {
  const list = container.querySelector<HTMLElement>('.toc-list');

  return list && list.scrollHeight > list.clientHeight ? list : container;
}

function keepActiveLinkVisible(container: HTMLElement | null) {
  const activeLink = container?.querySelector<HTMLAnchorElement>('a[aria-current="location"]');
  if (!container || !activeLink?.getClientRects().length) return;

  const scrollRegion = getScrollableTocRegion(container);
  const containerRect = scrollRegion.getBoundingClientRect();
  const linkRect = activeLink.getBoundingClientRect();
  const padding = 12;

  if (linkRect.top < containerRect.top + padding) {
    scrollRegion.scrollTop -= containerRect.top + padding - linkRect.top;
  } else if (linkRect.bottom > containerRect.bottom - padding) {
    scrollRegion.scrollTop += linkRect.bottom - containerRect.bottom + padding;
  }
}

function TocLinkList({ mobile = false }: { mobile?: boolean }) {
  const ctx = useContext(TableOfContentsContext);
  if (!ctx || ctx.items.length === 0) return null;
  const { items, minDepth, activeId, handleSelect } = ctx;

  return (
    <ol
      data-slot="toc-list"
      className={cn(
        'toc-list m-0 list-none p-0',
        mobile && 'mt-3 max-h-[min(52vh,420px)] overflow-auto border-l border-border',
      )}
    >
      {items.map(item => {
        const displayDepth = Math.min(6, Math.max(2, item.depth - minDepth + 2));
        const isActive = activeId === item.id;

        return (
          <li
            key={item.id}
            className={depthItemClasses[displayDepth]}
          >
            <a
              href={`#${encodeURIComponent(item.id)}`}
              aria-current={isActive ? 'location' : undefined}
              onClick={event => handleSelect(event, item.id)}
              className={cn(
                'relative block py-[0.24rem] pr-2 text-inherit no-underline wrap-anywhere transition-colors duration-200 ease-[var(--ease-standard)] hover:text-primary focus-visible:text-primary',
                depthLinkClasses[displayDepth],
                isActive && 'text-primary',
              )}
            >
              {item.text}
            </a>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * 桌面与移动端目录共享唯一一份高亮状态、滚动监听与锚点同步逻辑，避免双实例重复注册。
 */
export function TableOfContentsProvider({
  ariaLabel,
  items,
  title,
  children,
}: TableOfContentsProps & { children: ReactNode }) {
  const ids = useMemo(() => items.map(item => item.id), [items]);
  const minDepth = useMemo(() => {
    if (items.length === 0) return 2;
    return Math.min(...items.map(item => item.depth));
  }, [items]);
  const [activeId, setActiveId] = useState('');
  const endTargetRef = useRef('');
  const settleTimerRef = useRef<number | null>(null);
  const settleMaxTimerRef = useRef<number | null>(null);
  const settlePreferredRef = useRef<string | undefined>(undefined);
  const handledPopstateUrlRef = useRef<string | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const syncFrameRef = useRef<number | null>(null);

  const commitActiveId = useCallback((id: string) => {
    setActiveId(current => (current === id ? current : id));
  }, []);

  const computeActiveId = useCallback(
    (preferredId?: string) => {
      const headings = getHeadingElements(ids);
      const reachedBottom =
        window.innerHeight + Math.ceil(window.scrollY) >=
        document.documentElement.scrollHeight - 2;
      if (!reachedBottom || !headings.some(heading => heading.id === endTargetRef.current)) {
        endTargetRef.current = '';
      }
      if (headings.length === 0) return '';

      if (preferredId) {
        const preferredHeading = document.getElementById(preferredId);
        const preferredRect = preferredHeading?.getBoundingClientRect();
        if (
          preferredRect &&
          preferredRect.bottom > 0 &&
          preferredRect.top < window.innerHeight
        ) {
          return preferredId;
        }
      }

      const firstHeading = headings[0];
      if (!firstHeading) return '';
      let currentId = firstHeading.id;
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top <= ACTIVE_LINE_OFFSET) {
          currentId = heading.id;
        } else {
          break;
        }
      }

      // 若多个短章节共用同一滚动终点，保留主动跳转的目标。离开页尾后恢复自然滚动判断。
      if (reachedBottom) {
        if (endTargetRef.current) return endTargetRef.current;
        const lastVisibleHeading = [...headings]
          .reverse()
          .find(heading => heading.getBoundingClientRect().top < window.innerHeight);

        return lastVisibleHeading?.id || (headings.at(-1)?.id ?? currentId);
      }

      return currentId;
    },
    [ids],
  );

  const updateActiveId = useCallback(
    (options?: { force?: boolean; preferredId?: string }) => {
      if (!options?.force && settleTimerRef.current !== null) return;

      commitActiveId(computeActiveId(options?.preferredId));
    },
    [commitActiveId, computeActiveId],
  );

  const scheduleForcedActiveIdUpdate = useCallback(
    (preferredId?: string) => {
      if (syncFrameRef.current) {
        window.cancelAnimationFrame(syncFrameRef.current);
      }

      syncFrameRef.current = window.requestAnimationFrame(() => {
        syncFrameRef.current = null;
        updateActiveId({ force: true, preferredId });
      });
    },
    [updateActiveId],
  );

  const clearSettle = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (settleMaxTimerRef.current !== null) {
      window.clearTimeout(settleMaxTimerRef.current);
      settleMaxTimerRef.current = null;
    }
    settlePreferredRef.current = undefined;
  }, []);

  const finishSettle = useCallback(() => {
    const preferredId = settlePreferredRef.current;
    clearSettle();
    updateActiveId({ force: true, preferredId });
  }, [clearSettle, updateActiveId]);

  const scheduleHeadingScroll = useCallback(
    (id: string, behavior: ScrollBehavior, onScrolled?: () => void) => {
      if (scrollFrameRef.current) {
        window.cancelAnimationFrame(scrollFrameRef.current);
      }

      scrollFrameRef.current = window.requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        const target = document.getElementById(id);
        if (target) {
          endTargetRef.current = scrollToHeading(target, behavior) ? id : '';
        }
        onScrolled?.();
      });
    },
    [],
  );

  useEffect(() => {
    if (ids.length === 0) return;

    let frame = 0;
    const onScroll = () => {
      // 平滑滚动仍在进行时顺延停稳计时，避免长文章超过固定窗口后提前清空底部锚点目标。
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = window.setTimeout(finishSettle, SMOOTH_SCROLL_IDLE_MS);
        return;
      }
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        updateActiveId();
      });
    };

    const onScrollEnd = () => {
      if (settleTimerRef.current !== null) finishSettle();
    };

    const onManualInput = () => {
      if (settleTimerRef.current !== null) clearSettle();
    };

    const syncActiveFromLocation = () => {
      clearSettle();
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
      const nextHashId = getDecodedHashId();
      endTargetRef.current = '';
      if (!ids.includes(nextHashId)) {
        scheduleForcedActiveIdUpdate();
        return;
      }

      scheduleHeadingScroll(nextHashId, 'instant', () => {
        updateActiveId({ force: true, preferredId: nextHashId });
      });
    };

    const onPopState = () => {
      // 历史导航跨越锚点时会先派发 popstate，再异步入队同 URL 的 hashchange；
      // 记录本次已处理的完整地址，避免迟到的 hashchange 重复触发定位并把已滚动页面拽回旧锚点。
      handledPopstateUrlRef.current = window.location.href;
      syncActiveFromLocation();
    };

    const onHashChange = (event: HashChangeEvent) => {
      if (event.newURL && event.newURL !== window.location.href) return;
      if (
        handledPopstateUrlRef.current !== null &&
        handledPopstateUrlRef.current === window.location.href
      ) {
        handledPopstateUrlRef.current = null;
        return;
      }
      handledPopstateUrlRef.current = null;
      syncActiveFromLocation();
    };

    syncActiveFromLocation();
    const initial = getDecodedHashId();
    const interaction = new AbortController();
    if (ids.includes(initial)) {
      // 字体可能晚于片段定位。用户已经开始操作时，不能把他拉回旧位置。
      for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'popstate', 'hashchange']) {
        window.addEventListener(event, () => interaction.abort(), {
          passive: true,
          signal: interaction.signal,
        });
      }
      void document.fonts.ready.then(() => {
        if (!interaction.signal.aborted && initial === getDecodedHashId()) {
          syncActiveFromLocation();
        }
        interaction.abort();
      });
    }
    const observer = new ResizeObserver(onScroll);
    const article = document.querySelector('[data-slot="article-content"], .article-content');
    if (article) observer.observe(article);
    const mobileToc = document.querySelector('[data-slot="toc-mobile"]');
    if (mobileToc) observer.observe(mobileToc);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scrollend', onScrollEnd, { passive: true });
    window.addEventListener('wheel', onManualInput, { passive: true });
    window.addEventListener('touchstart', onManualInput, { passive: true });
    window.addEventListener('resize', onScroll);
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('popstate', onPopState);

    return () => {
      observer.disconnect();
      interaction.abort();
      if (frame) window.cancelAnimationFrame(frame);
      if (syncFrameRef.current) {
        window.cancelAnimationFrame(syncFrameRef.current);
        syncFrameRef.current = null;
      }
      if (scrollFrameRef.current) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
      clearSettle();
      handledPopstateUrlRef.current = null;
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('scrollend', onScrollEnd);
      window.removeEventListener('wheel', onManualInput);
      window.removeEventListener('touchstart', onManualInput);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('popstate', onPopState);
    };
  }, [clearSettle, finishSettle, ids, scheduleForcedActiveIdUpdate, scheduleHeadingScroll, updateActiveId]);

  const handleSelect = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, id: string) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }

      const target = document.getElementById(id);
      if (!target) return;
      event.preventDefault();
      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      commitActiveId(id);
      clearSettle();
      handledPopstateUrlRef.current = null;

      if (getDecodedHashId() !== id) {
        window.history.pushState(null, '', '#' + encodeURIComponent(id));
      }

      // 移动端先收起折叠目录，再在下一帧测量并滚动至目标标题，防止折叠高度变化导致定位偏移。
      const mobileToc = event.currentTarget.closest<HTMLDetailsElement>('[data-slot="toc-mobile"]');
      if (mobileToc?.open) {
        mobileToc.open = false;
      }

      // 减弱动效时在 rAF 完成瞬时滚动后再同步高亮，避免 setTimeout(0) 抢跑导致闪烁；
      // 平滑滚动则按 scrollend / 滚动停稳防抖收尾，兼容超长文章滚动耗时。
      if (prefersReducedMotion) {
        scheduleHeadingScroll(id, 'instant', () => {
          updateActiveId({ force: true, preferredId: id });
        });
        return;
      }

      settlePreferredRef.current = id;
      scheduleHeadingScroll(id, 'smooth', () => {
        settleTimerRef.current = window.setTimeout(finishSettle, SMOOTH_SCROLL_IDLE_MS);
        settleMaxTimerRef.current = window.setTimeout(finishSettle, SMOOTH_SCROLL_MAX_MS);
      });
    },
    [clearSettle, commitActiveId, finishSettle, scheduleHeadingScroll, updateActiveId],
  );

  const value = useMemo<TableOfContentsContextValue>(
    () => ({
      ariaLabel,
      items,
      title,
      activeId,
      minDepth,
      handleSelect,
    }),
    [activeId, ariaLabel, handleSelect, items, minDepth, title],
  );

  return (
    <TableOfContentsContext.Provider value={value}>
      {children}
    </TableOfContentsContext.Provider>
  );
}

export function DesktopTableOfContents() {
  const ctx = useContext(TableOfContentsContext);
  const containerRef = useRef<HTMLElement>(null);
  const activeId = ctx?.activeId ?? '';

  useEffect(() => {
    keepActiveLinkVisible(containerRef.current);
  }, [activeId]);

  if (!ctx || ctx.items.length === 0) return null;

  return (
    <aside
      ref={containerRef}
      data-slot="toc-desktop"
      className="col-start-2 row-start-1 sticky top-8 self-start max-h-[calc(100vh-4rem)] overflow-auto border-l border-border bg-transparent py-[0.15rem] pl-0 text-muted-foreground [scrollbar-width:thin] [scrollbar-color:var(--border)_transparent] toc-stacked:hidden"
      aria-label={ctx.ariaLabel}
    >
      <p className="mt-0 mb-2.5 pl-[14px] text-[12px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
        {ctx.title}
      </p>
      <TocLinkList />
    </aside>
  );
}

export function MobileTableOfContents() {
  const ctx = useContext(TableOfContentsContext);
  const containerRef = useRef<HTMLDetailsElement>(null);
  const activeId = ctx?.activeId ?? '';

  useEffect(() => {
    keepActiveLinkVisible(containerRef.current);
  }, [activeId]);

  if (!ctx || ctx.items.length === 0) return null;

  return (
    <details
      ref={containerRef}
      data-slot="toc-mobile"
      className="group hidden toc-stacked:block mb-7 border-y border-border/80 bg-transparent py-3 text-foreground"
      aria-label={ctx.ariaLabel}
      onToggle={event => {
        if (event.currentTarget.open) keepActiveLinkVisible(event.currentTarget);
      }}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 font-sans text-[0.94rem] font-semibold leading-snug text-foreground transition-colors duration-200 ease-[var(--ease-standard)] hover:text-primary focus-visible:text-primary">
        <ChevronRight
          className="size-4 shrink-0 text-primary transition-transform duration-200 ease-[var(--ease-standard)] group-open:rotate-90"
          aria-hidden="true"
        />
        <span>{ctx.title}</span>
      </summary>
      <TocLinkList mobile />
    </details>
  );
}

export default function TableOfContents(props: TableOfContentsProps) {
  if (props.items.length === 0) return null;
  return (
    <TableOfContentsProvider {...props}>
      <DesktopTableOfContents />
      <MobileTableOfContents />
    </TableOfContentsProvider>
  );
}
