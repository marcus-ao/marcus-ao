import { copyImage, copyLink } from './clipboard';
import { applyFeedbackState } from './feedback-state';
import { fitView, gesture, initialView, zoomAt, type Point } from './image-view';
import { activateModal, hasOpenModal } from './modal-controller';

const icons = {
  minus: 'M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0M17 17l4 4M8 11h6',
  plus: 'M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0M17 17l4 4M8 11h6M11 8v6',
  reset: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  rotate: 'M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5',
  image: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1M3 16l5-5 4 4 3-3 6 6M16 7a1 1 0 1 0 0 2 1 1 0 1 0 0-2',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  open: 'M14 3h7v7M21 3 11 13M10 5H4v15h15v-6',
  download: 'M12 3v12m0 0 4-4m-4 4-4-4M5 18v3h14v-3',
  close: 'M18 6 6 18M6 6l12 12',
};

function labels(locale: string) {
  return locale.startsWith('zh') ? {
    title: '图片查看器', show: '打开图片查看器', minus: '缩小', plus: '放大', reset: '还原', rotate: '旋转',
    image: '复制图片', link: '复制图片链接', open: '新窗口打开原图', download: '下载图片', close: '关闭',
    pending: '复制中…', copied: '已复制图片', linked: '已复制链接', failed: '复制失败', unavailable: '图片无法加载',
  } : {
    title: 'Image viewer', show: 'Open image viewer', minus: 'Zoom out', plus: 'Zoom in', reset: 'Reset', rotate: 'Rotate',
    image: 'Copy image', link: 'Copy image link', open: 'Open original in a new tab', download: 'Download image', close: 'Close',
    pending: 'Copying…', copied: 'Image copied', linked: 'Link copied', failed: 'Copy failed', unavailable: 'Image unavailable',
  };
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string) {
  const item = document.createElement(tag);
  item.className = className;
  return item;
}

const modified = (event: MouseEvent | KeyboardEvent) => event.altKey || event.ctrlKey || event.metaKey;

function openViewer(trigger: HTMLAnchorElement, original: HTMLImageElement, locale: string, onClose: () => void) {
  const text = labels(locale);
  const dialog = element('dialog', 'image-lightbox');
  const stage = element('div', 'image-lightbox-stage');
  const image = element('img', 'image-lightbox-img');
  const toolbar = element('div', 'image-lightbox-toolbar');
  const status = element('div', 'image-lightbox-status');
  const source = trigger.href;
  const sourceUrl = new URL(source, window.location.href);
  const isCrossOrigin = sourceUrl.origin !== window.location.origin;
  dialog.lang = locale;
  dialog.tabIndex = -1;
  dialog.setAttribute('aria-label', text.title);
  dialog.setAttribute('aria-modal', 'true');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-atomic', 'true');
  image.alt = original.alt;
  image.draggable = false;
  stage.append(image);
  dialog.append(stage, status, toolbar);

  function control(icon: keyof typeof icons, action?: () => void) {
    const node = element(action ? 'button' : 'a', 'image-lightbox-btn');
    node.title = text[icon];
    node.setAttribute('aria-label', text[icon]);
    // 图标仅由上方固定路径组成。图片地址和替代文本始终通过 DOM 属性设置。
    node.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[icon]}"/></svg>`;
    if (node instanceof HTMLAnchorElement) {
      node.href = source;
      if (icon === 'download') node.download = '';
      else { node.target = '_blank'; node.rel = 'noopener noreferrer'; }
    } else {
      node.type = 'button';
      node.onclick = action ?? null;
    }
    toolbar.append(node);
    return node;
  }

  let view = initialView;
  let loaded = false;
  let unavailable = false;
  let pending = false;
  let resetTimer = 0;
  let disposed = false;
  const pointers = new Map<number, Point>();
  const observer = new ResizeObserver(() => apply(view));
  function apply(next: typeof view) {
    const { scale, ...fitted } = fitView(next, {
      width: stage.clientWidth, height: stage.clientHeight, imageWidth: image.offsetWidth, imageHeight: image.offsetHeight,
    });
    view = fitted;
    image.style.transform = `translate(${view.x}px, ${view.y}px) rotate(${view.angle}deg) scale(${scale})`;
    stage.classList.toggle('is-zoomed', view.zoom > 1);
    if (!pending && !resetTimer) {
      const state = unavailable ? text.unavailable : `${Math.round(view.zoom * 100)}% · ${view.angle}°`;
      if (status.textContent !== state) status.textContent = state;
    }
  }

  function zoom(amount: number, center = { x: 0, y: 0 }) {
    if (unavailable) return;
    apply(zoomAt(view, view.zoom + amount, center));
  }
  function rotate() {
    if (unavailable) return;
    apply({ ...initialView, angle: (view.angle + 90) % 360, zoom: view.zoom });
  }
  function close() {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    window.clearTimeout(resetTimer);
    pointers.clear();
    release();
    dialog.remove();
    onClose();
  }

  function clearFeedback() {
    window.clearTimeout(resetTimer);
    resetTimer = 0;
    for (const button of [imageButton, linkButton]) {
      button.classList.remove('is-success', 'is-failed');
      applyFeedbackState(button, 'idle', 'ghost');
    }
  }
  async function copy(kind: 'image' | 'link') {
    if (pending || (kind === 'image' && (!loaded || unavailable))) return;
    pending = true;
    clearFeedback();
    const button = kind === 'image' ? imageButton : linkButton;
    button.setAttribute('aria-busy', 'true');
    status.textContent = text.pending;
    const result = kind === 'image' ? await copyImage(image) : await copyLink(source);
    if (disposed) return;
    pending = false;
    button.removeAttribute('aria-busy');
    const failed = result === 'failed';
    button.classList.add(failed ? 'is-failed' : 'is-success');
    applyFeedbackState(button, failed ? 'failed' : 'success', 'ghost');
    status.textContent = result === 'image' ? text.copied : result === 'link' ? text.linked : text.failed;
    resetTimer = window.setTimeout(() => { clearFeedback(); apply(view); }, 2000);
  }

  async function downloadCrossOrigin() {
    try {
      const response = await fetch(source, { mode: 'cors' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      const rawName = sourceUrl.pathname.split('/').pop() ?? 'image';
      try {
        link.download = decodeURIComponent(rawName);
      } catch {
        link.download = rawName;
      }
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
    } catch {
      window.open(source, '_blank', 'noopener,noreferrer');
    }
  }

  control('minus', () => zoom(-0.5));
  control('plus', () => zoom(0.5));
  control('rotate', rotate);
  control('reset', () => apply(initialView));
  const imageButton = control('image', () => void copy('image'));
  const linkButton = control('link', () => void copy('link'));
  applyFeedbackState(imageButton, 'idle', 'ghost');
  applyFeedbackState(linkButton, 'idle', 'ghost');
  control('open');
  if (isCrossOrigin) control('download', () => void downloadCrossOrigin());
  else control('download');
  const closeButton = control('close', close);
  dialog.onkeydown = event => {
    if (modified(event) || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    switch (event.key.toLowerCase()) {
      case '+': case '=': zoom(0.5); break;
      case '-': zoom(-0.5); break;
      case '0': apply(initialView); break;
      case 'r': rotate(); break;
      case 'arrowleft': apply({ ...view, x: view.x + 60 }); break;
      case 'arrowright': apply({ ...view, x: view.x - 60 }); break;
      case 'arrowup': apply({ ...view, y: view.y + 60 }); break;
      case 'arrowdown': apply({ ...view, y: view.y - 60 }); break;
      default: return;
    }
    event.preventDefault();
  };

  function point(event: MouseEvent) {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
  }
  stage.addEventListener('wheel', event => {
    if (event.altKey || event.metaKey || !event.deltaY) return;
    event.preventDefault();
    // 桌面浏览器将触控板捏合映射为 ctrlKey + wheel；按 deltaY 幅度连续缩放，避免触控板轻滑跳变。
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight || 300 : 1;
    const pixels = event.deltaY * unit;
    const factor = event.ctrlKey ? 0.01 : 0.0025;
    const delta = Math.max(-0.5, Math.min(0.5, -pixels * factor));
    if (Math.abs(delta) < 0.005) return;
    zoom(delta, point(event));
  }, { passive: false });

  let tap: { point: Point; image: boolean } | undefined;
  let pinch: { view: typeof view; center: Point; distance: number } | undefined;
  stage.onpointerdown = event => {
    tap = undefined;
    if (event.button !== 0 || modified(event) || pointers.size >= 2) return;
    const pos = point(event);
    pointers.set(event.pointerId, pos);
    if (pointers.size === 1) tap = { point: pos, image: event.target === image };
    // 两指的移动事件分开到达，以第二指按下时的视图为准，防止在倍率边界累计偏差。
    else pinch = { view, ...gesture([...pointers.values()]) };
    if (event.isTrusted) stage.setPointerCapture(event.pointerId);
  };
  stage.onpointermove = event => {
    if (!pointers.has(event.pointerId)) return;
    const pos = point(event);
    if (tap && Math.hypot(pos.x - tap.point.x, pos.y - tap.point.y) <= 6) return;
    tap = undefined;
    const before = pinch ?? { view, ...gesture([...pointers.values()]) };
    pointers.set(event.pointerId, pos);
    const after = gesture([...pointers.values()]);
    const ratio = before.distance && after.distance ? after.distance / before.distance : 1;
    stage.classList.add('is-grabbing');
    apply(zoomAt(before.view, before.view.zoom * ratio, before.center, after.center));
  };
  const finish = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return;
    pinch = undefined;
    if (event.type !== 'pointerup') tap = undefined;
    if (!pointers.size) stage.classList.remove('is-grabbing');
  };
  stage.onpointerup = finish;
  stage.onpointercancel = finish;
  stage.onlostpointercapture = finish;
  stage.onclick = event => {
    if (!tap || modified(event) || pointers.size) return;
    const start = tap;
    tap = undefined;
    if (start.image) apply(zoomAt(view, view.zoom > 1 ? 1 : 2.2, start.point));
    else close();
  };

  document.body.append(dialog);
  const release = activateModal(dialog, { initialFocus: closeButton, returnFocus: trigger, onClose: close });
  imageButton.toggleAttribute('disabled', true);
  function setAvailability(failed: boolean) {
    loaded = !failed;
    unavailable = failed;
    image.hidden = failed;
    imageButton.toggleAttribute('disabled', failed);
    apply(failed ? initialView : view);
  }
  image.onload = () => setAvailability(false);
  image.onerror = () => setAvailability(true);
  // 跨域 R2 图片必须在设置 src 之前声明 anonymous，避免 Canvas 复制触发 SecurityError。
  if (isCrossOrigin) image.crossOrigin = 'anonymous';
  image.src = source;
  if (image.complete && image.naturalWidth > 0) setAvailability(false);
  observer.observe(stage);
  return close;
}

export function enhanceImages(content: HTMLElement, locale: string) {
  const teardown: (() => void)[] = [];
  let close: (() => void) | undefined;
  for (const image of content.querySelectorAll('img')) {
    if (!image.src || image.closest('a, button, .katex')) continue;
    const link = element('a', 'zoomable-image');
    link.href = image.currentSrc || image.src;
    link.setAttribute('aria-label', [labels(locale).show, image.alt].filter(Boolean).join(' · '));
    link.setAttribute('aria-haspopup', 'dialog');
    image.before(link);
    link.append(image);
    link.onclick = event => {
      if (event.button || event.shiftKey || modified(event) || hasOpenModal()) return;
      event.preventDefault();
      close = openViewer(link, image, locale, () => { close = undefined; });
    };
    link.onkeydown = event => {
      if (event.key !== ' ' || event.repeat || modified(event) || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      link.click();
    };
    teardown.push(() => link.replaceWith(image));
  }
  return () => { close?.(); teardown.forEach(fn => fn()); };
}
