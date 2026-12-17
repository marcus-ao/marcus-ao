import path from 'node:path';
import type { Root, PhrasingContent, RootContent, Text } from 'mdast';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { SKIP, visit } from 'unist-util-visit';
import { postKey } from './model';
import { safeSegments } from './paths';
import type { Source } from './source';

const OBSIDIAN_IMAGE_SIZE = /^\d+(?:x\d+)?$/i;

/** 剥离 Obsidian 嵌图末尾纯尺寸管道参数（如 `600`、`600x400`），保留作者真实图注。 */
export function stripObsidianImageSize(rawCaption: string | undefined): string | undefined {
  if (rawCaption === undefined) return undefined;
  const parts = rawCaption.split('|');
  const last = parts.at(-1)?.trim();
  if (last && OBSIDIAN_IMAGE_SIZE.test(last)) {
    parts.pop();
  }
  const cleaned = parts.join('|').trim();
  return cleaned || undefined;
}

export function wikiHref(source: Source, sources: Source[], target: string, line: number) {
  const [raw = '', ...hash] = target.split('#');
  const name = raw.replace(/\.md$/, '').normalize('NFC');
  const explicit = name.startsWith('/');
  const relative = name.startsWith('./') || name.startsWith('../');
  const local = path.posix.join(path.posix.dirname(source.post.slug), name);
  const section = source.post.section;
  const anchored = explicit ? name.slice(1) : relative ? local : name;
  const matches = !name && hash.length ? [source] : !safeSegments(anchored) ? [] : sources.filter(({ post }) => {
    if (explicit) return postKey(post) === anchored;
    if (post.section !== section) return false;
    return relative ? post.slug === local
      : post.slug === name || (!name.includes('/') && path.posix.basename(post.slug) === name);
  });
  const matched = matches[0];
  if (matches.length !== 1 || !matched) {
    throw new Error(source.file + ':' + line + ' [WikiLink] ' + (matches.length ? '目标不唯一，请指定目录' : '找不到公开目标'));
  }
  const href = matched.post.href;
  return hash.length ? href.split('#')[0] + '#' + encodeURIComponent(hash.join('#')) : href;
}

// 别名中的强调和行内代码会被解析成相邻节点，保留原有节点，不把 Markdown 重新解释为 HTML。
function formattedLabel(siblings: RootContent[], start: number, prefix: string, body: string) {
  const label: PhrasingContent[] = prefix ? [{ type: 'text', value: prefix }] : [];
  for (let i = start; i < siblings.length; i++) {
    const child = siblings[i];
    if (!child) continue;
    if (child.type === 'text') {
      const end = child.value.indexOf(']]');
      if (/[\n\[]/.test(end < 0 ? child.value : child.value.slice(0, end))) return;
      if (end >= 0) {
        if (end) label.push({ type: 'text', value: child.value.slice(0, end) });
        child.value = child.value.slice(end + 2);
        if (child.value && child.position?.start.offset !== undefined && child.position.end.offset !== undefined) {
          const rawTail = body.slice(child.position.start.offset, child.position.end.offset);
          const close = rawTail.indexOf(']]');
          if (close >= 0) {
            child.position = {
              start: {
                ...child.position.start,
                offset: child.position.start.offset + close + 2,
                column: child.position.start.column + close + 2,
              },
              end: child.position.end,
            };
          }
        }
        siblings.splice(start, i - start + (child.value ? 0 : 1));
        return label;
      }
    } else if (child.type !== 'strong' && child.type !== 'emphasis'
      && child.type !== 'inlineCode' && child.type !== 'delete' && child.type !== 'inlineMath') return;
    label.push(child);
  }
}

// 单个 HTML 节点可能只包含跨段标签的开头或结尾。按原顺序解析 HTML，
// 用位置标记候选文本，不把代码示例交给解析器，也不信任作者写入的注释内容。
function protectedText(tree: Root) {
  const positions = new Map<number, Text>();
  const protectedNodes = new Set<Text>();
  let html = '';
  visit(tree, node => {
    if (node.type === 'html') html += node.value;
    if (node.type === 'text' && node.value.includes('[[') && html) {
      positions.set(html.length, node);
      html += '<!---->';
    }
  });
  if (positions.size) {
    function scan(node: DefaultTreeAdapterMap['node'], inside = false) {
      const protectedTag = 'tagName' in node
        && ['a', 'code', 'pre', 'style', 'script', 'iframe', 'object', 'embed', 'template', 'video', 'audio'].includes(node.tagName);
      if (inside && node.nodeName === '#comment' && node.sourceCodeLocation) {
        const text = positions.get(node.sourceCodeLocation.startOffset);
        if (text) protectedNodes.add(text);
      }
      if ('childNodes' in node) node.childNodes.forEach(child => scan(child, inside || protectedTag));
    }
    scan(parseFragment(html, { sourceCodeLocationInfo: true }));
  }
  return protectedNodes;
}

/** 只拆分 Markdown 文字节点，不改写代码、公式、HTML 或已有链接。 */
export function expandWiki(tree: Root, source: Source, sources: Source[]) {
  let hasLinks = false;
  const protectedNodes = protectedText(tree);
  visit(tree, (node, index, parent) => {
    if (node.type === 'link' || node.type === 'linkReference') return SKIP;
    if (node.type !== 'text' || !parent || index === undefined || protectedNodes.has(node)) return;
    // Markdown 已把转义括号还原为文字。按文本节点内每个 [[ 的实际位置一一对齐转义状态，
    // 避免同行中出现 [[]] 或未闭合 [[ 时发生计数错位。
    const literal = source.body.slice(node.position?.start.offset, node.position?.end.offset);
    const bracketText = literal.replace(/&(?:lbrack|lsqb|#(?:0*91|[xX]0*5[bB]));/g, '[');
    const escapedAt = new Map<number, boolean>();
    if (bracketText.includes('\\[')) {
      const openings = [...bracketText.matchAll(/(\\*)\[(\\?)\[/g)];
      let opening = 0;
      for (const pair of node.value.matchAll(/\[\[/g)) {
        const syntax = openings[opening++];
        if (syntax && ((syntax[1]?.length ?? 0) % 2 || syntax[2])) escapedAt.set(pair.index, true);
      }
    }
    const parts: PhrasingContent[] = [];
    let start = 0;
    for (const match of node.value.matchAll(/(!?)\[\[((?:(?!\[\[)[^|\]\n])+)(?:\|((?:(?!\[\[)[^\]\n])*))?(\]\]|$)/g)) {
      const [, embed = '', raw = '', caption, end] = match;
      if (escapedAt.get(match.index + embed.length)) continue;
      const formatted = !end && !embed && caption !== undefined
        ? formattedLabel(parent.children, index + 1, caption, source.body) : undefined;
      if (!end && !formatted) continue;
      const name = raw.trim();
      const label = caption?.trim();
      if (match.index > start) parts.push({ type: 'text', value: node.value.slice(start, match.index) });
      const line = source.offset + (node.position?.start.line ?? 1) + node.value.slice(0, match.index).split('\n').length - 1;
      if (embed) {
        const cleanCaption = stripObsidianImageSize(caption);
        parts.push({ type: 'image', url: name, alt: cleanCaption || path.posix.parse(name).name, title: cleanCaption || null });
      } else {
        hasLinks = true;
        parts.push({ type: 'link', url: wikiHref(source, sources, name, line),
          children: formatted ?? [{ type: 'text', value: label || name }] });
      }
      start = match.index + match[0].length;
    }
    if (!parts.length) return;
    if (start < node.value.length) parts.push({ type: 'text', value: node.value.slice(start) });
    parent.children.splice(index, 1, ...parts);
    return index + parts.length;
  });
  return hasLinks;
}
