import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Resource } from '@/lib/content/assets';
import { digest } from '@/lib/content/catalog';
import { retiredBytes, retiredPath } from '@/lib/content/retired';
import { routeSegment } from '@/lib/content/routes';

export const dynamic = 'force-static';
export const dynamicParams = false;

async function downloads() {
  const file = path.join(process.cwd(), 'build/content/resources.json');
  const inventory: Resource[] = JSON.parse(await readFile(file, 'utf8'));
  return inventory.filter(item => item.origin === 'local' && item.uses.includes('download'));
}

export async function generateStaticParams() {
  return (await downloads()).map(item => ({ file: item.key.split('/') }));
}

// 响应头只随获准的文件字节生成。URL 的不同拼写和 404 不能改变下载策略。
export async function GET(_request: Request, { params }: { params: Promise<{ file: string[] }> }) {
  const segments = (await params).file.map(routeSegment);
  const item = segments.every(Boolean) && (await downloads()).find(entry => entry.key === segments.join('/'));
  if (!item || retiredPath(item.key)) return new Response(null, { status: 404 });
  const data = await readFile(path.join(process.cwd(), 'build/content/downloads', item.key));
  if (digest(data) !== item.sha256 || retiredBytes(item.sha256)) throw new Error('附件摘要与已批准的发布清单不符');
  const isTextMime = item.mime.startsWith('text/') || item.mime === 'application/json' || item.mime === 'application/xml';
  return new Response(new Uint8Array(data), {
    headers: {
      'Content-Type': isTextMime ? item.mime + '; charset=utf-8' : item.mime,
      'Content-Disposition': 'attachment',
      'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}
