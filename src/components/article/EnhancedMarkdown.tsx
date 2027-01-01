"use client";

import { useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import { applyFeedbackState, renderCopyIconStackHtml } from '@/lib/utils/feedback-state';
import { getCodeBlockLabels, type CodeBlockLabels } from '@/lib/content/code-labels';
import { copyText } from '@/lib/utils/clipboard';
import { enhanceImages } from '@/lib/utils/image-lightbox';

const MathStyles = dynamic(() => import('./MathStyles'));

interface EnhancedMarkdownProps {
  htmlContent: string;
  hasMath: boolean;
  locale?: string;
}

const NARROW_MEDIA_QUERY = '(max-width: 480px)';
const COMPACT_MEDIA_QUERY = '(max-width: 768px)';
const DESKTOP_FOLD_SOURCE_LINES = 30;
const NARROW_FOLD_VISUAL_LINES = 30;

const ICONS = {
  copyStack: renderCopyIconStackHtml({ idle: 1.95, success: 2.4, failed: 2.1 }),
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  wrap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M3 12h15a3 3 0 1 1 0 6h-4"/><path d="m16 16-2 2 2 2"/><path d="M3 18h7"/></svg>',
};

function setCopyButtonState(button: HTMLButtonElement, state: 'idle' | 'copied' | 'failed', labels: CodeBlockLabels) {
  button.classList.toggle('is-copied', state === 'copied');
  button.classList.toggle('is-failed', state === 'failed');
  applyFeedbackState(button, state === 'copied' ? 'success' : state === 'failed' ? 'failed' : 'idle', 'ghost');
  const title = state === 'copied' ? labels.copiedTitle : state === 'failed' ? labels.copyFailedTitle : labels.copyTitle;
  button.title = title;
  button.setAttribute(
    'aria-label',
    state === 'copied' ? labels.copiedAria : state === 'failed' ? labels.copyFailedAria : labels.copyAria,
  );
}

function createDynamicExpandFooter(preId: string, expandText: string) {
  const footer = document.createElement('div');
  footer.className = 'code-block-footer';
  footer.setAttribute('data-code-chrome', '');

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'code-block-expand-button';
  if (preId) button.setAttribute('aria-controls', preId);
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-label', expandText);

  const icon = document.createElement('span');
  icon.className = 'cb-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = ICONS.chevron;

  const label = document.createElement('span');
  label.className = 'cb-label';
  label.textContent = expandText;

  button.append(icon, label);
  footer.append(button);
  return { footer, button };
}

type CodeBlockController = {
  needsNaturalMeasure: () => boolean;
  prepareNaturalMeasure: () => boolean;
  finishNaturalMeasure: (wasWrapped: boolean) => void;
  applyAutoWrap: () => void;
  syncFoldAndOverflow: () => void;
  invalidateWidth: () => void;
  dispose: () => void;
};

function enhanceCodeBlock(
  block: HTMLElement,
  labels: CodeBlockLabels,
  narrowMedia: MediaQueryList,
  compactMedia: MediaQueryList,
): CodeBlockController | null {
  const windowEl = block.querySelector<HTMLElement>('.code-window');
  const body = block.querySelector<HTMLElement>('.code-body');
  const pre = block.querySelector('pre');
  const code = pre?.querySelector('code');
  const copy = block.querySelector<HTMLButtonElement>('.code-block-copy-button');
  const wrap = block.querySelector<HTMLButtonElement>('.code-block-wrap-button');
  const status = block.querySelector<HTMLElement>('[role="status"]');
  if (!windowEl || !body || !pre || !code || !copy || !status) return null;

  const isCompact = block.classList.contains('is-compact');
  const codeKind = block.dataset.codeKind ?? 'plain';
  const sourceLineCount = Number(block.dataset.lineCount) || 0;
  const expandText = sourceLineCount > 0 ? labels.expandLines(sourceLineCount) : labels.expand;

  let disposed = false;
  let timer = 0;
  let userWrapChoice: boolean | null = null;
  let userExpanded = block.classList.contains('is-expanded');
  let expand = block.querySelector<HTMLButtonElement>('.code-block-expand-button');
  let dynamicFooter: HTMLDivElement | null = null;
  // 缓存不折行时的真实自然宽度（按窄屏行号槽变化或字体加载后失效重测），避免换行循环与重复重排。
  let cachedNaturalWidth: number | null = null;
  let measuredAtNarrow: boolean | null = null;

  const copyIconEl = copy.querySelector('.cb-icon');
  if (copyIconEl && !copyIconEl.querySelector('.feedback-icon-stack')) {
    copyIconEl.innerHTML = ICONS.copyStack;
  }

  const resetCopy = () => {
    setCopyButtonState(copy, 'idle', labels);
    status.textContent = '';
  };
  resetCopy();
  copy.disabled = false;
  copy.onclick = async () => {
    if (copy.hasAttribute('aria-busy')) return;
    window.clearTimeout(timer);
    resetCopy();
    copy.setAttribute('aria-busy', 'true');
    const result = await copyText(code.textContent ?? '');
    if (disposed) return;
    copy.removeAttribute('aria-busy');
    setCopyButtonState(copy, result === 'text' ? 'copied' : 'failed', labels);
    status.textContent = result === 'text' ? labels.copiedAria : labels.copyFailedAria;
    timer = window.setTimeout(resetCopy, 2000);
  };

  const syncOverflow = () => {
    if (disposed) return;
    const hasMoreRight =
      pre.scrollWidth > pre.clientWidth + 1 &&
      pre.scrollLeft + pre.clientWidth < pre.scrollWidth - 2;
    if (hasMoreRight) body.setAttribute('data-overflow-right', 'true');
    else body.removeAttribute('data-overflow-right');
  };

  const syncExpandButton = () => {
    if (!expand) return;
    const icon = expand.querySelector('.cb-icon');
    const label = expand.querySelector('.cb-label');
    if (icon && !icon.innerHTML) icon.innerHTML = ICONS.chevron;
    if (label) label.textContent = userExpanded ? labels.collapse : expandText;
    expand.setAttribute('aria-expanded', String(userExpanded));
    expand.setAttribute('aria-label', userExpanded ? labels.collapseAria : expandText);
  };

  const attachExpandHandler = (button: HTMLButtonElement) => {
    button.disabled = false;
    button.onclick = event => {
      userExpanded = !userExpanded;
      block.classList.toggle('is-expanded', userExpanded);
      syncExpandButton();
      syncOverflow();
      if (userExpanded && event.detail === 0) {
        pre.focus({ preventScroll: true });
      }
      if (!userExpanded) {
        if (pre.scrollTop !== 0) pre.scrollTop = 0;
        const rect = button.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > window.innerHeight) {
          button.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        }
      }
    };
  };

  if (expand) {
    attachExpandHandler(expand);
    syncExpandButton();
  }

  const syncCollapsible = () => {
    if (disposed || isCompact) return;
    const cs = getComputedStyle(pre);
    const lineHeight = parseFloat(cs.lineHeight) || 24;
    // 直接测量 code 的自然高度并四舍五入，消除 Firefox 等引擎在 30.000042 处的亚像素浮点误判。
    const codeHeight = code.getBoundingClientRect().height;
    const visualLines = Math.max(0, Math.round(codeHeight / lineHeight));
    const shouldCollapse = narrowMedia.matches
      ? sourceLineCount > DESKTOP_FOLD_SOURCE_LINES || visualLines > NARROW_FOLD_VISUAL_LINES
      : sourceLineCount > DESKTOP_FOLD_SOURCE_LINES;

    if (shouldCollapse && !expand) {
      const created = createDynamicExpandFooter(pre.id, expandText);
      dynamicFooter = created.footer;
      expand = created.button;
      windowEl.append(dynamicFooter);
      attachExpandHandler(expand);
    }

    block.classList.toggle('is-collapsible', shouldCollapse);
    block.classList.toggle('is-expanded', shouldCollapse && userExpanded);
    if (shouldCollapse && !userExpanded && pre.scrollTop !== 0) {
      pre.scrollTop = 0;
    }
    if (expand) {
      expand.disabled = !shouldCollapse;
      if (shouldCollapse) syncExpandButton();
    }
  };

  const needsNaturalMeasure = () =>
    !disposed
    && !isCompact
    && codeKind === 'code'
    && userWrapChoice === null
    && !narrowMedia.matches
    && compactMedia.matches
    && (cachedNaturalWidth === null || measuredAtNarrow !== narrowMedia.matches);

  const prepareNaturalMeasure = () => {
    const wasWrapped = block.classList.contains('is-wrapped');
    if (wasWrapped) block.classList.remove('is-wrapped');
    return wasWrapped;
  };

  const finishNaturalMeasure = (wasWrapped: boolean) => {
    cachedNaturalWidth = pre.scrollWidth;
    measuredAtNarrow = narrowMedia.matches;
    if (wasWrapped) block.classList.add('is-wrapped');
  };

  const defaultWrapped = () => {
    if (isCompact || codeKind !== 'code') return false;
    if (narrowMedia.matches) return true;
    // 481–768px 按不折行自然宽度与当前可用宽度判定：放不下的教学代码自动换行，放得下保持原行。
    if (compactMedia.matches) {
      if (cachedNaturalWidth === null || measuredAtNarrow !== narrowMedia.matches) {
        const wasWrapped = prepareNaturalMeasure();
        finishNaturalMeasure(wasWrapped);
      }
      return (cachedNaturalWidth ?? 0) > pre.clientWidth + 1;
    }
    return false;
  };

  const applyWrap = (wrapped: boolean) => {
    block.classList.toggle('is-wrapped', wrapped);
    if (wrap) {
      wrap.setAttribute('aria-pressed', String(wrapped));
      wrap.title = wrapped ? labels.unwrapTitle : labels.wrapTitle;
    }
  };

  if (wrap) {
    const icon = wrap.querySelector('.cb-icon');
    if (icon) icon.innerHTML = ICONS.wrap;
    wrap.disabled = false;
    wrap.onclick = () => {
      userWrapChoice = !block.classList.contains('is-wrapped');
      applyWrap(userWrapChoice);
      syncCollapsible();
      syncOverflow();
    };
  }

  block.classList.add('is-ready');
  pre.addEventListener('scroll', syncOverflow, { passive: true });

  return {
    needsNaturalMeasure,
    prepareNaturalMeasure,
    finishNaturalMeasure,
    applyAutoWrap: () => {
      if (disposed || userWrapChoice !== null) return;
      applyWrap(defaultWrapped());
    },
    syncFoldAndOverflow: () => {
      if (disposed) return;
      syncCollapsible();
      syncOverflow();
    },
    invalidateWidth: () => {
      cachedNaturalWidth = null;
    },
    dispose: () => {
      disposed = true;
      window.clearTimeout(timer);
      pre.removeEventListener('scroll', syncOverflow);
      body.removeAttribute('data-overflow-right');
      copy.onclick = null;
      copy.disabled = true;
      copy.removeAttribute('aria-busy');
      copy.classList.remove('is-copied', 'is-failed');
      applyFeedbackState(copy, 'idle', 'ghost');
      status.textContent = '';
      if (wrap) {
        wrap.onclick = null;
        wrap.disabled = true;
        wrap.setAttribute('aria-pressed', 'false');
      }
      if (expand) {
        expand.onclick = null;
        expand.disabled = true;
      }
      if (dynamicFooter) {
        dynamicFooter.remove();
        dynamicFooter = null;
      }
      block.classList.remove('is-ready', 'is-wrapped', 'is-collapsible', 'is-expanded');
    },
  };
}

function observeFormulas(content: HTMLElement, locale: string) {
  const displays = content.querySelectorAll<HTMLElement>('.katex-display');
  if (!displays.length) return;
  const regionLabel = locale.startsWith('zh') ? '可横向滚动的公式' : 'Scrollable formula';
  const observer = new ResizeObserver(entries => {
    const changed = new Set<HTMLElement>();
    for (const entry of entries) {
      const display = entry.target.closest<HTMLElement>('.katex-display');
      if (display) changed.add(display);
    }
    for (const display of changed) {
      if (display.scrollWidth > display.clientWidth) {
        display.tabIndex = 0;
        display.setAttribute('role', 'region');
        display.setAttribute('aria-label', regionLabel);
      } else {
        display.removeAttribute('tabindex');
        display.removeAttribute('role');
        display.removeAttribute('aria-label');
      }
    }
  });
  for (const display of displays) {
    observer.observe(display);
    // 公式字体加载后，内部宽度可能变化而滚动区保持原宽。
    if (display.firstElementChild) observer.observe(display.firstElementChild);
  }
  return () => observer.disconnect();
}

// 部分 WebKit 可聚焦溢出区域，但方向键不滚动。仅在对应轴允许滚动且仍有余量时接管方向键，避免折叠预览截获页面上下滚动。
function scrollContent(event: KeyboardEvent) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || event.isComposing || event.keyCode === 229) return;
  const box = event.target;
  if (!(box instanceof HTMLElement) || box !== document.activeElement
    || !box.matches('.code-container, .katex-display, .markdown-table-scroll')) return;
  const x = event.key === 'ArrowRight' ? 40 : event.key === 'ArrowLeft' ? -40 : 0;
  const y = event.key === 'ArrowDown' ? 40 : event.key === 'ArrowUp' ? -40 : 0;
  if (!x && !y) return;
  const style = getComputedStyle(box);
  const allowX = x !== 0 && (style.overflowX === 'auto' || style.overflowX === 'scroll');
  const allowY = y !== 0 && (style.overflowY === 'auto' || style.overflowY === 'scroll');
  if (y !== 0 && !allowY && box.matches('.code-container')) {
    // WebKit 在焦点位于 overflow-y: hidden 的代码块上时不会把 ↑/↓ 透传给页面，显式交还页面纵向滚动。
    const doc = document.documentElement;
    const canScrollPageY = y > 0
      ? window.scrollY + window.innerHeight < doc.scrollHeight - 1
      : window.scrollY > 0;
    if (canScrollPageY) {
      event.preventDefault();
      window.scrollBy({ top: y, behavior: 'instant' });
    }
    return;
  }
  const canScrollX = allowX && (x > 0 ? box.scrollLeft + box.clientWidth < box.scrollWidth - 1 : box.scrollLeft > 0);
  const canScrollY = allowY && (y > 0 ? box.scrollTop + box.clientHeight < box.scrollHeight - 1 : box.scrollTop > 0);
  if (!canScrollX && !canScrollY) return;
  event.preventDefault();
  box.scrollBy({ left: canScrollX ? x : 0, top: canScrollY ? y : 0, behavior: 'instant' });
}

export default function EnhancedMarkdown({ htmlContent, hasMath, locale = 'en' }: EnhancedMarkdownProps) {
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const labels = getCodeBlockLabels(locale);
    const narrowMedia = window.matchMedia(NARROW_MEDIA_QUERY);
    const compactMedia = window.matchMedia(COMPACT_MEDIA_QUERY);
    const controllers = [...content.querySelectorAll<HTMLElement>('.code-block')]
      .map(block => enhanceCodeBlock(block, labels, narrowMedia, compactMedia))
      .filter((ctrl): ctrl is CodeBlockController => ctrl !== null);

    let lastContentWidth = content.clientWidth;

    // 单轮批量读写所有代码块，避免多块各自同步重排引发 Firefox 滚动锚点告警或 WebKit ResizeObserver 环路。
    const syncAllBlocks = (invalidateCache: boolean) => {
      lastContentWidth = content.clientWidth;
      if (invalidateCache) {
        for (const ctrl of controllers) ctrl.invalidateWidth();
      }
      const pending = controllers
        .filter(ctrl => ctrl.needsNaturalMeasure())
        .map(ctrl => ({ ctrl, wasWrapped: ctrl.prepareNaturalMeasure() }));
      for (const item of pending) {
        item.ctrl.finishNaturalMeasure(item.wasWrapped);
      }
      for (const ctrl of controllers) ctrl.applyAutoWrap();
      for (const ctrl of controllers) ctrl.syncFoldAndOverflow();
    };

    syncAllBlocks(false);

    let disposed = false;
    let rafId = 0;
    let pendingInvalidate = false;
    const scheduleSync = (invalidate: boolean) => {
      if (invalidate) pendingInvalidate = true;
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        if (disposed) return;
        const shouldInvalidate = pendingInvalidate;
        pendingInvalidate = false;
        syncAllBlocks(shouldInvalidate);
      });
    };

    const widthObserver = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry) return;
      const nextWidth = Math.round(entry.contentRect.width);
      if (nextWidth === lastContentWidth) return;
      lastContentWidth = nextWidth;
      scheduleSync(false);
    });
    widthObserver.observe(content);

    const onNarrowChange = () => scheduleSync(true);
    const onCompactChange = () => scheduleSync(false);
    narrowMedia.addEventListener('change', onNarrowChange);
    compactMedia.addEventListener('change', onCompactChange);
    void document.fonts?.ready.then(() => {
      if (!disposed) scheduleSync(true);
    });

    const cleanupLightbox = enhanceImages(content, locale);
    const cleanupFormulas = observeFormulas(content, locale);
    content.addEventListener('keydown', scrollContent);
    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      widthObserver.disconnect();
      narrowMedia.removeEventListener('change', onNarrowChange);
      compactMedia.removeEventListener('change', onCompactChange);
      content.removeEventListener('keydown', scrollContent);
      cleanupFormulas?.();
      controllers.forEach(ctrl => ctrl.dispose());
      cleanupLightbox();
    };
  }, [htmlContent, locale]);

  return (
    <>
      {hasMath && <MathStyles />}
      <div ref={contentRef} data-slot="markdown-body" className="markdown-body" dangerouslySetInnerHTML={{ __html: htmlContent }} />
    </>
  );
}
