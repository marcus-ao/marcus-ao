import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { jsx } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { activateModal, hasOpenModal } from '@/lib/utils/modal-controller';
import EmailButton from '@/components/common/EmailButton';
import SearchCommandDialog from '@/components/search/SearchCommandDialog';

// 模拟 DOM 仅验证事件分支和生命周期，浏览器顶层遮罩、惯性滚动和真实 Tab 顺序另验。
function setup(t: TestContext) {
  class Control extends EventTarget {
    isConnected = true;
    tabIndex = 0;
    hidden = false;
    focus() { if (this.isConnected) doc.activeElement = this; }
    matches() { return false; }
    closest() { return null; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    hasAttribute() { return false; }
    removeAttribute() {}
  }
  class Dialog extends Control {
    open = false;
    classList = new Set<string>();
    first = new Control();
    last = new Control();
    showModal() { this.open = true; this.first.focus(); }
    close() { this.open = false; }
    querySelectorAll() { return [this.first, this.last]; }
    contains(control: Control) { return this.querySelectorAll().includes(control); }
    dispatch(type: string, fields = {}) {
      const event = Object.assign(new Event(type, { cancelable: true }), fields);
      this.dispatchEvent(event);
      return event.defaultPrevented;
    }
  }
  const main = new Control();
  const trigger = new Control();
  const classes = new Set<string>();
  const doc = {
    activeElement: trigger,
    body: new Control(),
    documentElement: { classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) } },
    getElementById: (id: string) => id === 'main-content' ? main : null,
    querySelector: () => null,
  };
  const globals = { HTMLElement: Control, document: doc, getComputedStyle: () => ({ visibility: 'visible' }) };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  function open() {
    const dialog = new Dialog();
    let closes = 0;
    const dispose = activateModal(dialog as unknown as HTMLDialogElement, {
      initialFocus: dialog.last as unknown as HTMLElement,
      onClose: () => { closes++; },
    });
    return { dialog, dispose, closes: () => closes };
  }
  return { main, trigger, doc, open, locked: () => classes.has('site-modal-open') };
}

test('未打开时邮箱按钮与搜索触发器具有对话框语义且没有悬空 aria-controls 引用', () => {
  const trigger = renderToStaticMarkup(jsx(EmailButton, { name: 'Email', email: 'demo', icon: '/mail.svg' }));
  assert.match(trigger, /aria-haspopup="dialog"/);
  assert.match(trigger, /aria-expanded="false"/);
  assert.doesNotMatch(trigger, /aria-controls|<dialog\b|role="dialog"/);

  const searchTrigger = renderToStaticMarkup(jsx(SearchCommandDialog, { defaultItems: [] }));
  assert.match(searchTrigger, /data-slot="search-trigger"/);
  assert.match(searchTrigger, /aria-haspopup="dialog"/);
  assert.match(searchTrigger, /aria-expanded="false"/);
  assert.doesNotMatch(searchTrigger, /aria-controls|<dialog\b|role="dialog"/);
});

test('初焦点、双向 Tab、输入法、系统快捷键和 Escape 使用同一清理路径', async t => {
  const { trigger, doc, open, locked } = setup(t);
  const { dialog, dispose, closes } = open();
  assert.ok(dialog.open && locked() && hasOpenModal());
  assert.equal(doc.activeElement, dialog.last);
  assert.ok(dialog.dispatch('keydown', { key: 'Tab' }));
  assert.equal(doc.activeElement, dialog.first);
  assert.ok(dialog.dispatch('keydown', { key: 'Tab', shiftKey: true }));
  assert.equal(doc.activeElement, dialog.last);
  assert.ok(dialog.dispatch('keydown', { key: 'Tab', shiftKey: true }));
  assert.equal(doc.activeElement, dialog.first);
  assert.ok(dialog.dispatch('keydown', { key: 'Tab' }));
  assert.equal(doc.activeElement, dialog.last);
  dialog.first.hidden = true;
  assert.ok(dialog.dispatch('keydown', { key: 'Tab' }));
  assert.equal(doc.activeElement, dialog.last);
  for (const option of [{ isComposing: true }, { keyCode: 229 }, { metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
    assert.ok(!dialog.dispatch('keydown', { key: 'Escape', ...option }));
    dialog.dispatch('cancel');
    dialog.dispatch('keyup');
    assert.equal(closes(), 0);
  }
  dialog.dispatch('compositionstart');
  dialog.dispatch('cancel');
  assert.ok(dialog.open);
  dialog.dispatch('compositionend');
  assert.ok(dialog.dispatch('keydown', { key: 'Escape' }));
  dispose();
  dialog.dispatch('cancel');
  await Promise.resolve();
  assert.equal(closes(), 1);
  assert.ok(!dialog.open && !locked() && !hasOpenModal());
  assert.equal(doc.activeElement, trigger);
});

test('多层弹窗按顶层归还焦点，快速切换和触发器卸载后没有残留滚动锁', async t => {
  const { main, trigger, doc, open, locked } = setup(t);
  const parent = open();
  const child = open();
  parent.dialog.dispatch('keydown', { key: 'Escape' });
  assert.ok(parent.dialog.open && child.dialog.open);
  child.dialog.dispatch('cancel');
  await Promise.resolve();
  assert.ok(locked());
  assert.equal(doc.activeElement, parent.dialog.last);
  parent.dispose();
  const replacement = open();
  await Promise.resolve();
  assert.equal(doc.activeElement, replacement.dialog.last);
  assert.ok(locked());
  replacement.dispose();
  trigger.isConnected = false;
  parent.dialog.last.isConnected = false;
  await Promise.resolve();
  assert.equal(doc.activeElement, main);
  assert.ok(!locked() && !hasOpenModal());
});

test('取消指针手势不会关闭，正常点击遮罩和外部关闭各只通知一次', async t => {
  const { open, locked } = setup(t);
  const { dialog, closes } = open();
  dialog.dispatch('pointerdown', { isPrimary: true, button: 0 });
  dialog.dispatch('pointercancel');
  dialog.dispatch('click');
  assert.equal(closes(), 0);
  dialog.dispatch('pointerdown', { isPrimary: true, button: 0 });
  dialog.dispatch('click');
  dialog.dispatch('close');
  assert.equal(closes(), 1);
  const next = open();
  next.dialog.dispatch('close');
  assert.equal(next.closes(), 0);
  next.dialog.close();
  next.dialog.dispatch('close');
  await Promise.resolve();
  assert.equal(next.closes(), 1);
  assert.ok(!locked());
});

test('关闭后不覆盖路由已经设置的焦点', async t => {
  const { open, main, doc } = setup(t);
  const { dispose } = open();
  dispose();
  main.focus();
  await Promise.resolve();
  assert.equal(doc.activeElement, main);
});

test('丢失组合键的 keyup 也只略过对应的第一次系统取消', async t => {
  const { open } = setup(t);
  const { dialog, closes, dispose } = open();
  t.after(dispose);
  dialog.dispatch('keydown', { key: 'Escape', metaKey: true });
  dialog.dispatch('cancel');
  assert.equal(closes(), 0);
  dialog.dispatch('cancel');
  assert.equal(closes(), 1);
  await Promise.resolve();
});

test('外部按键委托模式遵守 defaultPrevented 并支持空焦点弹层兜底聚焦', async t => {
  const { doc } = setup(t);
  const dialog = Object.assign(new EventTarget(), {
    isConnected: true, open: false, tabIndex: -1, classList: new Set<string>(),
    hasAttribute: () => true,
    showModal() { this.open = true; },
    close() { this.open = false; },
    focus() { doc.activeElement = this as never; },
    querySelectorAll() { return []; },
    contains() { return false; },
  });
  let closes = 0;
  const controller = activateModal(dialog as unknown as HTMLDialogElement, {
    externalKeydown: true,
    onClose: () => { closes++; },
  });
  t.after(controller);
  // 子组件先调用 preventDefault 时，Escape 既不关闭也不触发随后的原生 cancel 关闭。
  const prevented = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
  prevented.preventDefault();
  controller.handleKeyDown(prevented as unknown as KeyboardEvent);
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  assert.equal(closes, 0);
  // 无可聚焦子元素时按 Tab 兜底聚焦到 dialog 本身。
  const tab = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Tab' });
  controller.handleKeyDown(tab as unknown as KeyboardEvent);
  assert.equal(doc.activeElement, dialog);
  // 未拦截的 Escape 正常关闭。
  const esc = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
  controller.handleKeyDown(esc as unknown as KeyboardEvent);
  assert.equal(closes, 1);
});
