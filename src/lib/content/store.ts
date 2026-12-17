import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createManifest, digest } from './catalog';
import { postKey, type ArticleBody, type Post } from './model';

/** 只写本次构建的非公开暂存目录。正文按成品摘要命名，清单最后落盘。 */
export async function writeCollection(dir: string, posts: Post[], bodies: Map<string, ArticleBody>, assetRevision: string) {
  const bodyDir = path.join(dir, 'bodies');
  await mkdir(bodyDir, { recursive: true });
  const references = new Map<string, string>();
  const written = new Set<string>();
  for (const post of posts) {
    const key = postKey(post);
    const entry = bodies.get(key);
    if (!entry) throw new Error(key + ' [body] 已发布文章缺少正文');
    const data = JSON.stringify({ contentHtml: entry.contentHtml, toc: entry.toc, hasMath: entry.hasMath });
    const hash = digest(data);
    if (!written.has(hash)) {
      await writeFile(path.join(bodyDir, hash + '.json'), data, { flag: 'wx' });
      written.add(hash);
    }
    references.set(key, hash);
  }
  const manifest = createManifest(posts, references, assetRevision);
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest), { flag: 'wx' });
  return manifest;
}
