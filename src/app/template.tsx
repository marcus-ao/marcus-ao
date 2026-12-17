"use client";

import { useLayoutEffect, useRef, type ReactNode } from 'react';

let firstPageMounted = false;

export default function Template({ children }: { children: ReactNode }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    // 模板在路由切换时重新挂载。首屏和严格模式的重复执行均不重播入场动画。
    if (mounted.current) return;
    mounted.current = true;
    if (firstPageMounted) wrapper.current?.setAttribute('data-enter', '');
    firstPageMounted = true;
  }, []);

  return <div className="route-transition" ref={wrapper}>{children}</div>;
}
