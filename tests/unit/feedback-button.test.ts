import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  applyFeedbackState,
  FeedbackButton,
  toFeedbackState,
  type FeedbackButtonProps,
} from '@/components/ui/feedback-button';
import { FEEDBACK_COPY_ICON_PATHS, renderCopyIconStackHtml } from '@/lib/utils/feedback-state';

// 编译期静态锁死：FeedbackButtonProps 禁止暴露 asChild（避免与图标+文案双子节点触发 Radix Slot 异常）。
type AssertNoAsChild = 'asChild' extends keyof FeedbackButtonProps ? never : true;
const assertNoAsChild: AssertNoAsChild = true;

test('FeedbackButton 输出统一的柔雾语义属性、忙态、扎实字重与共用图标叠层', () => {
  assert.equal(assertNoAsChild, true);
  const idle = renderToStaticMarkup(React.createElement(FeedbackButton, { type: 'button' }, 'Copy email'));
  assert.match(idle, /data-feedback-surface="tinted"/);
  assert.match(idle, /data-feedback-state="idle"/);
  assert.match(idle, /font-\[650\]/);
  assert.match(idle, /feedback-content-track/);

  const pending = renderToStaticMarkup(
    React.createElement(FeedbackButton, { type: 'button', state: 'pending' }, 'Copying…'),
  );
  assert.match(pending, /aria-busy="true"/);
  assert.match(pending, /aria-disabled="true"/);

  const success = renderToStaticMarkup(
    React.createElement(
      FeedbackButton,
      { type: 'button', state: 'success', iconPreset: 'copy', animateLabel: true, 'data-state': 'copied' } as never,
      'Copied',
    ),
  );
  assert.match(success, /data-feedback-state="success"/);
  assert.match(success, /data-state="copied"/);
  assert.match(success, /feedback-icon-stack/);
  assert.match(success, /aria-hidden="true"/);
  assert.match(success, /feedback-check-path/);
  assert.match(success, /feedback-label-animated/);
  assert.ok(success.includes(FEEDBACK_COPY_ICON_PATHS.copyPath));
  assert.ok(success.includes(FEEDBACK_COPY_ICON_PATHS.checkPath));
  assert.ok(success.includes(FEEDBACK_COPY_ICON_PATHS.crossPath));

  // 原生代码块复制图标叠层与 React 组件严格共用同一套 SVG 路径定义。
  const domHtml = renderCopyIconStackHtml({ idle: 1.95, success: 2.4, failed: 2.1 });
  assert.ok(domHtml.includes(FEEDBACK_COPY_ICON_PATHS.copyPath));
  assert.ok(domHtml.includes(FEEDBACK_COPY_ICON_PATHS.checkPath));
  assert.ok(domHtml.includes(FEEDBACK_COPY_ICON_PATHS.crossPath));
  assert.match(domHtml, /stroke-width="1\.95"/);
  assert.match(domHtml, /stroke-width="2\.4"/);
});

test('applyFeedbackState 与 toFeedbackState 按统一契约映射状态', () => {
  assert.equal(toFeedbackState('idle'), 'idle');
  assert.equal(toFeedbackState('pending'), 'pending');
  assert.equal(toFeedbackState('copied'), 'success');
  assert.equal(toFeedbackState('success'), 'success');
  assert.equal(toFeedbackState('failed'), 'failed');

  const dataset: Record<string, string> = {};
  const fakeEl = { dataset } as unknown as HTMLElement;

  applyFeedbackState(fakeEl, 'success', 'ghost');
  assert.equal(dataset.feedbackSurface, 'ghost');
  assert.equal(dataset.feedbackState, 'success');

  applyFeedbackState(fakeEl, 'failed', 'tinted');
  assert.equal(dataset.feedbackSurface, 'tinted');
  assert.equal(dataset.feedbackState, 'failed');

  applyFeedbackState(fakeEl, 'idle', 'ghost');
  assert.equal(dataset.feedbackSurface, 'ghost');
  assert.equal('feedbackState' in dataset, false);
});
