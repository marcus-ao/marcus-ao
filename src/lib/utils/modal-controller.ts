export type ModalOptions = {
  initialFocus?: HTMLElement | null;
  returnFocus?: HTMLElement | null;
  externalKeydown?: boolean;
  onClose: () => void;
};

export type ModalController = (() => void) & {
  handleKeyDown: (event: KeyboardEvent) => void;
};

const stack: HTMLDialogElement[] = [];

export function hasOpenModal() {
  return stack.length > 0 || (typeof document !== 'undefined'
    && Boolean(document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')));
}

function focusable(dialog: HTMLDialogElement) {
  return [...dialog.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]',
  )].filter(node => node.tabIndex >= 0 && !node.matches(':disabled')
    && !node.closest('[hidden], [inert], [aria-hidden="true"]')
    && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
}

function restoreFocus(trigger: HTMLElement | null, parent: HTMLDialogElement | undefined) {
  // 路由切换可能同时卸载按钮和弹层，等 DOM 提交完再检查触发点。新打开的弹层优先。
  const released = document.activeElement;
  queueMicrotask(() => {
    if (stack.at(-1) !== parent) return;
    if (document.activeElement !== released && document.activeElement !== document.body) return;
    if (trigger?.isConnected && (!parent || parent.contains(trigger))) {
      trigger.focus({ preventScroll: true });
      if (document.activeElement === trigger) return;
    }
    if (parent) {
      (focusable(parent)[0] ?? parent).focus({ preventScroll: true });
      return;
    }
    const main = document.getElementById('main-content');
    if (!main) return;
    const temporary = !main.hasAttribute('tabindex');
    if (temporary) main.tabIndex = -1;
    main.focus({ preventScroll: true });
    if (temporary) main.removeAttribute('tabindex');
  });
}

// React 弹窗和命令式图片查看器共用。只对已插入文档的 dialog 调用，卸载前执行返回的清理函数。
export function activateModal(dialog: HTMLDialogElement, options: ModalOptions): ModalController {
  const active = document.activeElement;
  const trigger = options.returnFocus ?? (active instanceof HTMLElement && active !== document.body ? active : null);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let backdrop = false;
  let composing = false;
  let ignoreCancel = false;

  dialog.classList.add('site-modal');
  if (dialog.tabIndex < 0 && !dialog.hasAttribute('tabindex')) dialog.tabIndex = -1;
  dialog.showModal();
  stack.push(dialog);
  document.documentElement.classList.add('site-modal-open');

  function dispose() {
    if (signal.aborted) return;
    lifetime.abort();
    const top = stack.at(-1) === dialog;
    stack.splice(stack.indexOf(dialog), 1);
    if (dialog.open) dialog.close();
    if (!stack.length) document.documentElement.classList.remove('site-modal-open');
    if (top) restoreFocus(trigger, stack.at(-1));
  }

  function dismiss() {
    if (signal.aborted) return;
    dispose();
    options.onClose();
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (signal.aborted || stack.at(-1) !== dialog) return;
    const ignore = event.defaultPrevented || composing || event.isComposing || event.keyCode === 229
      || event.altKey || event.ctrlKey || event.metaKey;
    ignoreCancel = event.key === 'Escape' && ignore;
    if (ignore) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
      return;
    }
    if (event.key !== 'Tab') return;
    const targets = focusable(dialog);
    // macOS 上部分浏览器按系统偏好略过链接或按钮，甚至把焦点移出弹层。
    // 在当前对话框内按实际 DOM 顺序逐个移动，不改变站点其余区域的键盘行为。
    event.preventDefault();
    const current = targets.findIndex(node => node === document.activeElement);
    const next = event.shiftKey
      ? (current <= 0 ? targets.at(-1) : targets[current - 1])
      : (targets[current + 1] ?? targets[0]);
    (next ?? dialog).focus();
  }

  dialog.addEventListener('compositionstart', () => { composing = true; }, { signal });
  dialog.addEventListener('compositionend', () => { composing = false; }, { signal });
  dialog.addEventListener('keyup', () => { ignoreCancel = false; }, { signal });
  if (!options.externalKeydown) {
    dialog.addEventListener('keydown', handleKeyDown, { signal });
  }

  // 系统返回手势也会触发 cancel。严格模式重新挂载后，忽略上次关闭排队的 close。
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    const ignored = ignoreCancel;
    ignoreCancel = false;
    if (!ignored && !composing && stack.at(-1) === dialog) dismiss();
  }, { signal });
  dialog.addEventListener('close', () => { if (!dialog.open) dismiss(); }, { signal });
  dialog.addEventListener('pointerdown', event => {
    backdrop = event.target === dialog && event.button === 0 && event.isPrimary;
  }, { signal });
  dialog.addEventListener('pointerup', event => {
    if (event.target !== dialog) backdrop = false;
  }, { signal });
  dialog.addEventListener('pointercancel', () => { backdrop = false; }, { signal });
  dialog.addEventListener('click', event => {
    if (backdrop && event.target === dialog && stack.at(-1) === dialog) dismiss();
    backdrop = false;
  }, { signal });

  const target = options.initialFocus;
  if (target && dialog.contains(target)) target.focus({ preventScroll: true });
  return Object.assign(dispose, { handleKeyDown });
}
