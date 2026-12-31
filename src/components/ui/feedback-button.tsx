'use client';

import * as React from 'react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils/cn';
import {
  applyFeedbackState,
  FEEDBACK_COPY_ICON_PATHS,
  toFeedbackState,
  type FeedbackState,
  type FeedbackSurface,
} from '@/lib/utils/feedback-state';

export { applyFeedbackState, toFeedbackState, type FeedbackState, type FeedbackSurface };

export type FeedbackIconPreset = 'copy';

export type FeedbackButtonProps = Omit<ButtonProps, 'variant' | 'asChild'> & {
  /** 当前交互反馈状态：控制柔雾主态 / 成功态 / 失败态配色与无障碍忙态。 */
  state?: FeedbackState;
  /** 默认底面形态：tinted 为柔雾浅紫主按钮，ghost 为透明图标按钮并在反馈态切入柔雾底。 */
  surface?: FeedbackSurface;
  /** 内置对称图标形变预设：copy 提供 Copy -> Check（一笔勾出）/ Cross 丝滑叠层交替。 */
  iconPreset?: FeedbackIconPreset;
  /** 状态切换后为文案启用轻浮入关键帧，并在独立外层用 FLIP 平滑衔接居中位移。 */
  animateLabel?: boolean;
};

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

function readCurrentTranslateX(el: HTMLElement): number {
  const transform = getComputedStyle(el).transform;
  if (!transform || transform === 'none') return 0;
  try {
    return new DOMMatrixReadOnly(transform).m41;
  } catch {
    return 0;
  }
}

function CopyIconStack() {
  const { copyRect, copyPath, checkPath, crossPath } = FEEDBACK_COPY_ICON_PATHS;
  return (
    <span className="feedback-icon-stack" aria-hidden="true">
      <svg
        className="feedback-icon-layer"
        data-icon="idle"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.05"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect
          x={copyRect.x}
          y={copyRect.y}
          width={copyRect.width}
          height={copyRect.height}
          rx={copyRect.rx}
        />
        <path d={copyPath} />
      </svg>
      <svg
        className="feedback-icon-layer"
        data-icon="success"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path className="feedback-check-path" d={checkPath} />
      </svg>
      <svg
        className="feedback-icon-layer"
        data-icon="failed"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={crossPath} />
      </svg>
    </span>
  );
}

/**
 * 全站统一的柔雾反馈按钮组件：
 * - 统一主操作柔雾浅紫、成功柔雾浅绿与失败柔雾浅红配色；
 * - 强制扎实字重（650）与同色微描边，防止淡底色下文字发虚或偏细；
 * - 可选对称图标位叠层形变与对勾勾出动效，并在独立外层用 FLIP 平滑衔接不同文案长度带来的居中位移。
 */
export function FeedbackButton({
  state = 'idle',
  surface = 'tinted',
  iconPreset,
  animateLabel = false,
  className,
  children,
  ...props
}: FeedbackButtonProps) {
  const pending = state === 'pending';
  const visualState = state === 'success' || state === 'failed' ? state : 'idle';
  const labelKey = typeof children === 'string' ? children : visualState;

  const trackRef = React.useRef<HTMLSpanElement>(null);
  const prevTargetLeftRef = React.useRef<number | null>(null);
  const prevKeyRef = React.useRef<string>(labelKey);
  const flipAnimRef = React.useRef<Animation | null>(null);

  useIsomorphicLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    const currentOffset = flipAnimRef.current ? readCurrentTranslateX(track) : 0;
    const prevTarget = prevTargetLeftRef.current;
    const keyChanged = prevKeyRef.current !== labelKey;

    flipAnimRef.current?.cancel();
    flipAnimRef.current = null;

    // 使用相对按钮自身的 offsetLeft，避免受弹窗开场缩放或按钮按压 scale(0.982) 干扰。
    const naturalLeft = track.offsetLeft;
    prevTargetLeftRef.current = naturalLeft;
    prevKeyRef.current = labelKey;

    if (!animateLabel || !keyChanged || prevTarget === null) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const visualFromLeft = prevTarget + currentOffset;
    const deltaX = visualFromLeft - naturalLeft;
    if (Math.abs(deltaX) <= 0.5 || typeof track.animate !== 'function') return;

    const anim = track.animate(
      [{ transform: `translateX(${deltaX}px)` }, { transform: 'translateX(0px)' }],
      { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    flipAnimRef.current = anim;
    anim.onfinish = () => {
      if (flipAnimRef.current === anim) flipAnimRef.current = null;
    };
  }, [labelKey, animateLabel]);

  React.useEffect(() => {
    const syncBase = () => {
      const track = trackRef.current;
      if (!track || flipAnimRef.current) return;
      prevTargetLeftRef.current = track.offsetLeft;
    };
    window.addEventListener('resize', syncBase);
    return () => {
      window.removeEventListener('resize', syncBase);
      flipAnimRef.current?.cancel();
      flipAnimRef.current = null;
    };
  }, []);

  return (
    <Button
      variant={surface === 'tinted' ? 'default' : 'ghost'}
      data-state={state}
      {...props}
      data-feedback-surface={surface}
      data-feedback-state={state}
      aria-disabled={pending || props['aria-disabled']}
      aria-busy={pending || props['aria-busy']}
      className={cn(
        'relative font-[650] tracking-[-0.006em]',
        state !== 'idle' && state !== 'pending' && 'shadow-none',
        className,
      )}
    >
      <span ref={trackRef} className="feedback-content-track">
        {iconPreset === 'copy' && <CopyIconStack />}
        {children !== undefined && (
          <span
            key={animateLabel ? visualState : 'static'}
            className={animateLabel ? 'feedback-label-animated' : undefined}
          >
            {children}
          </span>
        )}
      </span>
    </Button>
  );
}
