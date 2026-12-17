import type { DisplayFields } from '@/lib/content/model';
import { formatPostDate } from '@/lib/utils/dates';
import { siteName } from '@/lib/config/site';
import { themeColors } from '@/lib/config/theme';

export const cardColors = {
  background: themeColors.dark,
  text: '#ececec',
  accent: '#a78bfa',
  subtitle: '#bdbdbd',
} as const;

type Card = Pick<DisplayFields, 'title' | 'tags' | 'section' | 'locale' | 'date'>;

/** 字形采样、版本和实际图面共用文案。 */
export function cardText(post: Card) {
  const chinese = post.locale === 'zh-CN';
  const section = post.section === 'blog' ? (chinese ? '博客' : 'Blog') : (chinese ? '分享' : 'Share');
  const label = siteName + ' · ' + section;
  const date = formatPostDate(post.date, post.locale, { year: 'numeric', month: 'long', day: 'numeric' });
  const tags = post.tags.map(tag => '#' + tag).join('  ');
  // 在取字、计算版本和渲染之前统一特殊空白，避免渲染器为不可见的空格联网补字。
  const spaces = (value: string) => value.replace(/\s/gu, ' ');
  return { label: spaces(label), title: spaces(post.title), subtitle: spaces([date, tags].filter(Boolean).join('  |  ')) };
}

// 按可用宽度估算排版，长文本最终由渲染器按真实字宽换行并截断。
function em(text: string) {
  let width = 0;
  for (const char of text) {
    if (/[il.,:;'!|\s]/.test(char)) width += 0.33;
    else if (/[MWmw]/.test(char)) width += 1;
    else if (/[A-Z]/.test(char)) width += 0.8;
    else if (/[!-~]/.test(char)) width += 0.6;
    else width += 1;
  }
  return width;
}

export function cardStyle(text: string, width: number, subtitle = false) {
  const maxSize = subtitle ? 28 : 66;
  const minSize = subtitle ? 24 : 44;
  const targetLines = subtitle ? 1 : 3;
  const size = Math.floor(width * targetLines / Math.max(1, em(text)));
  const fontSize = Math.min(maxSize, Math.max(minSize, size));
  const longWord = text.split(/\s+/).some(word => em(word) * fontSize > width);
  return {
    // ImageResponse 只在块级文本上执行行数限制。保留省略号超出行框的字形边缘。
    display: 'block', fontSize, fontWeight: 400, lineHeight: subtitle ? 1.25 : 1.12,
    wordBreak: longWord ? 'break-all' : 'normal',
    lineClamp: subtitle ? 2 : 4,
    textOverflow: 'ellipsis',
  } as const;
}
