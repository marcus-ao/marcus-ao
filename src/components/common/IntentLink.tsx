"use client";

import Link from 'next/link';
import { useState, useSyncExternalStore, type ComponentProps } from 'react';

type Props = Pick<ComponentProps<typeof Link>, 'href' | 'className' | 'children' | 'lang'>;
// 仅在主输入设备无悬停能力或为粗指针（手机/平板）时使用视口预取，避免误伤触屏笔记本。
const touchQuery = '(hover: none), (pointer: coarse)';
let sharedMedia: MediaQueryList | undefined;
const listeners = new Set<() => void>();

function getMedia() {
  if (!sharedMedia) sharedMedia = window.matchMedia(touchQuery);
  return sharedMedia;
}

function handleChange() {
  for (const listener of listeners) listener();
}

function subscribe(notify: () => void) {
  const media = getMedia();
  if (listeners.size === 0) media.addEventListener('change', handleChange);
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (listeners.size === 0) media.removeEventListener('change', handleChange);
  };
}

const hasTouch = () => getMedia().matches;

// 桌面列表按悬停或键盘焦点预取。触屏没有悬停时间，保留 Next 的视口预取。
export default function IntentLink(props: Props) {
  const touch = useSyncExternalStore(subscribe, hasTouch, () => false);
  const [active, setActive] = useState(false);
  const prepare = () => setActive(true);
  return <Link {...props} prefetch={touch || active ? null : false} onMouseEnter={prepare} onFocus={prepare} />;
}
