import '@/styles/fonts.css'
import '@/styles/globals.css'
import '@/styles/callout.css'
import '@/styles/content-link.css'
import '@/styles/image-lightbox.css'
import { preload } from 'react-dom'
import publication from '@generated/version.json'
import { ThemeProvider } from '@/providers/ThemeProvider'
import type { Metadata } from 'next'
import { analyticsEnabled } from '@/lib/config/analytics'
import { getPublicEnv } from '@/lib/config/env'
import { siteMapEntries } from '@/lib/content/routes'
import { getCatalog, getPublicationVersion, getSearchDefaults } from '@/lib/content/server'
import SiteAnalytics from '@/components/layout/SiteAnalytics'
import SiteNavigation from '@/components/layout/SiteNavigation'
import SkipLink from '@/components/layout/SkipLink'
import { siteDescription, siteName, siteTitle, siteUrl } from '@/lib/config/site'
import { themeColors, themeScript } from '@/lib/config/theme'

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  applicationName: siteName,
  title: siteTitle,
  description: siteDescription,
  alternates: {
    canonical: '/',
  },
  authors: [{ name: siteName, url: siteUrl }],
  creator: siteName,
  publisher: siteName,
  openGraph: {
    title: siteTitle,
    description: siteDescription,
    url: '/',
    siteName,
    images: [publication.siteImage],
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: siteTitle,
    description: siteDescription,
    images: [publication.siteImage],
  },
  icons: {
    icon: [
      { url: '/favicon.ico' },
      { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' }
    ],
    apple: {
      url: '/apple-touch-icon.png',
      sizes: '180x180',
      type: 'image/png'
    },
    other: [
      {
        rel: 'manifest',
        url: '/site.webmanifest',
      },
    ],
  }
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const { assetCdnOrigin } = getPublicEnv();
  preload('/fonts/public-sans-latin.woff2', { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' });
  return (
    <html lang="en" data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        {/* 找不到附件时，错误页也需要文档级约束。禁止嵌套的响应头覆盖所有路径。 */}
        <meta httpEquiv="Content-Security-Policy" content="base-uri 'self'; object-src 'none'" />
        <link rel="preconnect" href={assetCdnOrigin} crossOrigin="anonymous" />
        <script dangerouslySetInnerHTML={{ __html: themeScript() }} />
        <noscript><meta name="theme-color" content={themeColors.light} /></noscript>
      </head>
      <body>
        <ThemeProvider>
          <SkipLink />
          <header className="w-full box-border py-6 compact:py-[15px]">
            <SiteNavigation
              revision={
                process.env.NODE_ENV === 'development'
                  ? getPublicationVersion().revision
                  : getPublicationVersion().revision.slice(0, 12)
              }
              defaultItems={getSearchDefaults()}
            />
          </header>
          {children}
          {analyticsEnabled && <SiteAnalytics paths={siteMapEntries(getCatalog()).map(item => new URL(item.url).pathname)} />}
        </ThemeProvider>
      </body>
    </html>
  )
}
