import { readFileSync } from 'node:fs';
import { siteUrl } from '@/lib/config/site';

// 所有已发布条目均为站内 Markdown，均进入详情、相邻导航、OG、站点地图、栏目、标签和搜索。
// 测试只从源树读取合成材料，预期结果单列，避免把被测生成器的结果当成正确答案。
type Entry = {
  section: 'blog' | 'share';
  slug: string;
  href: string;
  canonical: string;
  readingTime: number;
  locale: 'zh-CN' | 'en-US';
  title: string;
  description: string;
  date: string;
  updated?: string;
  tags: string[];
  image: string;
};

const path = '/blog/%E7%AC%94%E8%AE%B0/%E5%85%A5%E9%97%A8%20%E4%B8%80';
const sharedImage = '/content/blog/shared/cover.webp';
const publicImage = readFileSync(new URL('../../public/pics/nighthawks.webp', import.meta.url));

export const expectedEntries: Entry[] = [
  {
    section: 'blog', slug: '笔记/入门 一', locale: 'zh-CN',
    href: path, canonical: new URL(path, siteUrl).href, readingTime: 1,
    title: '入门一', description: '第一篇', date: '2024-03-02', updated: '2024-03-03',
    tags: ['合集', '入门'], image: sharedImage,
  },
  {
    section: 'share', slug: 'reading-list', locale: 'en-US',
    href: '/share/reading-list', canonical: new URL('/share/reading-list', siteUrl).href,
    readingTime: 1, title: 'A reading list', description: 'Recommended essays',
    date: '2024-03-01', tags: ['合集'], image: sharedImage,
  },
  {
    section: 'share', slug: 'notes/no_cover', locale: 'zh-CN',
    href: '/share/notes/no_cover', canonical: new URL('/share/notes/no_cover', siteUrl).href,
    readingTime: 1, title: '无封面', description: '阅读随笔', date: '2024-02-29',
    tags: ['随笔'], image: '/pics/nighthawks.webp',
  },
];

export const expectedDownloads = [
  '/content/blog/%E7%AC%94%E8%AE%B0/files/%E7%A4%BA%E4%BE%8B%20%E6%95%B0%E6%8D%AE.csv?download=1#row=2',
] as const;

function article(header: string, body: string) {
  return ['---', 'status: published', header, '---', '', body, ''].join('\n');
}

export const publicationSources = {
  'blog/笔记/入门 一.md': article([
    'title: 入门一', 'description: 第一篇', 'date: "2024-03-02"', 'updated: "2024-03-03"',
    'locale: zh-CN', 'tags: [合集, " 合集 ", 入门]', 'image: ' + sharedImage,
  ].join('\n'), [
    '站内正文', '', '[下载][sample]', '', '[sample]: <files/示例 数据.csv?download=1#row=2>', '',
    '````md', '**"name"**', '![示例](my pic.png)', '```', '````',
  ].join('\n')),
  'blog/笔记/files/示例 数据.csv': 'id,value\n1,"line one\nline two"\n',
  'blog/shared/cover.webp': publicImage,
  'share/reading-list.md': article([
    'title: A reading list', 'description: Recommended essays', 'date: "2024-03-01"',
    'locale: en-US', 'tags: [合集]', 'image: ' + sharedImage,
  ].join('\n'), 'Notes on essays and books.'),
  'share/notes/no_cover.md': article([
    'title: 无封面', 'description: 阅读随笔', 'date: "2024-02-29"', 'tags: [随笔]',
  ].join('\n'), '随笔正文'),
  'share/draft.md': [
    '---', 'status: draft', 'title: 未公开随笔', 'date: "2024-03-04"', 'tags: [草稿独有]',
    '---', '', '[私人附件](draft-only.csv)', '',
  ].join('\n'),
  'share/draft-only.csv': 'id,value\n1,DRAFT_ONLY\n',
  'share/.hidden.md': article('title: 隐藏文章\ndate: "2024-03-05"\ntags: [隐藏标签]', '隐藏正文'),
  'share/orphan.webp': publicImage,
} satisfies Record<string, string | Buffer>;

// 每个反例单独叠加在成功输入上，确保早期的校验失败不会遮住后续错误。
export const rejectedSources = {
  'blog/invalid-date.md': article('title: 非法日期\ndate: "2025-02-29"\ntags: [反例]', '日期无效'),
  'blog/missing-file.md': article('title: 失效附件\ndate: "2025-02-28"\ntags: [反例]', '[下载](missing.csv)'),
  'blog/external-post.md': article('title: 外链文章\ndate: "2025-02-27"\nexternal: https://example.invalid/post', 'External Notion article.'),
};
