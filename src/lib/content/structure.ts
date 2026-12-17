import type { Element, ElementContent, Nodes, Root } from 'hast';
import { h } from 'hastscript';
import { SKIP, visit } from 'unist-util-visit';
import { defaultSchema, type Options as Schema } from 'rehype-sanitize';
import type { Locale, TocItem } from './model';

const { source: _removedSource, ...baseAttributes } = defaultSchema.attributes ?? {};

export const schema: Schema = {
  ...defaultSchema,
  // 候选源未进入本地图片校验流程，只保留 picture 内经过解析的 img。
  tagNames: [...new Set([...(defaultSchema.tagNames ?? []).filter(tag => tag !== 'source'), 'abbr', 'cite', 'del', 'details', 'dfn', 'div',
    'figcaption', 'figure', 'kbd', 'mark', 'sub', 'summary', 'sup', 'span', 'time'])],
  strip: [...(defaultSchema.strip ?? []), 'style', 'iframe', 'object', 'embed', 'template', 'video', 'audio'],
  protocols: { ...defaultSchema.protocols, href: ['http', 'https', 'mailto', 'tel'] },
  attributes: {
    ...baseAttributes,
    img: ['ariaDescribedBy', 'ariaLabel', 'ariaLabelledBy', 'src'],
    abbr: ['title'], dfn: ['title'], details: ['open'], time: ['dateTime'],
    figure: [['className', 'markdown-figure']],
    figcaption: [['className', 'markdown-figure-caption']],
  },
};

function callout(node: Element) {
  const first = node.children.find(child => child.type === 'element');
  if (first?.type !== 'element' || first.tagName !== 'p') return;
  const text = first.children[0];
  if (text?.type !== 'text') return;
  const marker = /^\[!([A-Za-z][\w-]*)\]([+-]?)(?=\s|$)[ \t]*/.exec(text.value);
  if (!marker) return;
  const [, raw, toggle] = marker;
  if (!raw) return;
  const kind = raw.toLowerCase().replaceAll('_', '-');
  text.value = text.value.slice(marker[0].length);
  const title: ElementContent[] = [];
  // 标题可能含行内节点。只取第一行，保留强调、行内代码和正文的原有顺序。
  while (first.children.length) {
    const child = first.children.shift()!;
    if (child.type === 'element' && child.tagName === 'br') break;
    if (child.type === 'text') {
      const end = child.value.indexOf('\n');
      if (end >= 0) {
        if (end) title.push({ type: 'text', value: child.value.slice(0, end) });
        child.value = child.value.slice(end + 1);
        if (child.value) first.children.unshift(child);
        break;
      }
      if (!child.value) continue;
    }
    title.push(child);
  }
  if (!first.children.length) node.children.splice(node.children.indexOf(first), 1);
  const labels: ElementContent[] = [];
  if (kind !== 'note' || toggle) {
    labels.push(h('span.callout-type-name', kind.replaceAll('-', ' ').replace(/\b\w/g, c => c.toUpperCase())));
  }
  if (title.length) labels.push(h('span.callout-title-text', title));
  const children = [h('div.callout-content', node.children)];
  if (labels.length) children.unshift(h(toggle ? 'summary.callout-title' : 'div.callout-title', labels));
  node.tagName = toggle ? 'details' : 'div';
  node.properties = { className: ['callout', 'callout-' + kind], ...(toggle === '+' && { open: true }) };
  node.children = children;
}

function asFigure(node: Element) {
  if (node.children.length !== 1) return;
  const image = node.children[0];
  if (!image || image.type !== 'element' || image.tagName !== 'img') return;
  node.tagName = 'figure';
  node.properties.className = ['markdown-figure'];
  const caption = image.properties.title;
  if (typeof caption === 'string' && caption.trim()) {
    delete image.properties.title;
    node.children.push(h('figcaption.markdown-figure-caption', caption.trim()));
  }
}

// 此时手写 HTML 还是 raw 节点，只有 GFM 生成的脚注 ID 使用了 URL 编码。
// 随后的清洗器统一隔离 id 和 aria 引用，这里仅补齐脚注链接的前缀。
export function alignFootnotes(tree: Root, file: string) {
  visit(tree, 'element', node => {
    const p = node.properties;
    if (typeof p.id === 'string' && /^fn(ref)?-/.test(p.id)) {
      try {
        p.id = decodeURIComponent(p.id);
      } catch {
        throw new Error(file + ' [footnote] 脚注标识编码无效');
      }
    }
    if (node.tagName === 'a' && typeof p.href === 'string' && /^#fn(ref)?-/.test(p.href)
      && ('dataFootnoteRef' in p || 'dataFootnoteBackref' in p)) p.href = '#user-content-' + p.href.slice(1);
  });
}

export function structure(tree: Root, locale: Locale) {
  visit(tree, 'element', node => {
    if (node.tagName === 'blockquote') callout(node);
    if (node.tagName === 'p') asFigure(node);
  });
  visit(tree, 'element', (node, index, parent) => {
    if (node.tagName !== 'table' || !parent || index === undefined) return;
    parent.children[index] = h('div.markdown-table-scroll', {
      ariaLabel: locale === 'zh-CN' ? '可横向滚动的表格' : 'Scrollable table',
      role: 'region', tabIndex: 0,
    }, node);
    return SKIP;
  });
}

export function hiddenLabel(node: Element) {
  return Array.isArray(node.properties.className) && node.properties.className.includes('sr-only');
}

function plain(node: Nodes, searchable: boolean): string {
  if (node.type === 'text') return node.value;
  if (!('children' in node)) return '';
  if (node.type === 'element' && searchable) {
    if (hiddenLabel(node) || 'dataFootnoteBackref' in node.properties) return '';
    if ('dataEmbedChrome' in node.properties) {
      // 跳过嵌入卡片/控件文案，仅保留作者编写的 <figcaption> 图注进入检索索引与阅读时长计算。
      if (node.tagName === 'figure') {
        return node.children
          .filter(child => child.type === 'element' && child.tagName === 'figcaption')
          .map(child => plain(child, searchable))
          .join('');
      }
      return '';
    }
    if (node.tagName === 'pre') {
      // 在 KaTeX 渲染前，块公式与 math 围栏都是 pre > code.language-math。
      const code = node.children[0];
      if (node.children.length !== 1 || code?.type !== 'element' || code.tagName !== 'code'
        || !Array.isArray(code.properties.className) || !code.properties.className.includes('language-math')) return '';
    }
  }
  const text = node.children.map(child => plain(child, searchable)).join('');
  if (node.type !== 'element') return text;
  const isCalloutType = Array.isArray(node.properties.className) && node.properties.className.includes('callout-type-name');
  return isCalloutType || /^(p|div|td|th|li|h[1-6]|br|blockquote|figcaption|summary)$/.test(node.tagName)
    ? ' ' + text + ' ' : text;
}

export function extractText(tree: Root, toc: TocItem[]) {
  visit(tree, 'element', node => {
    if (!/^h[2-6]$/.test(node.tagName) || hiddenLabel(node)) return;
    toc.push({ id: String(node.properties.id ?? ''), depth: Number(node.tagName[1]),
      text: plain(node, false).replace(/\s+/g, ' ').trim() });
  });
  // 在 KaTeX 生成两份可见与读屏节点之前提取原文。
  return plain(tree, true).replace(/\s+/g, ' ').trim();
}

/** 统一目录和最终 HTML 的锚点，给宿主页面和清洗后的显式 ID 留出位置。 */
export function alignAnchors(tree: Root) {
  const reserved = new Set(['main-content']);
  const headings: Element[] = [];
  const local: Element[] = [];
  visit(tree, 'element', node => {
    const { id, href } = node.properties;
    if (typeof id === 'string') {
      if (/^h[2-6]$/.test(node.tagName) && !hiddenLabel(node)) headings.push(node);
      else reserved.add(id);
    }
    if (node.tagName === 'a' && typeof href === 'string' && href.startsWith('#')) local.push(node);
  });
  for (const node of headings) {
    const base = String(node.properties.id);
    let id = base;
    let suffix = 0;
    while (reserved.has(id)) id = base + '-' + ++suffix;
    node.properties.id = id;
    node.properties.tabIndex = -1;
    reserved.add(id);
  }
  for (const node of local) {
    const fragment = String(node.properties.href).slice(1);
    let name: string;
    try {
      name = decodeURIComponent(fragment);
    } catch {
      continue; // 最终链接检查将带上文章位置报告无效编码。
    }
    if (!reserved.has(name) && reserved.has('user-content-' + name)) node.properties.href = '#user-content-' + fragment;
  }
}
