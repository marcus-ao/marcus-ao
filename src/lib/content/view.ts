import { parseFragment, serialize, type DefaultTreeAdapterMap } from 'parse5';
import { siteUrl } from '@/lib/config/site';
import type { Post } from './model';

/** 仅对站内 `/` 开头的本地封面拼接版本查询串，严禁污染 `https://` R2 远程封面。 */
export function applyCoverImageQuery(posts: Post[], imageQuery: string): void {
  for (const post of posts) {
    if (post.image.startsWith('/')) post.image += imageQuery;
  }
}

/** 仅在开发模式下为站内 `/` 开头的本地正文图追加 `?rev=...`，绝不截断 `https://` R2 远程图片 Origin。 */
export function applyDevImageRevision(contentHtml: string, revision: string): string {
  const root = parseFragment(contentHtml);
  const rev = revision.slice(0, 12);
  function updateImage(node: DefaultTreeAdapterMap['node']) {
    if ('tagName' in node && node.tagName === 'img') {
      const src = node.attrs.find(attr => attr.name === 'src');
      if (src && src.value.startsWith('/')) {
        const url = new URL(src.value, siteUrl);
        url.searchParams.set('rev', rev);
        src.value = url.pathname + url.search + url.hash;
      }
    }
    if ('childNodes' in node) node.childNodes.forEach(updateImage);
  }
  updateImage(root);
  return serialize(root);
}
