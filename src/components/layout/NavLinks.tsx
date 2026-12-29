"use client";

import { useEffect, type MouseEvent } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  armListScrollRestore,
  armListScrollTop,
  canRestoreSectionReturn,
  clearListScrollSnapshot,
  clearNavReturnSection,
  clearPendingListScrollRestore,
  getListScrollSnapshot,
  isListPath,
  isPlainPrimaryClick,
  isSectionListPath,
  parentSectionForArticle,
  syncNavigationPath,
} from '@/lib/utils/list-scroll';

const navItems = [
  { label: 'Home', href: '/' },
  { label: 'Blog', href: '/blog' },
  { label: 'Share', href: '/share' },
];

function isActivePath(pathname: string, href: string): boolean {
  if (href === '/') {
    return pathname === '/';
  }

  return pathname === href || pathname.startsWith(`${href}/`);
}

export default function NavLinks() {
  const pathname = usePathname() ?? '';

  useEffect(() => {
    syncNavigationPath(pathname);
  }, [pathname]);

  // 浏览器后退/前进或触控板手势返回列表页时，自动触发对应列表的滚动位恢复。
  useEffect(() => {
    const handlePopState = () => {
      const targetPath = window.location.pathname;
      if (window.location.hash) {
        clearPendingListScrollRestore();
        return;
      }
      if (isListPath(targetPath) && getListScrollSnapshot(targetPath)) {
        armListScrollRestore(targetPath);
      } else {
        clearPendingListScrollRestore();
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleNavClick = (event: MouseEvent<HTMLAnchorElement>, href: string, isParentReturnLink: boolean) => {
    if (!isPlainPrimaryClick(event)) return;

    // 已在当前列表页再次点击对应栏目键：顺滑回顶并清除旧记录。
    if (pathname === href && isSectionListPath(href)) {
      event.preventDefault();
      clearListScrollSnapshot(href);
      if (window.scrollY > 0) {
        const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({
          top: 0,
          behavior: prefersReducedMotion ? 'instant' : 'smooth',
        });
      }
      return;
    }

    // 从子文章返回所属栏目：通过 scroll={false} 交由列表页首帧决定恢复原位还是回顶。
    if (isParentReturnLink) {
      if (canRestoreSectionReturn(pathname, href)) {
        armListScrollRestore(href);
      } else {
        armListScrollTop(href);
      }
      return;
    }

    // 跨栏目或首页切入：清空待恢复意图，按常规从顶部开始浏览。
    clearPendingListScrollRestore();
    clearNavReturnSection();
  };

  return (
    <>
      {navItems.map(item => {
        const isActive = isActivePath(pathname, item.href);
        const isParentReturnLink = parentSectionForArticle(pathname) === item.href;

        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={false}
            scroll={!isParentReturnLink}
            onClick={event => handleNavClick(event, item.href, isParentReturnLink)}
            aria-current={isActive ? 'page' : undefined}
            className={`mr-5 whitespace-nowrap no-underline transition-colors duration-200 ease-[var(--ease-standard)] hover:text-primary focus-visible:text-primary narrow:mr-[15px] narrow:text-[0.9rem] ${isActive ? 'text-primary' : 'text-foreground'}`}
          >
            {item.label}
          </Link>
        );
      })}
    </>
  );
}
