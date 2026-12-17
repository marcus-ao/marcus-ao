"use client";

import Link from 'next/link';
import { usePathname } from 'next/navigation';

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

  return (
    <>
      {navItems.map(item => {
        const isActive = isActivePath(pathname, item.href);

        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={false}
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
