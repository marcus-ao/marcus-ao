import { ArticleRoute, articleMetadata, paramsFor, type ArticleProps } from '@/components/article/ArticleRoute';

export const dynamicParams = false;

export function generateStaticParams() {
  return paramsFor('blog');
}

export function generateMetadata(props: ArticleProps) {
  return articleMetadata('blog', props);
}

export default function Page({ params }: ArticleProps) {
  return <ArticleRoute section="blog" params={params} />;
}
