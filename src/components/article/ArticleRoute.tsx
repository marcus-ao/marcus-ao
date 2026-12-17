import '@/styles/prose.css';
import { notFound } from 'next/navigation';
import { type Section } from '@/lib/content/model';
import { articleFor, articleParams } from '@/lib/content/routes';
import { getBody } from '@/lib/content/article-body';
import { getCatalog } from '@/lib/content/server';
import { createPageMetadata } from '@/lib/utils/metadata';
import { siteName } from '@/lib/config/site';
import ArticlePageShell from './ArticlePageShell';

export type ArticleProps = { params: Promise<{ slug: string[] }> };

export function paramsFor(section: Section) {
  return articleParams(getCatalog(), section).map(({ slug }) => ({ slug }));
}

function resolveArticle(section: Section, slug: string[]) {
  const catalog = getCatalog();
  const post = articleFor(catalog, section, slug);
  if (!post) notFound();
  return { post, catalog };
}

export async function articleMetadata(section: Section, { params }: ArticleProps) {
  const { post } = resolveArticle(section, (await params).slug);
  return createPageMetadata({
    title: post.title + ' - ' + siteName,
    description: post.description || (post.locale === 'zh-CN' ? 'Marcus Ao 的一篇笔记。' : 'A note by Marcus Ao.'),
    type: 'article',
    publishedTime: post.date,
    modifiedTime: post.updated,
    url: post.canonical,
    locale: post.locale,
    images: [post.og],
  });
}

export async function ArticleRoute({ section, params }: ArticleProps & { section: Section }) {
  const { post, catalog } = resolveArticle(section, (await params).slug);
  return <ArticlePageShell post={post} body={getBody(catalog, post)} adjacent={catalog.adjacent(post)} />;
}
