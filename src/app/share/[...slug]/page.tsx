import { ArticleRoute, articleMetadata, paramsFor, type ArticleProps } from '@/components/article/ArticleRoute';

export const dynamicParams = false;

export function generateStaticParams() {
  return paramsFor('share');
}

export function generateMetadata(props: ArticleProps) {
  return articleMetadata('share', props);
}

export default function Page({ params }: ArticleProps) {
  return <ArticleRoute section="share" params={params} />;
}
