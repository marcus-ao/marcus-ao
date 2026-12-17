'use client';

import { useCallback } from 'react';
import { Analytics, type BeforeSendEvent } from '@vercel/analytics/react';
import { publicPageView } from '@/lib/config/analytics';

export default function SiteAnalytics({ paths }: { paths: string[] }) {
  const beforeSend = useCallback(
    (event: BeforeSendEvent) => publicPageView(event, window.location.origin, paths),
    [paths],
  );
  return <Analytics beforeSend={beforeSend} />;
}
