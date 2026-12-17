import { ImageResponse } from 'next/og';
import { getCatalog } from '@/lib/content/server';
import { articleFor, articleParams } from '@/lib/content/routes';
import { cardColors, cardStyle, cardText } from '@/lib/og/og-card';
import { getOgFont } from '@/lib/og/og-font';

export const runtime = 'nodejs';
export const dynamic = 'force-static';
export const dynamicParams = false;

export function generateStaticParams() {
  return articleParams(getCatalog());
}

const imageSize = {
  width: 1200,
  height: 630,
};

const padding = 72;
const textWidth = imageSize.width - 2 * padding;

type Props = {
  params: Promise<{ section: string; slug: string[] }>;
};

export async function GET(_request: Request, { params }: Props) {
  const resolvedParams = await params;
  if (resolvedParams.section !== 'blog' && resolvedParams.section !== 'share') {
    return new Response('Not found', { status: 404 });
  }

  const post = articleFor(getCatalog(), resolvedParams.section, resolvedParams.slug);
  if (!post) return new Response('Not found', { status: 404 });

  const { title, label, subtitle } = cardText(post);
  const notoSerifScFont = await getOgFont();

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding,
          background: cardColors.background,
          color: cardColors.text,
          fontFamily: 'Noto Serif SC OG, Georgia, serif',
        }}
      >
        <div style={{ color: cardColors.accent, fontSize: 28, marginBottom: 24 }}>{label}</div>
        <div style={cardStyle(title, textWidth)}>{title}</div>
        {subtitle && <div style={{ marginTop: 28, color: cardColors.subtitle, ...cardStyle(subtitle, textWidth, true) }}>{subtitle}</div>}
      </div>
    ),
    {
      ...imageSize,
      fonts: [{ name: 'Noto Serif SC OG', data: notoSerifScFont, weight: 400, style: 'normal' }],
    },
  );
}
