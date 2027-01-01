import { copyImage, copyLink } from './clipboard';
import { applyFeedbackState } from './feedback-state';
import {
  fitView,
  gesture,
  initialView,
  isDefaultView,
  MAX_ZOOM,
  MIN_ZOOM,
  stepZoom,
  zoomAt,
  type Point,
  type View,
} from './image-view';
import { activateModal, hasOpenModal } from './modal-controller';

const icons = {
  minus: 'M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0M17 17l4 4M8 11h6',
  plus: 'M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0M17 17l4 4M8 11h6M11 8v6',
  // 四角适应画布轮廓（Scan），清晰传达“还原视图”，避免与顺时针旋转形成方向歧义。
  reset: 'M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2',
  rotate: 'M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5',
  image: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1M3 16l5-5 4 4 3-3 6 6M16 7a1 1 0 1 0 0 2 1 1 0 1 0 0-2',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  open: 'M14 3h7v7M21 3 11 13M10 5H4v15h15v-6',
  download: 'M12 3v12m0 0 4-4m-4 4-4-4M5 18v3h14v-3',
  close: 'M18 6 6 18M6 6l12 12',
};

export function getLightboxLabels(locale: string) {
  return locale.startsWith('zh') ? {
    title: '图片查看器', show: '打开图片查看器', minus: '缩小', plus: '放大', reset: '还原视图', rotate: '顺时针旋转 90°',
    image: '复制图片', link: '复制图片链接', open: '新窗口打开原图', download: '下载图片', close: '关闭',
    pending: '复制中…', copied: '已复制图片', linked: '已复制链接', failed: '复制失败', unavailable: '图片无法加载',
  } : {
    title: 'Image viewer', show: 'Open image viewer', minus: 'Zoom out', plus: 'Zoom in', reset: 'Reset view', rotate: 'Rotate 90° clockwise',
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

export type OpenImageLightboxOptions = {
  src: string;
  alt?: string;
  locale?: string;
  returnFocus?: HTMLElement | null;
  onClose?: () => void;
};

export type ImageLightboxUpdate = {
  src: string;
  alt?: string;
  locale?: string;
};

/**
 * 灯箱句柄：
 * - 直接调用或调用 dispose()：静默销毁（用于组件卸载、父级受控关闭、StrictMode 清理，不触发用户 onClose）。
 * - dismiss()：用户主动关闭（销毁并触发一次 onClose）。
 * - update()：保持灯箱打开并在原位更新图片地址、替代文本或语言。
 */
export type ImageLightboxController = (() => void) & {
  dispose: () => void;
  dismiss: () => void;
  update: (next: ImageLightboxUpdate) => void;
};

/**
 * 站内统一图片灯箱核心控制器：
 * 同时服务于 Markdown 静态图片增强（enhanceImages）与 React 通用组件（ImageLightbox / ZoomableImage）。
 */
export function openImageLightbox({
  src,
  alt = '',
  locale = 'en',
  returnFocus = null,
  onClose,
}: OpenImageLightboxOptions): ImageLightboxController {
  let currentLocale = locale;
  let text = getLightboxLabels(currentLocale);
  // 全站小组件鼠标悬浮提示文本统一采用英文，与导航栏及全局按钮一致。
  const tooltips = getLightboxLabels('en');
  const dialog = element('dialog', 'image-lightbox');
  const stage = element('div', 'image-lightbox-stage');
  const image = element('img', 'image-lightbox-img');
  const toolbar = element('div', 'image-lightbox-toolbar');
  const status = element('div', 'image-lightbox-status');

  let sourceUrl = new URL(src, window.location.href);
  let source = sourceUrl.href;
  let isCrossOrigin = sourceUrl.origin !== window.location.origin;

  dialog.lang = currentLocale;
  dialog.tabIndex = -1;
  dialog.setAttribute('aria-label', text.title);
  dialog.setAttribute('aria-modal', 'true');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-atomic', 'true');
  image.alt = alt;
  image.draggable = false;
  stage.append(image);
  dialog.append(stage, status, toolbar);

  function addDivider() {
    const divider = element('span', 'image-lightbox-divider');
    divider.setAttribute('aria-hidden', 'true');
    toolbar.append(divider);
  }

  function createControl(icon: keyof typeof icons, action?: () => void) {
    const node = element(action ? 'button' : 'a', 'image-lightbox-btn');
    node.title = tooltips[icon];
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
    return node;
  }

  function control(icon: keyof typeof icons, action?: () => void) {
    const node = createControl(icon, action);
    toolbar.append(node);
    return node;
  }

  let view: View = initialView;
  let loaded = false;
  let unavailable = false;
  let pending = false;
  let resetTimer = 0;
  let disposed = false;
  let notifiedClose = false;
  let loadSeq = 0;
  const pointers = new Map<number, Point>();
  const observer = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => apply(view))
    : null;

  function syncControls() {
    const atMinZoom = view.zoom <= MIN_ZOOM + 0.001;
    const atMaxZoom = view.zoom >= MAX_ZOOM - 0.001;
    const atDefault = isDefaultView(view);

    const active = document.activeElement;
    minusButton.disabled = unavailable || atMinZoom;
    plusButton.disabled = unavailable || atMaxZoom;
    rotateButton.disabled = unavailable;
    resetButton.disabled = unavailable || atDefault;
    imageButton.disabled = unavailable || !loaded;

    // 若键盘正在聚焦的按钮因到达边界或复位而禁用，将焦点平滑移至关闭按钮，避免焦点逸出对话框。
    if (active instanceof HTMLButtonElement && active.disabled && dialog.contains(active)) {
      closeButton.focus({ preventScroll: true });
    }
  }

  function apply(next: View) {
    if (disposed) return;
    const { scale, ...fitted } = fitView(next, {
      width: stage.clientWidth,
      height: stage.clientHeight,
      imageWidth: image.offsetWidth,
      imageHeight: image.offsetHeight,
    });
    view = fitted;
    image.style.transform = `translate(${view.x}px, ${view.y}px) rotate(${view.angle}deg) scale(${scale})`;
    stage.classList.toggle('is-zoomed', view.zoom > 1.001);
    stage.classList.toggle('is-shrunk', view.zoom < 0.999);
    syncControls();
    if (!pending && !resetTimer) {
      const state = unavailable ? text.unavailable : `${Math.round(view.zoom * 100)}% · ${view.angle}°`;
      if (status.textContent !== state) status.textContent = state;
    }
  }

  function zoomTo(targetZoom: number, center = { x: 0, y: 0 }) {
    if (unavailable) return;
    apply(zoomAt(view, targetZoom, center));
  }

  function zoomDelta(amount: number, center = { x: 0, y: 0 }) {
    zoomTo(view.zoom + amount, center);
  }

  function step(direction: 'in' | 'out') {
    zoomTo(stepZoom(view.zoom, direction));
  }

  function rotate() {
    if (unavailable) return;
    apply({ x: 0, y: 0, angle: (view.angle + 90) % 360, zoom: view.zoom });
  }

  function resetView() {
    if (unavailable) return;
    apply(initialView);
  }

  /** 内部静默清理：释放滚动锁、观察器、定时器、监听器和 DOM，不触发用户 onClose。 */
  function dispose() {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    window.clearTimeout(resetTimer);
    resetTimer = 0;
    pointers.clear();
    release();
    dialog.remove();
  }

  /** 用户主动关闭：先执行清理，再至多通知一次 onClose。 */
  function dismiss() {
    if (notifiedClose) return;
    notifiedClose = true;
    dispose();
    onClose?.();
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
    const copySource = source;
    pending = true;
    clearFeedback();
    const button = kind === 'image' ? imageButton : linkButton;
    button.setAttribute('aria-busy', 'true');
    status.textContent = text.pending;
    const result = kind === 'image' ? await copyImage(image) : await copyLink(copySource);
    if (disposed || copySource !== source) return;
    pending = false;
    button.removeAttribute('aria-busy');
    const failed = result === 'failed';
    button.classList.add(failed ? 'is-failed' : 'is-success');
    applyFeedbackState(button, failed ? 'failed' : 'success', 'ghost');
    status.textContent = result === 'image' ? text.copied : result === 'link' ? text.linked : text.failed;
    resetTimer = window.setTimeout(() => { clearFeedback(); apply(view); }, 2000);
  }

  async function downloadCrossOrigin() {
    const activeUrl = sourceUrl;
    const activeSource = source;
    try {
      const response = await fetch(activeSource, { mode: 'cors' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      const rawName = activeUrl.pathname.split('/').pop() ?? 'image';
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
      window.open(activeSource, '_blank', 'noopener,noreferrer');
    }
  }

  // 分组 1：缩放
  const minusButton = control('minus', () => step('out')) as HTMLButtonElement;
  const plusButton = control('plus', () => step('in')) as HTMLButtonElement;
  addDivider();
  // 分组 2：旋转与还原视图
  const rotateButton = control('rotate', rotate) as HTMLButtonElement;
  const resetButton = control('reset', resetView) as HTMLButtonElement;
  addDivider();
  // 分组 3：文件操作
  const imageButton = control('image', () => void copy('image')) as HTMLButtonElement;
  const linkButton = control('link', () => void copy('link')) as HTMLButtonElement;
  applyFeedbackState(imageButton, 'idle', 'ghost');
  applyFeedbackState(linkButton, 'idle', 'ghost');
  const openControl = control('open') as HTMLAnchorElement;
  let downloadControl: HTMLAnchorElement | HTMLButtonElement = isCrossOrigin
    ? (control('download', () => void downloadCrossOrigin()) as HTMLButtonElement)
    : (control('download') as HTMLAnchorElement);
  addDivider();
  // 分组 4：关闭
  const closeButton = control('close', dismiss) as HTMLButtonElement;

  function syncLabels() {
    dialog.lang = currentLocale;
    dialog.setAttribute('aria-label', text.title);
    minusButton.setAttribute('aria-label', text.minus);
    plusButton.setAttribute('aria-label', text.plus);
    rotateButton.setAttribute('aria-label', text.rotate);
    resetButton.setAttribute('aria-label', text.reset);
    imageButton.setAttribute('aria-label', text.image);
    linkButton.setAttribute('aria-label', text.link);
    openControl.setAttribute('aria-label', text.open);
    downloadControl.setAttribute('aria-label', text.download);
    closeButton.setAttribute('aria-label', text.close);
  }

  dialog.onkeydown = event => {
    if (modified(event) || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    switch (event.key.toLowerCase()) {
      case '+': case '=': step('in'); break;
      case '-': step('out'); break;
      case '0': resetView(); break;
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
    zoomDelta(delta, point(event));
  }, { passive: false });

  let tap: { point: Point; image: boolean } | undefined;
  let pinch: { view: View; center: Point; distance: number } | undefined;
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
    if (start.image) {
      // 单击初始图片按点击位置放大；已缩放（放大或缩小）时单击回到适配比例，保留当前旋转角度。
      if (Math.abs(view.zoom - 1) < 0.001) {
        apply(zoomAt(view, 2.2, start.point));
      } else {
        apply({ x: 0, y: 0, angle: view.angle, zoom: 1 });
      }
    } else {
      dismiss();
    }
  };

  document.body.append(dialog);
  const release = activateModal(dialog, { initialFocus: closeButton, returnFocus, onClose: dismiss });

  function setAvailability(failed: boolean) {
    if (disposed) return;
    loaded = !failed;
    unavailable = failed;
    image.hidden = failed;
    apply(failed ? initialView : view);
  }

  function loadImageSource(nextSource: string, nextCrossOrigin: boolean) {
    const seq = ++loadSeq;
    loaded = false;
    unavailable = false;
    pending = false;
    clearFeedback();
    imageButton.removeAttribute('aria-busy');
    linkButton.removeAttribute('aria-busy');
    image.hidden = false;
    image.onload = () => {
      if (seq === loadSeq) setAvailability(false);
    };
    image.onerror = () => {
      if (seq === loadSeq) setAvailability(true);
    };
    // 跨域 R2 图片必须在设置 src 之前声明 anonymous，避免 Canvas 复制触发 SecurityError。
    if (nextCrossOrigin) image.crossOrigin = 'anonymous';
    else image.removeAttribute('crossorigin');
    image.src = nextSource;
    apply(initialView);
    if (image.complete && image.naturalWidth > 0 && seq === loadSeq) {
      setAvailability(false);
    }
  }

  function update(next: ImageLightboxUpdate) {
    if (disposed) return;
    const nextLocale = next.locale ?? 'en';
    const nextAlt = next.alt ?? '';
    const nextUrl = new URL(next.src, window.location.href);
    const nextSource = nextUrl.href;
    const nextCrossOrigin = nextUrl.origin !== window.location.origin;

    if (nextLocale !== currentLocale) {
      currentLocale = nextLocale;
      text = getLightboxLabels(currentLocale);
      syncLabels();
      if (!pending && !resetTimer) {
        status.textContent = unavailable ? text.unavailable : `${Math.round(view.zoom * 100)}% · ${view.angle}°`;
      }
    }

    if (image.alt !== nextAlt) {
      image.alt = nextAlt;
    }

    if (nextSource !== source) {
      sourceUrl = nextUrl;
      source = nextSource;
      openControl.href = source;
      if (nextCrossOrigin !== isCrossOrigin) {
        isCrossOrigin = nextCrossOrigin;
        const replacement = isCrossOrigin
          ? (createControl('download', () => void downloadCrossOrigin()) as HTMLButtonElement)
          : (createControl('download') as HTMLAnchorElement);
        downloadControl.replaceWith(replacement);
        downloadControl = replacement;
      } else if (downloadControl instanceof HTMLAnchorElement) {
        downloadControl.href = source;
      }
      loadImageSource(source, isCrossOrigin);
    }
  }

  syncControls();
  loadImageSource(source, isCrossOrigin);
  observer?.observe(stage);
  return Object.assign(dispose, { dispose, dismiss, update });
}

export function enhanceImages(content: HTMLElement, locale: string) {
  const teardown: (() => void)[] = [];
  let activeLightbox: ImageLightboxController | undefined;
  const text = getLightboxLabels(locale);
  for (const image of content.querySelectorAll('img')) {
    if (!image.src || image.closest('a, button, .katex')) continue;
    const link = element('a', 'zoomable-image');
    link.href = image.currentSrc || image.src;
    link.setAttribute('aria-label', [text.show, image.alt].filter(Boolean).join(' · '));
    link.setAttribute('aria-haspopup', 'dialog');
    image.before(link);
    link.append(image);
    link.onclick = event => {
      if (event.button || event.shiftKey || modified(event) || hasOpenModal()) return;
      event.preventDefault();
      activeLightbox = openImageLightbox({
        src: link.href,
        alt: image.alt,
        locale,
        returnFocus: link,
        onClose: () => { activeLightbox = undefined; },
      });
    };
    link.onkeydown = event => {
      if (event.key !== ' ' || event.repeat || modified(event) || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      link.click();
    };
    teardown.push(() => link.replaceWith(image));
  }
  return () => { activeLightbox?.dispose(); activeLightbox = undefined; teardown.forEach(fn => fn()); };
}
