'use client';

import {
  useEffect,
  useRef,
  type ImgHTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/utils/cn';
import { getLightboxLabels, openImageLightbox } from '@/lib/utils/image-lightbox';
import { hasOpenModal } from '@/lib/utils/modal-controller';

export type ZoomableImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  src: string;
  alt: string;
  caption?: ReactNode;
  locale?: string;
  figureClassName?: string;
  linkClassName?: string;
};

/**
 * 全站通用可缩放图片组件：
 * 保留静态 <a> + <img> 渐进增强语义（无脚本仍可打开原图），点击后直接复用站内统一灯箱预览。
 */
export function ZoomableImage({
  src,
  alt,
  caption,
  locale = 'en',
  className,
  figureClassName,
  linkClassName,
  loading = 'lazy',
  decoding = 'async',
  ...imgProps
}: ZoomableImageProps) {
  const triggerRef = useRef<HTMLAnchorElement>(null);
  const closeRef = useRef<(() => void) | null>(null);
  const labels = getLightboxLabels(locale);

  useEffect(() => () => {
    closeRef.current?.();
    closeRef.current = null;
  }, []);

  const handleOpen = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented
      || event.button !== 0
      || event.shiftKey
      || event.altKey
      || event.ctrlKey
      || event.metaKey
      || hasOpenModal()
    ) {
      return;
    }
    event.preventDefault();
    const trigger = triggerRef.current;
    closeRef.current = openImageLightbox({
      src: trigger?.href || src,
      alt,
      locale,
      returnFocus: trigger,
      onClose: () => {
        closeRef.current = null;
      },
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLAnchorElement>) => {
    if (
      event.key !== ' '
      || event.repeat
      || event.altKey
      || event.ctrlKey
      || event.metaKey
      || event.shiftKey
      || event.nativeEvent.isComposing
    ) {
      return;
    }
    event.preventDefault();
    triggerRef.current?.click();
  };

  const content = (
    <a
      ref={triggerRef}
      href={src}
      className={cn('zoomable-image', linkClassName)}
      aria-label={[labels.show, alt].filter(Boolean).join(' · ')}
      aria-haspopup="dialog"
      onClick={handleOpen}
      onKeyDown={handleKeyDown}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        loading={loading}
        decoding={decoding}
        className={className}
        {...imgProps}
      />
    </a>
  );

  if (caption) {
    return (
      <figure className={cn('zoomable-figure', figureClassName)}>
        {content}
        <figcaption>{caption}</figcaption>
      </figure>
    );
  }

  return content;
}

export default ZoomableImage;
