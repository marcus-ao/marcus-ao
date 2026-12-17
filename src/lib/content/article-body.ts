import 'server-only';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { digest, type Catalog } from './catalog';
import { postKey, type Article, type ArticleBody } from './model';
import { applyDevImageRevision } from './view';

export function getBody(catalog: Catalog, post: Article): ArticleBody {
  const hash = catalog.manifest.bodies[postKey(post)];
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('正文引用无效，请重新生成内容');
  const data = readFileSync(path.join(process.cwd(), 'build/content/bodies', hash + '.json'), 'utf8');
  if (digest(data) !== hash) throw new Error('正文与清单不一致，请重新生成内容');
  const body: ArticleBody = JSON.parse(data);
  if (process.env.NODE_ENV === 'development') {
    body.contentHtml = applyDevImageRevision(body.contentHtml, catalog.manifest.revision);
  }
  return body;
}
