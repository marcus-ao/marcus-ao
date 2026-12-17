"use client";

import { useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import { getCodeBlockLabels, type CodeBlockLabels } from '@/lib/content/code-labels';
import { copyText } from '@/lib/utils/clipboard';
import { enhanceImages } from '@/lib/utils/image-lightbox';

const MathStyles = dynamic(() => import('./MathStyles'));

interface EnhancedMarkdownProps {
  htmlContent: string;
  hasMath: boolean;
  locale?: string;
}

const ICONS = {
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  cross: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
};

function setCopyButtonState(button: HTMLButtonElement, state: 'idle' | 'copied' | 'failed', labels: CodeBlockLabels) {
  button.classList.toggle('is-copied', state === 'copied');
  button.classList.toggle('is-failed', state === 'failed');
  const label = state === 'copied' ? labels.copied : state === 'failed' ? labels.copyFailed : labels.copy;
  const icon = state === 'copied' ? ICONS.check : state === 'failed' ? ICONS.cross : ICONS.copy;
  const labelEl = button.querySelector('.cb-label');
  const iconEl = button.querySelector('.cb-icon');
  if (labelEl) labelEl.textContent = label;
  if (iconEl) iconEl.innerHTML = icon;
  button.setAttribute(
    'aria-label',
    state === 'copied' ? labels.copiedAria : state === 'failed' ? labels.copyFailedAria : labels.copyAria,
  );
}

function enhanceCodeBlock(block: HTMLElement, labels: CodeBlockLabels) {
  const pre = block.querySelector('pre');
  const code = pre?.querySelector('code');
  const copy = block.querySelector<HTMLButtonElement>('.code-block-copy-button');
  const status = block.querySelector<HTMLElement>('[role="status"]');
  const expand = block.querySelector<HTMLButtonElement>('.code-block-expand-button');
  if (!pre || !code || !copy || !status) return;

  let disposed = false;
  let timer = 0;
  const reset = () => {
    setCopyButtonState(copy, 'idle', labels);
    status.textContent = '';
  };
  reset();
  copy.disabled = false;
  copy.onclick = async () => {
    if (copy.hasAttribute('aria-busy')) return;
    window.clearTimeout(timer);
    reset();
    copy.setAttribute('aria-busy', 'true');
    const result = await copyText(code.textContent ?? '');
    if (disposed) return;
    copy.removeAttribute('aria-busy');
    setCopyButtonState(copy, result === 'text' ? 'copied' : 'failed', labels);
    status.textContent = result === 'text' ? labels.copiedAria : labels.copyFailedAria;
    timer = window.setTimeout(reset, 2000);
  };

  if (expand) {
    const icon = expand.querySelector('.cb-icon');
    const label = expand.querySelector('.cb-label');
    if (icon) icon.innerHTML = ICONS.chevron;
    const syncExpand = (expanded: boolean) => {
      if (label) label.textContent = expanded ? labels.collapse : labels.expand;
      expand.setAttribute('aria-expanded', String(expanded));
      expand.setAttribute('aria-label', expanded ? labels.collapseAria : labels.expandAria);
    };
    syncExpand(block.classList.contains('is-expanded'));
    expand.disabled = false;
    expand.onclick = event => {
      const expanded = block.classList.toggle('is-expanded');
      syncExpand(expanded);
      if (expanded && event.detail === 0) pre.focus({ preventScroll: true });
      if (!expanded && expand.getBoundingClientRect().top < 0) {
        expand.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      }
    };
  }
  block.classList.add('is-ready');
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    copy.onclick = null;
    copy.disabled = true;
    copy.removeAttribute('aria-busy');
    copy.classList.remove('is-copied', 'is-failed');
    status.textContent = '';
    if (expand) {
      expand.onclick = null;
      expand.disabled = true;
    }
    block.classList.remove('is-ready');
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

// 部分 WebKit 可聚焦溢出区域，但方向键不滚动。只在已聚焦的滚动轴上接管普通方向键。
function scrollContent(event: KeyboardEvent) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || event.isComposing || event.keyCode === 229) return;
  const box = event.target;
  if (!(box instanceof HTMLElement) || box !== document.activeElement
    || !box.matches('.code-container, .katex-display, .markdown-table-scroll')) return;
  const x = event.key === 'ArrowRight' ? 40 : event.key === 'ArrowLeft' ? -40 : 0;
  const y = event.key === 'ArrowDown' ? 40 : event.key === 'ArrowUp' ? -40 : 0;
  const canScrollX = x && box.scrollWidth > box.clientWidth;
  const canScrollY = y > 0 ? box.scrollTop + box.clientHeight < box.scrollHeight - 1 : y < 0 && box.scrollTop > 0;
  if (!canScrollX && !canScrollY) return;
  event.preventDefault();
  box.scrollBy({ left: x, top: y, behavior: 'instant' });
}

export default function EnhancedMarkdown({ htmlContent, hasMath, locale = 'en' }: EnhancedMarkdownProps) {
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const labels = getCodeBlockLabels(locale);
    const cleanup = [...content.querySelectorAll<HTMLElement>('.code-block')].map(block => enhanceCodeBlock(block, labels));
    const cleanupLightbox = enhanceImages(content, locale);
    const cleanupFormulas = observeFormulas(content, locale);
    content.addEventListener('keydown', scrollContent);
    return () => {
      content.removeEventListener('keydown', scrollContent);
      cleanupFormulas?.();
      cleanup.forEach(dispose => dispose?.());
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
