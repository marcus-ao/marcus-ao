'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { openImageLightbox, type ImageLightboxController } from '@/lib/utils/image-lightbox';
import { hasOpenModal } from '@/lib/utils/modal-controller';

export type ImageLightboxProps = {
  open: boolean;
  src: string;
  alt?: string;
  locale?: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
};

/**
 * 声明式受控图片灯箱组件：
 * - 打开状态与内部销毁分离：切换 src / alt / locale、父组件主动关闭、组件卸载或 StrictMode 重建均不误触发 onClose；
 * - 仅在用户点击关闭、点击遮罩或按 Escape 退出时触发一次 onClose。
 */
export function ImageLightbox({
  open,
  src,
  alt = '',
  locale = 'en',
  returnFocusRef,
  onClose,
}: ImageLightboxProps) {
  const onCloseRef = useRef(onClose);
  const latestPropsRef = useRef({ src, alt, locale });
  const controllerRef = useRef<ImageLightboxController | null>(null);
  const hasSrc = Boolean(src);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    latestPropsRef.current = { src, alt, locale };
    if (open && src && controllerRef.current) {
      controllerRef.current.update({ src, alt, locale });
    }
  }, [open, src, alt, locale]);

  useEffect(() => {
    if (!open || !hasSrc || hasOpenModal()) return;
    const current = latestPropsRef.current;
    const controller = openImageLightbox({
      src: current.src,
      alt: current.alt,
      locale: current.locale,
      returnFocus: returnFocusRef?.current ?? null,
      onClose: () => {
        controllerRef.current = null;
        onCloseRef.current();
      },
    });
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [open, hasSrc, returnFocusRef]);

  return null;
}

export default ImageLightbox;
