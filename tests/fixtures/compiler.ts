import { compile, type Resolver } from '@/lib/content/markdown';
import { parseSource } from '@/lib/content/source';

// 仅用于孤立 Markdown 行为测试，真实资源批准与实际尺寸在 assets 及 HTTP 测试中验证。
export const sampleResolver: Resolver = async ({ url, role }) => role === 'image'
  ? { href: '/content/blog/' + url, width: 20, height: 10 }
  : { href: url };

export function markdownToHtml(body: string) {
  const raw = ['---', 'status: published', 'title: Demo', 'date: 2024-02-29', '---', '', body].join('\n');
  const source = parseSource('blog/test.md', raw)!;
  return compile(source, [source], sampleResolver);
}
