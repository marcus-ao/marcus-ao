import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ImageLightbox } from '@/components/media/ImageLightbox';
import { openImageLightbox } from '@/lib/utils/image-lightbox';
import { hasOpenModal } from '@/lib/utils/modal-controller';

// 轻量 DOM 沙箱，支持 React 19 createRoot + StrictMode + openImageLightbox 完整生命周期验证。
function setupDom(t: TestContext) {
  class FakeClassList {
    private readonly set = new Set<string>();
    add(...names: string[]) { names.forEach(n => this.set.add(n)); }
    remove(...names: string[]) { names.forEach(n => this.set.delete(n)); }
    toggle(name: string, force?: boolean) {
      const next = force ?? !this.set.has(name);
      if (next) this.set.add(name); else this.set.delete(name);
      return next;
    }
    contains(name: string) { return this.set.has(name); }
  }

  const ref: { doc?: FakeDocument } = {};

  class FakeNode extends EventTarget {
    nodeType = 1;
    nodeName = 'DIV';
    tagName = 'DIV';
    ownerDocument: unknown = null;
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    classList = new FakeClassList();
    attrs = new Map<string, string>();
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    tabIndex = -1;
    hidden = false;
    disabled = false;
    open = false;
    lang = '';
    title = '';
    alt = '';
    src = '';
    href = '';
    target = '';
    rel = '';
    download = '';
    crossOrigin: string | null = null;
    draggable = false;
    type = '';
    complete = false;
    naturalWidth = 0;
    clientWidth = 800;
    clientHeight = 600;
    offsetWidth = 400;
    offsetHeight = 300;
    innerHTML = '';
    textContent: string | null = '';
    onclick: ((event: Event) => void) | null = null;
    onkeydown: ((event: KeyboardEvent) => void) | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onpointerdown: ((event: Event) => void) | null = null;
    onpointermove: ((event: Event) => void) | null = null;
    onpointerup: ((event: Event) => void) | null = null;
    onpointercancel: ((event: Event) => void) | null = null;
    onlostpointercapture: ((event: Event) => void) | null = null;
    listenerCount = 0;

    constructor(tag = 'div', nodeType = 1) {
      super();
      this.nodeType = nodeType;
      this.tagName = tag.toUpperCase();
      this.nodeName = this.tagName;
      this.ownerDocument = ref.doc ?? null;
    }

    override addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      this.listenerCount++;
      const signal = typeof options === 'object' && options ? options.signal : undefined;
      if (signal) {
        signal.addEventListener('abort', () => { this.listenerCount = Math.max(0, this.listenerCount - 1); }, { once: true });
      }
      super.addEventListener(type, listener, options);
    }

    override removeEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions,
    ) {
      this.listenerCount = Math.max(0, this.listenerCount - 1);
      super.removeEventListener(type, listener, options);
    }

    get isConnected(): boolean {
      const d = ref.doc;
      if (!d) return false;
      if (this === d.body || this === d.documentElement) return true;
      let cur = this.parentNode;
      while (cur) {
        if (cur === d.body || cur === d.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
    get lastChild(): FakeNode | null { return this.childNodes.at(-1) ?? null; }

    get className(): string { return this.attrs.get('class') ?? ''; }
    set className(value: string) {
      this.attrs.set('class', value);
      for (const token of value.split(/\s+/).filter(Boolean)) this.classList.add(token);
    }

    setAttribute(name: string, value: string) {
      this.attrs.set(name, value);
      if (name === 'crossorigin') this.crossOrigin = value;
    }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    hasAttribute(name: string) { return this.attrs.has(name); }
    removeAttribute(name: string) {
      this.attrs.delete(name);
      if (name === 'crossorigin') this.crossOrigin = null;
    }

    append(...nodes: FakeNode[]) {
      for (const node of nodes) this.appendChild(node);
    }
    appendChild(node: FakeNode) {
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.childNodes.push(node);
      return node;
    }
    insertBefore(node: FakeNode, ref: FakeNode | null) {
      if (!ref) return this.appendChild(node);
      if (node.parentNode) node.parentNode.removeChild(node);
      const idx = this.childNodes.indexOf(ref);
      node.parentNode = this;
      if (idx < 0) this.childNodes.push(node);
      else this.childNodes.splice(idx, 0, node);
      return node;
    }
    removeChild(node: FakeNode) {
      const idx = this.childNodes.indexOf(node);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      node.parentNode = null;
      return node;
    }
    remove() {
      this.parentNode?.removeChild(this);
    }
    replaceWith(node: FakeNode) {
      if (!this.parentNode) return;
      const parent = this.parentNode;
      const idx = parent.childNodes.indexOf(this);
      if (idx >= 0) {
        if (node.parentNode) node.parentNode.removeChild(node);
        node.parentNode = parent;
        parent.childNodes[idx] = node;
        this.parentNode = null;
      }
    }
    contains(target: FakeNode | null): boolean {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    focus() { if (this.isConnected && ref.doc) ref.doc.activeElement = this; }
    matches(selector: string) { return selector === ':disabled' ? this.disabled : false; }
    closest() { return null; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    querySelectorAll(selector?: string): FakeNode[] {
      const all: FakeNode[] = [];
      const walk = (n: FakeNode) => {
        for (const c of n.childNodes) {
          all.push(c);
          walk(c);
        }
      };
      walk(this);
      if (!selector) return all;
      if (selector.includes('button')) return all.filter(n => n.tagName === 'BUTTON' || n.tagName === 'A');
      return all;
    }
    querySelector(selector: string): FakeNode | null {
      const all = this.querySelectorAll();
      if (selector === 'dialog[open]') return all.find(n => n.tagName === 'DIALOG' && n.open) ?? null;
      if (selector === 'img') return all.find(n => n.tagName === 'IMG') ?? null;
      if (selector.startsWith('.')) {
        const cls = selector.slice(1);
        return all.find(n => n.classList.contains(cls)) ?? null;
      }
      return null;
    }
  }

  class FakeButton extends FakeNode {
    constructor() { super('button'); this.tabIndex = 0; }
  }
  class FakeAnchor extends FakeNode {
    constructor() { super('a'); this.tabIndex = 0; }
  }
  class FakeDialog extends FakeNode {
    constructor() { super('dialog'); }
  }
  class FakeImage extends FakeNode {
    constructor() { super('img'); }
  }

  class FakeIFrame extends FakeNode {
    constructor() { super('iframe'); }
  }

  let observerDisconnects = 0;
  class FakeResizeObserver {
    observe() {}
    disconnect() { observerDisconnects++; }
  }

  class FakeDocument extends EventTarget {
    nodeType = 9;
    defaultView: unknown = null;
    documentElement = new FakeNode('html');
    body = new FakeNode('body');
    activeElement: FakeNode | null = null;
    createElement(tag: string) {
      const lower = tag.toLowerCase();
      if (lower === 'button') return new FakeButton();
      if (lower === 'a') return new FakeAnchor();
      if (lower === 'dialog') return new FakeDialog();
      if (lower === 'img') return new FakeImage();
      return new FakeNode(lower);
    }
    createElementNS(_ns: string, tag: string) { return new FakeNode(tag); }
    createTextNode(value: string) {
      const n = new FakeNode('#text', 3);
      n.textContent = value;
      return n;
    }
    createComment() { return new FakeNode('#comment', 8); }
    getElementById(id: string) { return id === 'main-content' ? main : null; }
    querySelector(selector: string) {
      if (selector.includes('dialog[open]')) {
        return this.body.childNodes.find(n => n.tagName === 'DIALOG' && n.open) ?? null;
      }
      return null;
    }
  }
  const doc = new FakeDocument();
  ref.doc = doc;
  doc.documentElement.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  doc.documentElement.appendChild(doc.body);
  const main = new FakeNode('main');
  const trigger = new FakeButton();
  doc.body.append(main, trigger);
  doc.activeElement = trigger;

  const win = {
    location: { href: 'https://blog.example.org/blog/demo', origin: 'https://blog.example.org' },
    document: doc,
    HTMLIFrameElement: FakeIFrame,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  doc.defaultView = win;

  const globals: Record<string, unknown> = {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: doc,
    Node: FakeNode,
    Element: FakeNode,
    HTMLElement: FakeNode,
    HTMLButtonElement: FakeButton,
    HTMLAnchorElement: FakeAnchor,
    HTMLDialogElement: FakeDialog,
    HTMLImageElement: FakeImage,
    HTMLIFrameElement: FakeIFrame,
    ShadowRoot: class FakeShadowRoot {},
    ResizeObserver: FakeResizeObserver,
    getComputedStyle: () => ({ visibility: 'visible' }),
  };

  for (const [name, value] of Object.entries(globals)) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, name, prev);
      else Reflect.deleteProperty(globalThis, name);
    });
  }

  return {
    doc,
    trigger,
    dialogs: () => doc.body.childNodes.filter(n => n.tagName === 'DIALOG'),
    scrollLocked: () => doc.documentElement.classList.contains('site-modal-open'),
    observerDisconnects: () => observerDisconnects,
  };
}

test('openImageLightbox 区分静默 dispose 与用户 dismiss，原位 update 支持切换图片、语言和跨域下载按钮', async t => {
  const env = setupDom(t);
  let closeCalls = 0;
  const controller = openImageLightbox({
    src: '/pics/a.webp',
    alt: '图 A',
    locale: 'zh-CN',
    returnFocus: env.trigger as unknown as HTMLElement,
    onClose: () => { closeCalls++; },
  });

  assert.equal(env.dialogs().length, 1);
  assert.ok(env.scrollLocked() && hasOpenModal());
  const dialog = env.dialogs()[0]!;
  const img = dialog.querySelector('img')!;
  assert.equal(img.src, 'https://blog.example.org/pics/a.webp');
  assert.equal(img.alt, '图 A');
  assert.equal(dialog.lang, 'zh-CN');

  // 切换跨域图片 + 英文语言：不关闭、不触发 onClose，且自动切为 crossOrigin=anonymous。
  controller.update({ src: 'https://cdn.example.invalid/media/b.webp', alt: 'Photo B', locale: 'en' });
  assert.equal(closeCalls, 0);
  assert.equal(env.dialogs().length, 1);
  assert.equal(img.src, 'https://cdn.example.invalid/media/b.webp');
  assert.equal(img.crossOrigin, 'anonymous');
  assert.equal(img.alt, 'Photo B');
  assert.equal(dialog.lang, 'en');

  // 静默 dispose：清理 DOM、滚动锁、观察器与监听器，但绝不触发 onClose。
  controller.dispose();
  await Promise.resolve();
  assert.equal(closeCalls, 0);
  assert.equal(env.dialogs().length, 0);
  assert.ok(!env.scrollLocked() && !hasOpenModal());
  assert.equal(env.observerDisconnects(), 1);
  assert.equal(dialog.listenerCount, 0);
  assert.equal(env.doc.activeElement, env.trigger);
});

test('受控 ImageLightbox 在 StrictMode 下切换 src/alt/locale 保持打开且不误触发 onClose，用户关闭只回调一次', async t => {
  const env = setupDom(t);
  const host = env.doc.createElement('div');
  env.doc.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  t.after(() => act(() => { root.unmount(); }));

  const triggerRef = { current: env.trigger as unknown as HTMLElement };
  let closeCalls = 0;
  const render = (props: { open: boolean; src: string; alt: string; locale: string }) =>
    act(() => {
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(ImageLightbox, {
            ...props,
            returnFocusRef: triggerRef,
            onClose: () => { closeCalls++; },
          }),
        ),
      );
    });

  // 1) StrictMode 初次挂载（会双次执行 effect + cleanup）：最终仅一个打开的灯箱，且 0 次 onClose。
  await render({ open: true, src: '/pics/one.webp', alt: '第一张', locale: 'zh-CN' });
  assert.equal(closeCalls, 0, 'StrictMode 双次挂载不应误触发 onClose');
  assert.equal(env.dialogs().length, 1);
  assert.ok(env.scrollLocked() && hasOpenModal());

  // 2) 连续切换 src、alt、locale：保持打开并展示新内容，0 次 onClose。
  await render({ open: true, src: '/pics/two.webp', alt: 'Second photo', locale: 'en' });
  assert.equal(closeCalls, 0, '切换 src/alt/locale 不应触发 onClose');
  assert.equal(env.dialogs().length, 1);
  const dialog = env.dialogs()[0]!;
  assert.equal(dialog.querySelector('img')?.src, 'https://blog.example.org/pics/two.webp');
  assert.equal(dialog.querySelector('img')?.alt, 'Second photo');
  assert.equal(dialog.lang, 'en');

  // 3) 用户按 Escape 关闭：仅触发 1 次 onClose，随后父级同步 open=false 不再重复回调。
  const esc = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
  dialog.dispatchEvent(esc);
  await Promise.resolve();
  assert.equal(closeCalls, 1, '用户按 Escape 应只回调一次 onClose');
  assert.equal(env.dialogs().length, 0);
  assert.ok(!env.scrollLocked() && !hasOpenModal());
  assert.equal(env.doc.activeElement, env.trigger);

  await render({ open: false, src: '/pics/two.webp', alt: 'Second photo', locale: 'en' });
  assert.equal(closeCalls, 1, '父级受控关闭后不应重复回调 onClose');

  // 4) 再次打开后由父级主动关闭与卸载：均不触发用户 onClose，且完全释放滚动锁。
  await render({ open: true, src: '/pics/three.webp', alt: '第三张', locale: 'zh-CN' });
  assert.equal(env.dialogs().length, 1);
  await render({ open: false, src: '/pics/three.webp', alt: '第三张', locale: 'zh-CN' });
  await Promise.resolve();
  assert.equal(closeCalls, 1, '父级主动将 open 置为 false 不应触发 onClose');
  assert.equal(env.dialogs().length, 0);
  assert.ok(!env.scrollLocked() && !hasOpenModal());
  assert.equal(env.doc.activeElement, env.trigger);

  await render({ open: true, src: '/pics/four.webp', alt: '第四张', locale: 'zh-CN' });
  assert.equal(env.dialogs().length, 1);
  await act(() => { root.unmount(); });
  await Promise.resolve();
  assert.equal(closeCalls, 1, '组件卸载不应触发 onClose');
  assert.equal(env.dialogs().length, 0);
  assert.ok(!env.scrollLocked() && !hasOpenModal());
});
