export type FeedbackState = 'idle' | 'pending' | 'success' | 'failed';
export type FeedbackSurface = 'tinted' | 'ghost';

/** 复制反馈三态共用的静态 SVG 几何定义（React 组件与原生代码块控件共用同一来源）。 */
export const FEEDBACK_COPY_ICON_PATHS = {
  copyRect: { x: '9', y: '9', width: '11', height: '11', rx: '2' },
  copyPath: 'M5 15V5a2 2 0 0 1 2-2h10',
  checkPath: 'M20 6 9 17l-5-5',
  crossPath: 'M18 6 6 18M6 6l12 12',
} as const;

export function toFeedbackState(state: 'idle' | 'pending' | 'copied' | 'success' | 'failed'): FeedbackState {
  if (state === 'copied' || state === 'success') return 'success';
  if (state === 'failed') return 'failed';
  if (state === 'pending') return 'pending';
  return 'idle';
}

/** 为非 React 托管的原生 DOM 控件生成与 FeedbackButton 完全一致的三层静态 SVG 叠层。 */
export function renderCopyIconStackHtml(strokes?: { idle?: number; success?: number; failed?: number }): string {
  const idleStroke = strokes?.idle ?? 1.95;
  const successStroke = strokes?.success ?? 2.4;
  const failedStroke = strokes?.failed ?? 2.1;
  const { copyRect, copyPath, checkPath, crossPath } = FEEDBACK_COPY_ICON_PATHS;
  return (
    '<span class="feedback-icon-stack">'
    + `<svg class="feedback-icon-layer" data-icon="idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${idleStroke}" stroke-linecap="round" stroke-linejoin="round"><rect x="${copyRect.x}" y="${copyRect.y}" width="${copyRect.width}" height="${copyRect.height}" rx="${copyRect.rx}"/><path d="${copyPath}"/></svg>`
    + `<svg class="feedback-icon-layer" data-icon="success" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${successStroke}" stroke-linecap="round" stroke-linejoin="round"><path class="feedback-check-path" d="${checkPath}"/></svg>`
    + `<svg class="feedback-icon-layer" data-icon="failed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${failedStroke}" stroke-linecap="round" stroke-linejoin="round"><path d="${crossPath}"/></svg>`
    + '</span>'
  );
}

/**
 * 命令式 DOM 状态同步辅助（供代码块复制按钮、图片灯箱等非 React 托管控件复用与 FeedbackButton 相同的视觉契约）。
 */
export function applyFeedbackState(
  element: HTMLElement,
  state: FeedbackState,
  surface: FeedbackSurface = 'ghost',
) {
  element.dataset.feedbackSurface = surface;
  if (state === 'idle') {
    delete element.dataset.feedbackState;
  } else {
    element.dataset.feedbackState = state;
  }
}
