import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { copyImage, copyLink, copyText } from '@/lib/utils/clipboard';
import { siteUrl } from '@/lib/config/site';

// 只替换当前测试进程的接口，不读写系统剪贴板。
function globals(t: TestContext, stubs: Record<string, unknown>) {
  for (const [name, value] of Object.entries(stubs)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
}

class Item {
  constructor(readonly data: Record<string, Blob | Promise<Blob>>) {}
}

test('文本和链接仅写一次，拒绝时不尝试旧接口或泄漏内容', async t => {
  const calls: string[] = [];
  let legacy = 0;
  const clipboard = { writeText: async (value: string) => { calls.push(value); } };
  globals(t, {
    navigator: { clipboard },
    window: { location: new URL('/blog/topic', siteUrl) },
    document: { get execCommand() { legacy++; return () => true; } },
  });
  const code = '  const text = "**name**";\n\n';
  assert.equal(await copyText(code), 'text');
  assert.equal(await copyLink('/content/图 1.webp'), 'link');
  assert.deepEqual(calls, [code, new URL('/content/图 1.webp', siteUrl).href]);
  for (const src of ['', '//example.invalid/', 'javascript:alert(1)', 'data:text/plain,x']) {
    assert.equal(await copyLink(src), 'failed');
  }
  clipboard.writeText = async () => { throw new DOMException('denied', 'NotAllowedError'); };
  assert.equal(await copyText(code), 'failed');
  assert.equal(await copyLink('/image.webp'), 'failed');
  assert.equal(calls.length, 2);
  assert.equal(legacy, 0);
});

test('仅提供 write 时，文本以 text/plain 类型提交', async t => {
  const commits: Item[] = [];
  globals(t, { navigator: { clipboard: { write: async (items: Item[]) => commits.push(...items) } }, ClipboardItem: Item });
  assert.equal(await copyText('正文'), 'text');
  assert.equal(commits.length, 1);
  const blob = await commits[0]?.data['text/plain'];
  assert.ok(blob);
  assert.equal(blob.type, 'text/plain');
  assert.equal(await blob.text(), '正文');
});

test('兼容复制在当前原生对话框内执行，成功、拒绝和异常均归还焦点与选区', async t => {
  let selected = false;
  let mounted = false;
  let copied = '';
  let result: boolean | Error = true;
  const dialog = { append() { mounted = true; } };
  class Control {
    isConnected = true;
    style = {};
    value = '';
    selectionStart = 1;
    selectionEnd = 3;
    selectionDirection = 'backward';
    closest() { return dialog; }
    focus() { doc.activeElement = this; }
    remove() { mounted = false; }
    select() {
      original.selectionStart = 0;
      this.selectionStart = 0;
      this.selectionEnd = this.value.length;
    }
    setSelectionRange(start: number, end: number, direction: string) {
      this.selectionStart = start;
      this.selectionEnd = end;
      this.selectionDirection = direction;
    }
  }
  const original = new Control();
  const node = {};
  const doc = {
    activeElement: original,
    getSelection: () => ({
      rangeCount: 1, anchorNode: node, anchorOffset: 3, focusNode: node, focusOffset: 1,
      getRangeAt: () => ({ cloneRange: () => ({}) }),
      removeAllRanges() { selected = false; },
      setBaseAndExtent(a: object, start: number, b: object, end: number) {
        selected = a === node && b === node && start === 3 && end === 1;
      },
    }),
    createElement: () => new Control(),
    execCommand: (command: string) => {
      if (command === 'copy' && mounted && doc.activeElement !== original) copied = doc.activeElement.value;
      if (result instanceof Error) throw result;
      return result;
    },
  };
  globals(t, { navigator: {}, document: doc, HTMLElement: Control, HTMLInputElement: Control, HTMLTextAreaElement: Control });
  for (result of [true, false, new Error('unavailable')]) {
    copied = '';
    assert.equal(await copyText('手动复制'), result === true ? 'text' : 'failed');
    assert.equal(copied, '手动复制');
    assert.equal(mounted, false);
    assert.equal(doc.activeElement, original);
    assert.ok(selected);
    assert.deepEqual([original.selectionStart, original.selectionEnd, original.selectionDirection], [1, 3, 'backward']);
  }
  // 恢复选区异常时，已经成功的复制结果不应被误报为失败。
  result = true;
  doc.getSelection = () => ({
    rangeCount: 1, anchorNode: node, anchorOffset: 0, focusNode: node, focusOffset: 0,
    getRangeAt: () => ({ cloneRange: () => ({}) }),
    removeAllRanges() { throw new DOMException('detached', 'InvalidStateError'); },
    setBaseAndExtent() {},
  });
  assert.equal(await copyText('容错复制'), 'text');
});

const image = { complete: true, naturalWidth: 320, naturalHeight: 180, src: '/image.webp' } as HTMLImageElement;

test('图片写入在当前点击期间启动，PNG 编码与实际写入两者完成后才成功', async t => {
  let finish: BlobCallback | undefined;
  const commits: Item[] = [];
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() {} }),
    toBlob(callback: BlobCallback) { finish = callback; } };
  globals(t, {
    window: { location: new URL(siteUrl) }, document: { createElement: () => canvas }, ClipboardItem: Item,
    navigator: { clipboard: { write: async ([item]: Item[]) => { if (item) { commits.push(item); await item.data['image/png']; } } } },
  });
  const result = copyImage(image);
  assert.equal(commits.length, 1);
  assert.deepEqual([canvas.width, canvas.height], [320, 180]);
  assert.ok(finish);
  const png = new Blob(['simulated'], { type: 'image/png' });
  finish(png);
  assert.equal(await result, 'image');
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  assert.equal(await commits[0]?.data['image/png'], png);
  for (const blob of [null, new Blob([], { type: 'image/png' }), new Blob(['text'], { type: 'text/plain' })]) {
    const invalid = copyImage(image);
    finish(blob);
    assert.equal(await invalid, 'failed');
  }
});

test('只有文本权限、图片被拒或图片未加载时不写链接，也不报告图片成功', async t => {
  let textCalls = 0;
  let writes = 0;
  const clipboard = {
    writeText: async () => { textCalls++; },
    write: async () => { writes++; throw new DOMException('denied', 'NotAllowedError'); },
  };
  const canvas = {
    getContext: () => ({ drawImage() {} }),
    toBlob(callback: BlobCallback) { queueMicrotask(() => callback(null)); },
  };
  globals(t, {
    window: { location: new URL(siteUrl) }, navigator: { clipboard }, ClipboardItem: Item, document: { createElement: () => canvas },
  });
  assert.equal(await copyImage({ ...image, src: '//example.invalid/image.webp' } as HTMLImageElement), 'failed');
  assert.equal(await copyImage({ ...image, complete: false } as HTMLImageElement), 'failed');
  assert.equal(await copyImage(image), 'failed');
  assert.equal(writes, 1);
  Reflect.deleteProperty(clipboard, 'write');
  assert.equal(await copyImage(image), 'failed');
  assert.equal(textCalls, 0);
});

test('剪贴板复制放行 NEXT_PUBLIC_ASSET_CDN_ORIGIN 图片并拒绝未知第三方域名', async t => {
  const calls: string[] = [];
  const commits: Item[] = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage() {} }),
    toBlob(callback: BlobCallback) { callback(new Blob(['png'], { type: 'image/png' })); },
  };
  globals(t, {
    window: { location: new URL('/blog/topic', siteUrl) },
    document: { createElement: () => canvas },
    ClipboardItem: Item,
    navigator: {
      clipboard: {
        writeText: async (value: string) => { calls.push(value); },
        write: async ([item]: Item[]) => { if (item) { commits.push(item); await item.data['image/png']; } },
      },
    },
  });
  const r2Src = 'https://assets.marcusao.stream/media/blog/demo/pic.a1b2c3d4.webp';
  const evilSrc = 'https://evil.invalid/a.webp';
  assert.equal(await copyLink(r2Src), 'link');
  assert.equal(await copyLink(evilSrc), 'failed');
  assert.deepEqual(calls, [r2Src]);
  assert.equal(await copyImage({ ...image, src: r2Src } as HTMLImageElement), 'image');
  assert.equal(await copyImage({ ...image, src: evilSrc } as HTMLImageElement), 'failed');
  assert.equal(commits.length, 1);
});
