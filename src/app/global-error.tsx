'use client';

import React from 'react';
import RecoveryPage, { type BoundaryProps } from '@/components/common/RecoveryPage';

// 根布局也可能失败。此处不依赖站点导航、主题上下文或自托管字体。
export default function GlobalError({ reset, retry }: BoundaryProps) {
  return (
    <html lang="en" style={{ colorScheme: 'light dark' }}>
      <head>
        <title>This page couldn’t load</title>
        <meta name="robots" content="noindex" />
      </head>
      <body style={{ fontFamily: 'system-ui, sans-serif', margin: '5vw' }}>
        <RecoveryPage onRetry={retry ?? reset} />
      </body>
    </html>
  );
}
