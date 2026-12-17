'use client';

import React from 'react';
import RecoveryPage, { type BoundaryProps } from '@/components/common/RecoveryPage';

export default function PageError({ reset, retry }: BoundaryProps) {
  return (
    <>
      <meta name="robots" content="noindex" />
      <RecoveryPage onRetry={retry ?? reset} />
    </>
  );
}
