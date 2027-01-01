import type { Element, ElementContent, Nodes, Properties, Root, RootContent } from 'hast';
import { h } from 'hastscript';
import { SKIP, visit } from 'unist-util-visit';
import { defaultSchema, type Options as Schema } from 'rehype-sanitize';
import {
  extractPublicLinkSearchTerms,
  isBareUrlLabel,
  isPdfHref,
  isReferenceHeadingText,
  resolveContentLinkMeta,
} from '@/lib/utils/content-link';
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

function hasClass(node: Element, name: string): boolean {
  return Array.isArray(node.properties.className) && node.properties.className.includes(name);
}

function addClass(node: Element, ...names: string[]) {
  const raw = node.properties.className;
  const existing = Array.isArray(raw) ? raw.map(String) : [];
  for (const name of names) {
    if (!existing.includes(name)) existing.push(name);
  }
  node.properties.className = existing;
}

function nodeRawText(node: Nodes): string {
  if (node.type === 'text') return node.value;
  if ('children' in node) return node.children.map(nodeRawText).join('');
  return '';
}

function lastNonWhitespaceText(node: Nodes): string | null {
  if (node.type === 'text') {
    const trimmed = node.value.trimEnd();
    return trimmed ? trimmed : null;
  }
  if (!('children' in node)) return null;
  for (let i = node.children.length - 1; i >= 0; i--) {
    const found = lastNonWhitespaceText(node.children[i]!);
    if (found) return found;
  }
  return null;
}

const BLOCK_TAGS = new Set([
  'p', 'li', 'blockquote', 'div', 'td', 'th', 'dt', 'dd', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

/**
 * 收集正文中普通引用块内明确定义的编号注释（如 "> 1：..." 或 "> 10: ..."），
 * 仅在有可核实的编号对应关系时，将纯数字 <sup> 或空底数 LaTeX 上标识别为注释角标。
 */
export function collectDefinedNoteNumbers(tree: Root): Set<string> {
  const defined = new Set<string>();
  visit(tree, 'element', node => {
    if (node.tagName !== 'blockquote') return;
    for (const child of node.children) {
      if (child.type !== 'element' || child.tagName !== 'p') continue;
      // 兼容连续书写、无空行分隔的多条编号注释（如 "> 9：...\n> 10：..." 合并为同一 <p> 的情形）。
      for (const rawLine of nodeRawText(child).split('\n')) {
        const match = /^\s*([1-9]\d{0,2})\s*[：:]/.exec(rawLine);
        if (match?.[1]) defined.add(match[1]);
      }
    }
  });
  return defined;
}

const MATH_BASE_SUFFIX = /(?:^|[^A-Za-z0-9])(?:[A-Za-z]|\d+)$/;

/**
 * 判断 <sup> 是否紧跟在单个数学符号/底数（如 系数为R²、**R**²、x²、10³）之后，避免把数学指数误标为注释。
 * 保留中文紧邻的拉丁字母底数（如 "系数为R"）及强调包装底数（如 <strong>R</strong>），
 * 但不对 KaTeX 公式块之后的独立手写注释（如 $formula$<sup>3</sup>）误判。
 */
function isPrecededByMathBase(ancestors: Element[], target: Element): boolean {
  let current: Element = target;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const parent = ancestors[i]!;
    const idx = parent.children.indexOf(current);
    for (let s = idx - 1; s >= 0; s--) {
      const sibling = parent.children[s]!;
      if (sibling.type === 'text') {
        const trimmed = sibling.value.trimEnd();
        if (!trimmed) continue;
        return MATH_BASE_SUFFIX.test(trimmed);
      }
      if (sibling.type === 'element') {
        if (hasClass(sibling, 'katex')) return false;
        const prev = lastNonWhitespaceText(sibling);
        if (prev) return MATH_BASE_SUFFIX.test(prev);
      }
    }
    if (BLOCK_TAGS.has(parent.tagName)) break;
    current = parent;
  }
  return false;
}

function markSupNoteRefs(tree: Root, definedNoteNumbers: ReadonlySet<string>) {
  function walk(node: Root | Element, ancestors: Element[]) {
    for (const child of node.children) {
      if (child.type !== 'element') continue;
      if (child.tagName === 'sup') {
        const hasFootnoteAnchor = child.children.some(
          item => item.type === 'element' && item.tagName === 'a' && 'dataFootnoteRef' in item.properties,
        );
        if (!hasFootnoteAnchor) {
          const text = nodeRawText(child).trim();
          const bracketed = /^\[([1-9]\d{0,2})\]$/.exec(text);
          const bareNumber = /^([1-9]\d{0,2})$/.exec(text);
          if (bracketed) {
            child.properties.dataNoteRef = 'true';
          } else if (
            bareNumber?.[1]
            && definedNoteNumbers.has(bareNumber[1])
            && !isPrecededByMathBase(ancestors, child)
          ) {
            child.properties.dataNoteRef = 'true';
          }
        }
      }
      walk(child, [...ancestors, child]);
    }
  }
  walk(tree, []);
}

/**
 * 识别用行内 LaTeX 书写的独立空底数纯数字注释（如 $^{1}$、$^{10}$），
 * 仅在最外层 .katex 节点上附加语义属性，完全保留原有 KaTeX DOM 与 <annotation> 内容。
 */
export function markMathNoteRefs(tree: Root, definedNoteNumbers: ReadonlySet<string>) {
  if (!definedNoteNumbers.size) return;
  visit(tree, 'element', node => {
    if (hasClass(node, 'katex-display')) return SKIP;
    if (node.tagName !== 'span' || !hasClass(node, 'katex')) return;
    let annotationTex: string | null = null;
    visit(node, 'element', inner => {
      if (inner.tagName === 'annotation') {
        annotationTex = nodeRawText(inner).trim();
        return SKIP;
      }
    });
    if (!annotationTex) return;
    const match = /^\^\{\s*([1-9]\d{0,2})\s*\}$/.exec(annotationTex);
    if (match?.[1] && definedNoteNumbers.has(match[1])) {
      node.properties.dataNoteRef = 'true';
    }
    return SKIP;
  });
}

function containsImageElement(node: ElementContent): boolean {
  if (node.type !== 'element') return false;
  if (node.tagName === 'img' || node.tagName === 'picture') return true;
  return node.children.some(containsImageElement);
}

function isExcludedContentLink(node: Element): boolean {
  if (
    hasClass(node, 'zoomable-image')
    || hasClass(node, 'anchor-heading-link')
    || hasClass(node, 'markdown-embed-action')
    || 'dataFootnoteRef' in node.properties
    || 'dataFootnoteBackref' in node.properties
  ) {
    return true;
  }
  const href = typeof node.properties.href === 'string' ? node.properties.href : '';
  if (!href) return true;
  return node.children.some(containsImageElement);
}

function isStandaloneInParent(node: Element, parent: Root | Element): boolean {
  if (parent.type !== 'element' || parent.tagName !== 'p') return false;
  const meaningful = parent.children.filter(
    child => !(child.type === 'text' && !child.value.trim()),
  );
  return meaningful.length === 1 && meaningful[0] === node;
}

function plainTextOfAnchor(node: Element): string | undefined {
  if (!node.children.length || !node.children.every(child => child.type === 'text')) return undefined;
  return node.children.map(child => (child.type === 'text' ? child.value : '')).join('');
}

function isPlainBareUrlAnchor(node: Element, href: string): boolean {
  const rawLabel = plainTextOfAnchor(node);
  return rawLabel !== undefined && isBareUrlLabel(rawLabel, href);
}

function preservedPropertiesOf(node: Element): Properties {
  const result: Properties = {};
  for (const [key, value] of Object.entries(node.properties)) {
    if (key === 'className' || value === undefined) continue;
    result[key] = value;
  }
  return result;
}

function hasPreservedProperties(props: Properties): boolean {
  return Object.keys(props).length > 0;
}

function hasIdCollision(target: Element, incoming: Properties): boolean {
  return typeof incoming.id === 'string'
    && typeof target.properties.id === 'string'
    && target.properties.id !== incoming.id;
}

function applyPreservedProperties(target: Element, source: Element) {
  for (const [key, value] of Object.entries(source.properties)) {
    if (value === undefined) continue;
    if (key === 'className') {
      const classes = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : [];
      if (classes.length) addClass(target, ...classes);
      continue;
    }
    if (!(key in target.properties)) {
      target.properties[key] = value;
    }
  }
}

/** 将参考文献条目中的 <a> 增强为标题 + 右侧来源域名结构（与 ContentLink 共享 resolveContentLinkMeta）。 */
function enhanceReferenceAnchor(node: Element) {
  const href = typeof node.properties.href === 'string' ? node.properties.href : '';
  const meta = resolveContentLinkMeta({
    href,
    variant: 'reference',
    labelText: plainTextOfAnchor(node),
    hasChildren: node.children.length > 0,
  });
  addClass(node, ...meta.classNames);
  const titleSpan = h('span.content-link-title', node.children);
  node.children = meta.source
    ? [titleSpan, { type: 'text', value: ' ' }, h('span.content-link-source', { dataLinkChrome: 'true' }, meta.source)]
    : [titleSpan];
}

function singleEligibleAnchor(nodes: ElementContent[]): Element | null {
  const meaningful = nodes.filter(child => !(child.type === 'text' && !child.value.trim()));
  if (meaningful.length !== 1) return null;
  const candidate = meaningful[0];
  if (!candidate || candidate.type !== 'element' || candidate.tagName !== 'a') return null;
  return isExcludedContentLink(candidate) ? null : candidate;
}

function splitParagraphLines(children: ElementContent[]): ElementContent[][] | null {
  const lines: ElementContent[][] = [];
  let current: ElementContent[] = [];
  const flush = () => {
    const meaningful = current.filter(child => !(child.type === 'text' && !child.value.trim()));
    if (meaningful.length) lines.push(meaningful);
    current = [];
  };
  for (const child of children) {
    if (child.type === 'element' && child.tagName === 'br') {
      // 若手写 <br> 自身携带 id 等锚点属性，拒绝破坏性拆分以无损保留原结构。
      if (hasPreservedProperties(preservedPropertiesOf(child))) return null;
      flush();
      continue;
    }
    if (child.type === 'text' && /^\s*\n\s*$/.test(child.value)) {
      flush();
      continue;
    }
    current.push(child);
  }
  flush();
  return lines;
}

type ParsedReferenceParagraph =
  | { kind: 'ungrouped'; anchors: Element[]; sourceNode: Element }
  | { kind: 'grouped'; label: string; anchors: Element[]; sourceNode: Element };

/**
 * 解析参考资料章节内的纯链接段落：
 * - 单条或多条换行/<br> 分隔的链接段落 -> ungrouped
 * - 以 [1]: / [2]： 等编号开头的分组链接段落 -> grouped
 * - 含普通正文叙述的混合段落或无法无损迁移属性的段落 -> null（原样保留普通段落）
 */
function parseReferenceParagraph(node: Element): ParsedReferenceParagraph | null {
  if (node.tagName !== 'p') return null;
  const lines = splitParagraphLines(node.children);
  if (!lines?.length) return null;

  const firstLine = lines[0]!;
  if (
    lines.length >= 2
    && firstLine.length === 1
    && firstLine[0]?.type === 'text'
    && /^\[\d+\]\s*[:：]?$/.test(firstLine[0].value.trim())
  ) {
    const anchors: Element[] = [];
    for (let i = 1; i < lines.length; i++) {
      const anchor = singleEligibleAnchor(lines[i]!);
      if (!anchor) return null;
      anchors.push(anchor);
    }
    return { kind: 'grouped', label: firstLine[0].value.trim(), anchors, sourceNode: node };
  }

  const anchors: Element[] = [];
  for (const line of lines) {
    const anchor = singleEligibleAnchor(line);
    if (!anchor) return null;
    anchors.push(anchor);
  }
  return { kind: 'ungrouped', anchors, sourceNode: node };
}

/** 兼容参考章节中用标准无序列表（- [Title](url)）书写的纯链接书目，并在宽松列表中无损迁移 <p> 的 id/语义属性。 */
function tryEnhanceReferenceListElement(node: Element): boolean {
  if (node.tagName !== 'ul') return false;
  const items = node.children.filter(child => !(child.type === 'text' && !child.value.trim()));
  if (!items.length) return false;
  const plan: Array<{ li: Element; anchor: Element; wrappedParagraph?: Element }> = [];
  for (const item of items) {
    if (item.type !== 'element' || item.tagName !== 'li') return false;
    const direct = singleEligibleAnchor(item.children);
    if (direct) {
      plan.push({ li: item, anchor: direct });
      continue;
    }
    const meaningful = item.children.filter(child => !(child.type === 'text' && !child.value.trim()));
    if (meaningful.length === 1 && meaningful[0]?.type === 'element' && meaningful[0].tagName === 'p') {
      const wrapped = meaningful[0];
      const inParagraph = singleEligibleAnchor(wrapped.children);
      if (!inParagraph) return false;
      // 若 <li> 与内部 <p> 同时带有不同 id，无法无损合并到单节点，保留原结构。
      if (hasIdCollision(item, preservedPropertiesOf(wrapped))) return false;
      plan.push({ li: item, anchor: inParagraph, wrappedParagraph: wrapped });
      continue;
    }
    return false;
  }
  addClass(node, 'content-reference-list');
  node.properties.dataSlot = 'content-reference-list';
  for (const entry of plan) {
    addClass(entry.li, 'content-reference-item');
    if (entry.wrappedParagraph) applyPreservedProperties(entry.li, entry.wrappedParagraph);
    enhanceReferenceAnchor(entry.anchor);
    entry.li.children = [entry.anchor];
  }
  return true;
}

type PendingReferenceEntry = {
  anchor: Element;
  sourceNode?: Element;
};

function makeReferenceList(entries: PendingReferenceEntry[], listSourceNode?: Element): Element {
  const list = h(
    'ul.content-reference-list',
    { dataSlot: 'content-reference-list' },
    entries.map(entry => {
      enhanceReferenceAnchor(entry.anchor);
      const item = h('li.content-reference-item', [entry.anchor]);
      if (entry.sourceNode) applyPreservedProperties(item, entry.sourceNode);
      return item;
    }),
  );
  if (listSourceNode) applyPreservedProperties(list, listSourceNode);
  return list;
}

/**
 * 按阅读场景统一挂载共享 content-link 视觉契约（与 ContentLink React 组件同源）：
 * - 文末参考章节（明确标题层级与结束边界）：生成合法语义列表 <ul> / 分组 <div>+<p>+<ul>，无损保留清洗后的 id 与语义属性；
 * - 独立文档附件（非引用块、非参考章节的独占段落 PDF 链接）：标记 content-link--attachment，保留原生下载语义；
 * - 其余独立裸 URL（如未替换的技术地址）：标记轻量单色 content-link--url；
 * - 普通正文与引用内语义链接：保留纯净原生 <a>，由 content-link.css 统一承载荧光笔微悬停样式。
 */
export function enhanceStandaloneLinks(tree: Root) {
  const nextChildren: RootContent[] = [];
  let refSectionDepth: number | null = null;
  let pendingRefEntries: PendingReferenceEntry[] = [];

  const flushPendingReferences = () => {
    if (!pendingRefEntries.length) return;
    nextChildren.push(makeReferenceList(pendingRefEntries));
    pendingRefEntries = [];
  };

  for (const child of tree.children) {
    if (child.type === 'text' && !child.value.trim()) {
      if (!pendingRefEntries.length) nextChildren.push(child);
      continue;
    }

    if (child.type === 'element' && /^h[2-6]$/.test(child.tagName)) {
      flushPendingReferences();
      const depth = Number(child.tagName[1]);
      if (isReferenceHeadingText(nodeRawText(child))) {
        refSectionDepth = depth;
      } else if (refSectionDepth !== null && depth <= refSectionDepth) {
        refSectionDepth = null;
      }
      nextChildren.push(child);
      continue;
    }

    if (child.type === 'element' && child.tagName === 'hr') {
      flushPendingReferences();
      refSectionDepth = null;
      nextChildren.push(child);
      continue;
    }

    if (refSectionDepth !== null && child.type === 'element') {
      if (child.tagName === 'p') {
        const parsed = parseReferenceParagraph(child);
        if (parsed?.kind === 'ungrouped') {
          const props = preservedPropertiesOf(parsed.sourceNode);
          if (parsed.anchors.length === 1) {
            pendingRefEntries.push({ anchor: parsed.anchors[0]!, sourceNode: parsed.sourceNode });
          } else if (hasPreservedProperties(props)) {
            // 多链接段落携带自身 id/语义属性时独立成表，完整保留锚点归属整个条目集合。
            flushPendingReferences();
            nextChildren.push(
              makeReferenceList(parsed.anchors.map(anchor => ({ anchor })), parsed.sourceNode),
            );
          } else {
            pendingRefEntries.push(...parsed.anchors.map(anchor => ({ anchor })));
          }
          continue;
        }
        if (parsed?.kind === 'grouped') {
          flushPendingReferences();
          const group = h('div.content-reference-group', { dataSlot: 'content-reference-group' }, [
            h('p.content-reference-group-label', parsed.label),
            makeReferenceList(parsed.anchors.map(anchor => ({ anchor }))),
          ]);
          applyPreservedProperties(group, parsed.sourceNode);
          nextChildren.push(group);
          continue;
        }
      } else if (child.tagName === 'ul' && tryEnhanceReferenceListElement(child)) {
        flushPendingReferences();
        nextChildren.push(child);
        continue;
      }
      flushPendingReferences();
      nextChildren.push(child);
      continue;
    }

    flushPendingReferences();
    nextChildren.push(child);
  }
  flushPendingReferences();
  tree.children = nextChildren;

  // 处理参考列表之外的剩余链接：仅独立附件标 attachment，剩余裸 URL 标 url，普通正文/引用链接保持纯净原生 <a>。
  function walkNonReferenceLinks(node: Root | Element, insideQuote: boolean) {
    for (const child of node.children) {
      if (child.type !== 'element') continue;
      if (hasClass(child, 'content-reference-list') || hasClass(child, 'content-reference-group')) {
        continue;
      }
      const nextInsideQuote = insideQuote || child.tagName === 'blockquote' || hasClass(child, 'callout');
      if (child.tagName === 'a' && !hasClass(child, 'content-link--reference')) {
        if (!isExcludedContentLink(child)) {
          const href = typeof child.properties.href === 'string' ? child.properties.href : '';
          if (isPlainBareUrlAnchor(child, href)) {
            const meta = resolveContentLinkMeta({ href, variant: 'url', labelText: plainTextOfAnchor(child) });
            addClass(child, ...meta.classNames);
          } else if (!nextInsideQuote && isStandaloneInParent(child, node) && isPdfHref(href)) {
            const meta = resolveContentLinkMeta({ href, variant: 'attachment', labelText: nodeRawText(child) });
            addClass(child, ...meta.classNames);
            if (meta.fileType) child.properties.dataFileType = meta.fileType;
          }
        }
        continue;
      }
      walkNonReferenceLinks(child, nextInsideQuote);
    }
  }

  walkNonReferenceLinks(tree, false);
}

/**
 * 收集正文中所有非控件公开外链地址并安全提取去重的站内搜索补充词（来源域名、学术/目录编号），
 * 严禁写入正文展示、目录或阅读时长计算，也不包含查询参数、片段或凭据。
 */
export function extractSearchableLinkTerms(tree: Root, excludeOrigins?: ReadonlySet<string>): string[] {
  const hrefs: string[] = [];
  visit(tree, 'element', node => {
    if (node.tagName !== 'a') return;
    if (isExcludedContentLink(node)) return;
    const href = typeof node.properties.href === 'string' ? node.properties.href : '';
    if (href) hrefs.push(href);
  });
  return extractPublicLinkSearchTerms(hrefs, excludeOrigins);
}

export function structure(tree: Root, locale: Locale): Set<string> {
  visit(tree, 'element', node => {
    if (node.tagName === 'blockquote') callout(node);
    if (node.tagName === 'p') asFigure(node);
  });

  // 仅当文章开篇第一个实质块是无标题的 NOTE Callout 时标记为导语，不把文中其他无标题 NOTE 误判为导语。
  const firstBlock = tree.children.find(
    child => child.type === 'element' || (child.type === 'text' && child.value.trim()),
  );
  if (
    firstBlock?.type === 'element'
    && firstBlock.tagName === 'div'
    && hasClass(firstBlock, 'callout-note')
    && !firstBlock.children.some(child => child.type === 'element' && hasClass(child, 'callout-title'))
  ) {
    firstBlock.properties.dataCalloutLead = 'true';
  }

  const definedNoteNumbers = collectDefinedNoteNumbers(tree);
  markSupNoteRefs(tree, definedNoteNumbers);

  visit(tree, 'element', (node, index, parent) => {
    if (node.tagName !== 'table' || !parent || index === undefined) return;
    parent.children[index] = h('div.markdown-table-scroll', {
      ariaLabel: locale === 'zh-CN' ? '可横向滚动的表格' : 'Scrollable table',
      role: 'region', tabIndex: 0,
    }, node);
    return SKIP;
  });

  return definedNoteNumbers;
}

export function hiddenLabel(node: Element) {
  return Array.isArray(node.properties.className) && node.properties.className.includes('sr-only');
}

function plain(node: Nodes, searchable: boolean): string {
  if (node.type === 'text') return node.value;
  if (!('children' in node)) return '';
  if (node.type === 'element' && searchable) {
    if (hiddenLabel(node) || 'dataFootnoteBackref' in node.properties || 'dataLinkChrome' in node.properties) return '';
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
