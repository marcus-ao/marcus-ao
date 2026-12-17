import React from 'react';
import type { Metadata } from 'next';
import RecoveryPage from '@/components/common/RecoveryPage';

// Next 会为缺页自动注入 noindex，不继承首页的规范地址。
export const metadata: Metadata = {
  title: '404 · Page not found',
  alternates: null,
};

export default function NotFound() {
  return <RecoveryPage />;
}
