import { getPublicEnv } from '@/lib/config/env';

// 兼容旧浏览器时，临时输入框必须位于当前对话框内，否则原生模态会阻止聚焦。
function copySelection(value: string): boolean {
  if (typeof document.execCommand !== 'function') return false;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const input = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
  const start = input?.selectionStart;
  const end = input?.selectionEnd;
  const direction = input?.selectionDirection;
  const selection = document.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange())
    : [];
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection ?? {};
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.tabIndex = -1;
  field.value = value;
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;pointer-events:none;width:1px;height:1px;font-size:16px';
  try {
    (active?.closest('dialog[open]') ?? document.body).append(field);
    field.focus({ preventScroll: true });
    field.select();
    if (document.activeElement !== field || field.selectionStart !== 0 || field.selectionEnd !== field.value.length) {
      return false;
    }
    return document.execCommand('copy');
  } finally {
    field.remove();
    // 选区或焦点恢复失败时不影响已经成功的复制结果。
    try {
      if (active?.isConnected) active.focus({ preventScroll: true });
      if (selection) {
        selection.removeAllRanges();
        if (ranges.length === 1 && anchorNode && focusNode && selection.setBaseAndExtent) {
          selection.setBaseAndExtent(anchorNode, anchorOffset ?? 0, focusNode, focusOffset ?? 0);
        } else {
          for (const range of ranges) selection.addRange(range);
        }
      }
      if (input?.isConnected && start != null && end != null) {
        input.setSelectionRange(start, end, direction ?? undefined);
      }
    } catch {
      // 忽略目标节点失效引发的恢复异常。
    }
  }
}

export async function copyText(value: string): Promise<'text' | 'failed'> {
  if (!value) return 'failed';
  try {
    const clipboard = navigator.clipboard;
    if (clipboard?.writeText) {
      await clipboard.writeText(value);
    } else if (clipboard?.write && typeof ClipboardItem !== 'undefined'
      && ClipboardItem.supports?.('text/plain') !== false) {
      await clipboard.write([new ClipboardItem({ 'text/plain': new Blob([value], { type: 'text/plain' }) })]);
    } else if (!copySelection(value)) {
      return 'failed';
    }
    return 'text';
  } catch {
    // 标准接口明确拒绝时直接报告失败，不再尝试其他写入途径。
    return 'failed';
  }
}

function siteImage(src: string) {
  if (!src.trim()) return null;
  const url = new URL(src, window.location.href);
  const allowedOrigin = url.origin === window.location.origin || url.origin === getPublicEnv().assetCdnOrigin;
  return allowedOrigin && /^https?:$/.test(url.protocol) && !url.username && !url.password
    ? url.href : null;
}

export async function copyLink(src: string): Promise<'link' | 'failed'> {
  try {
    const url = siteImage(src);
    return url && (await copyText(url)) === 'text' ? 'link' : 'failed';
  } catch {
    return 'failed';
  }
}

export async function copyImage(image: HTMLImageElement): Promise<'image' | 'failed'> {
  try {
    const clipboard = navigator.clipboard;
    if (!clipboard?.write || typeof ClipboardItem === 'undefined' || ClipboardItem.supports?.('image/png') === false
      || !image.complete || !image.naturalWidth || !image.naturalHeight
      || !siteImage(image.currentSrc || image.src)) return 'failed';

    // 从已加载原图取像素，不重复请求。跨域污染、内存不足和编码失败均返回失败。
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) return 'failed';
    context.drawImage(image, 0, 0);
    const png = new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => {
        // 编码结束后立即释放离屏画布像素缓冲。
        canvas.width = 0;
        canvas.height = 0;
        if (blob?.type === 'image/png' && blob.size) resolve(blob);
        else reject(new Error('无法编码 PNG'));
      }, 'image/png');
    });
    // 用户激活仍有效时立即提交写入。即使浏览器同步拒绝，也处理稍后到达的编码错误。
    const encoded = png.then(() => 'image' as const, () => 'failed' as const);
    await clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return encoded;
  } catch {
    return 'failed';
  }
}
