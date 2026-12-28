'use client';

import { useEffect, useRef } from 'react';

export default function ReadingProgress() {
  const progressBarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let frame = 0;

    const updateProgress = () => {
      const scrollTop = window.scrollY;
      const scrollHeight = document.documentElement.scrollHeight - window.innerHeight;
      const nextProgress = scrollHeight > 0 ? Math.min(100, Math.max(0, (scrollTop / scrollHeight) * 100)) : 0;
      if (progressBarRef.current) {
        progressBarRef.current.style.transform = `scaleX(${nextProgress / 100})`;
      }
    };

    const scheduleUpdate = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        updateProgress();
      });
    };

    updateProgress();
    // 字体落定、懒图解码、长代码和目录展开都可能只改变正文高度。
    const observer = new ResizeObserver(scheduleUpdate);
    observer.observe(document.body);
    const article = document.querySelector('[data-slot="article-content"], .article-content');
    if (article) observer.observe(article);
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate);

    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
    };
  }, []);

  return (
    <div
      data-slot="reading-progress"
      className="pointer-events-none fixed top-0 right-0 left-0 z-[1100] h-[3px] bg-transparent"
      aria-hidden="true"
    >
      <div
        ref={progressBarRef}
        className="h-full w-full origin-left [transform:scaleX(0)] bg-primary transition-transform duration-[120ms] ease-linear will-change-transform"
      />
    </div>
  );
}
