import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { toPostDate } from '@/lib/utils/dates';
import { parseFrontmatter } from '@/lib/utils/frontmatter';
import { createAbsoluteUrl, createPostHref } from '@/lib/config/site';
import { defaultLocale, fallbackImage, sections, type DisplayFields, type ListedArticle, type Section } from './model';
import { compareKeys, safeSegments, validSegment } from './paths';

// 源文件名和原文只在编译阶段使用，不能展开到公开对象。
export type Source = { file: string; offset: number; post: ListedArticle; body: string };
const fields = new Set(['status', 'title', 'description', 'date', 'updated', 'locale', 'tags', 'image',
  'album', 'artist', 'albumDate']);
const externalPlaceholder = /^external\s+notion\s+article\.?$/i;

export function parseSource(file: string, markdown: string): Source | null {
  function fail(field: string, reason: string): never {
    throw new Error(`${file} [${field}] ${reason}`);
  }
  const [name, ...parts] = file.split('/');
  if (!sections.includes(name as Section) || !file.endsWith('.md')) fail('section', '栏目或扩展名无效');
  const section = name as Section;
  const segments = safeSegments(parts.join('/').slice(0, -3));
  if (!segments) fail('slug', '路径段为空、越界或编码不明确');
  // Next 以 .rsc 作为组件数据请求的后缀，同名 HTML 会被静默替换。
  if (segments.at(-1)?.endsWith('.rsc')) fail('slug', '末段使用了框架保留的 .rsc 后缀');
  const slug = segments.join('/');
  if (slug === '[...slug]') fail('slug', '与文章路由模板重名');
  const { data, content } = parseFrontmatter(markdown, file);
  const offset = markdown.slice(0, markdown.length - content.length).split('\n').length - 1;
  for (const key of Object.keys(data)) {
    if (key === 'external') fail('external', '本站仅服务本地 Markdown 文章，不再支持 external 外链字段');
    if (!fields.has(key)) fail(/^[a-zA-Z]{1,32}$/.test(key) ? key : 'frontmatter', '未知字段');
  }
  if (data.status === 'draft') return null;
  if (data.status !== 'published') fail('status', '请显式指定 published 或 draft');

  function field(key: string) {
    const value = data[key];
    if (typeof value !== 'string' || !value.trim()) fail(key, '必须是非空字符串');
    return value.trim();
  }
  function dateField(key: string) {
    const value = field(key);
    if (!toPostDate(value)) fail(key, '需要有效日期 YYYY-MM-DD');
    return value;
  }
  const title = field('title');
  const date = dateField('date');
  const updated = data.updated === undefined ? undefined : dateField('updated');
  if (updated && updated < date) fail('updated', '不能早于发布日期');
  const locale = data.locale === undefined ? defaultLocale(section) : field('locale');
  if (locale !== 'zh-CN' && locale !== 'en-US') fail('locale', '仅支持 zh-CN 或 en-US');
  const tags = data.tags === undefined ? [] : data.tags;
  if (!Array.isArray(tags)) fail('tags', '需要字符串数组');
  const normalized = tags.map((value, index) => {
    if (typeof value !== 'string' || !validSegment(value.trim())) fail('tags.' + index, '标签类型或路径无效');
    if (value.trim() === '[tag]') fail('tags.' + index, '与标签路由模板重名');
    if (value.trim().endsWith('.rsc')) fail('tags.' + index, '标签使用了框架保留的 .rsc 后缀');
    return value.trim().normalize('NFC');
  });
  const image = data.image === undefined ? fallbackImage : field('image');
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)|[\\?#]|\p{Cc}/iu.test(image)) fail('image', '需要本站图片路径');
  const common: Omit<DisplayFields, 'href'> = {
    section, slug, title, locale, date, ...(updated && { updated }),
    description: data.description === undefined ? '' : field('description'),
    tags: [...new Set(normalized)], image,
  };
  for (const key of ['album', 'artist', 'albumDate'] as const) {
    if (data[key] !== undefined) common[key] = field(key);
  }
  const trimmed = content.trim();
  if (!trimmed || externalPlaceholder.test(trimmed)) fail('content', '已发布的站内文章缺少有效正文');
  const href = createPostHref(section, slug);
  return { file, offset, body: content, post: { ...common, href, canonical: createAbsoluteUrl(href) } };
}

export async function readSources(root: string) {
  const sources: Source[] = [];
  const files = new Map<string, string>();
  async function walk(dir: string) {
    const entries = await readdir(path.join(root, dir), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => compareKeys(a.name, b.name))) {
      if (entry.name.startsWith('.') || entry.name === 'Thumbs.db') continue;
      const relative = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(relative);
      } else if (entry.isFile()) {
        const key = relative.normalize('NFC');
        if (files.has(key)) throw new Error(key + ' [path] Unicode 规范化冲突');
        files.set(key, relative);
        if (!relative.endsWith('.md')) continue;
        const source = parseSource(relative, await readFile(path.join(root, relative), 'utf8'));
        if (source) sources.push(source);
      } else {
        throw new Error(relative + ' [path] 不接受符号链接或特殊文件');
      }
    }
  }
  if (!(await lstat(root)).isDirectory()) throw new Error('content [path] 需要实际目录');
  await walk('');
  return { sources, files };
}
