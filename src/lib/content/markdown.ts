import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { type Options as SanitizeSchema } from 'rehype-sanitize';
import rehypeKatex from 'rehype-katex';
import rehypeExternalLinks from 'rehype-external-links';
import rehypeSlug from 'rehype-slug';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import rehypeStringify from 'rehype-stringify';
import { h } from 'hastscript';
import { visit } from 'unist-util-visit';
import type { Root as MarkdownRoot } from 'mdast';
import type { Root, Element, Properties } from 'hast';
import { getPublicEnv } from '@/lib/config/env';
import type { ArticleBody, TocItem } from './model';
import type { Source } from './source';
import { expandWiki } from './wiki';
import { prepareCodeBlocks, wrapCodeBlocks } from './code-blocks';
import {
  highlightCodeBlocks,
  parseFenceMeta,
  type FenceMeta,
  type HighlightedBlockMeta,
  type HighlightWarning,
} from './code-highlight';
import { defaultEmbedRegistry, type ResolvedMedia } from './embeds';
import {
  alignAnchors,
  alignFootnotes,
  enhanceStandaloneLinks,
  extractSearchableLinkTerms,
  extractText,
  hiddenLabel,
  markMathNoteRefs,
  schema,
  structure,
} from './structure';

export type Reference = { url: string; role: 'image' | 'link' | 'embed'; line: number };
export type Resolution = {
  href: string;
  logicalKey?: string;
  width?: number;
  height?: number;
  origin?: 'local' | 'asset' | 'sandbox';
  mime?: string;
  kind?: 'image' | 'animated-image' | 'video' | 'pdf' | 'html-sandbox' | 'download';
  bytes?: number;
};
export type Resolver = (ref: Reference) => Promise<Resolution>;
export type Compiled = ArticleBody & {
  characters: string;
  text: string;
  searchKeywords: string[];
  readingTime: number;
  hasWikiLinks: boolean;
  warnings: string[];
  ids: string[];
  links: string[];
};

function estimate(text: string) {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = text.match(/[a-z0-9]+(?:['-][a-z0-9]+)*/gi)?.length ?? 0;
  return Math.max(1, Math.ceil(han / 300 + words / 200));
}

/** 从原始 Markdown 围栏首行提取未经 CommonMark 解码的元信息，保留引号转义边界。 */
function extractRawFenceMeta(body: string, startOffset: number | undefined, fallbackMeta: string | null | undefined): string | null {
  if (typeof startOffset !== 'number' || startOffset < 0 || startOffset >= body.length) {
    return fallbackMeta ?? null;
  }
  const lineEnd = body.indexOf('\n', startOffset);
  const openingLine = body
    .slice(startOffset, lineEnd === -1 ? body.length : lineEnd)
    .replace(/\r$/, '');
  const match = /^(`{3,}|~{3,})[ \t]*([^\s]*)[ \t]*(.*)$/.exec(openingLine);
  if (!match) return fallbackMeta ?? null;
  return match[3] || null;
}

function prepareFenceMeta(
  tree: MarkdownRoot,
  rawBody: string,
  fenceMetaMap: Map<string, FenceMeta>,
  tokenPrefix: string,
) {
  let seq = 0;
  visit(tree, 'code', node => {
    const rawMeta = extractRawFenceMeta(rawBody, node.position?.start.offset, node.meta);
    if (!rawMeta) return;
    const meta = parseFenceMeta(rawMeta);
    if (!meta.title && !meta.highlightLines.length && !meta.lineNumbers) return;
    const token = tokenPrefix + (++seq);
    fenceMetaMap.set(token, meta);
    const data = (node.data ?? {}) as { hProperties?: Properties };
    const hProperties: Properties = { ...(data.hProperties ?? {}), dataFenceToken: token };
    node.data = { ...data, hProperties };
  });
}

function prepareFootnotes(tree: MarkdownRoot) {
  const counts = new Map<string, number>();
  visit(tree, node => {
    if (node.type === 'footnoteDefinition' || node.type === 'footnoteReference') {
      counts.set(node.identifier, (counts.get(node.identifier) ?? 0) + Number(node.type === 'footnoteReference'));
    }
  });
  if (!counts.size) return;
  // GFM 会用 a-2 表示 a 的第二次引用，仅给实际碰撞的另一条脚注换名。
  const names = new Map<string, string>();
  function occupied(name: string, references: number) {
    if (counts.has(name)) return true;
    for (let n = 2; n <= references; n++) {
      if (counts.has(name + '-' + n)) return true;
    }
    return false;
  }
  for (const [id, references] of counts) {
    const match = /^(.*)-([1-9]\d*)$/.exec(id);
    const [, base, num] = match ?? [];
    if (!base || !num || Number(num) < 2 || Number(num) > (counts.get(base) ?? 0)) continue;
    let name = id + '-note';
    while (occupied(name, references)) name += '-note';
    names.set(id, name);
  }
  visit(tree, node => {
    if (node.type === 'footnoteDefinition' || node.type === 'footnoteReference') {
      // 交给 GFM 前保护字面百分号，避免 %61 和 a 指向同一目标。
      node.identifier = (names.get(node.identifier) ?? node.identifier).replaceAll('%', '%25');
    }
  });
}

const NON_IMAGE_EMBED_EXTS = new Set(['.mp4', '.webm', '.pdf', '.html']);

function figureCaptionText(figure: Element): string | undefined {
  const caption = figure.children.find(
    (child): child is Element => child.type === 'element' && child.tagName === 'figcaption',
  );
  if (!caption) return undefined;
  let text = '';
  visit(caption, 'text', node => { text += node.value; });
  const trimmed = text.trim();
  return trimmed || undefined;
}

async function resolveTree(tree: Root, resolve: Resolver, { file, offset, post }: Source) {
  // 首屏只优先加载开篇独立配图，允许它前面有一个小节标题。
  const blocks = tree.children.filter(node => node.type !== 'text' || node.value.trim());
  const first = blocks[0];
  const lead = first?.type === 'element' && /^h[2-6]$/.test(first.tagName) ? blocks[1] : first;
  const cover = lead?.type === 'element' && lead.tagName === 'figure' ? lead.children[0] : undefined;
  type NodeEntry = {
    node: Element;
    parent: Root | Element;
    index: number;
    grandParent?: Root | Element;
    parentIndex?: number;
  };
  const nodes: NodeEntry[] = [];
  function collectNodes(current: Root | Element, grandParent?: Root | Element, parentIndex?: number) {
    for (let i = 0; i < current.children.length; i++) {
      const child = current.children[i];
      if (!child || child.type !== 'element') continue;
      if (child.tagName === 'img' || child.tagName === 'a') {
        nodes.push({ node: child, parent: current, index: i, grandParent, parentIndex });
      }
      collectNodes(child, current, i);
    }
  }
  collectNodes(tree);

  for (const { node, parent, grandParent, parentIndex } of nodes) {
    const { properties, tagName, position } = node;
    const line = offset + (position?.start.line ?? 1);
    if (tagName === 'img') {
      if (!properties.src) throw new Error(file + ':' + line + ' [image] 缺少可用图片地址');
      const rawUrl = String(properties.src);
      const cleanPath = rawUrl.split(/[?#]/, 1)[0] ?? rawUrl;
      const ext = path.posix.extname(cleanPath).toLowerCase();
      const role: Reference['role'] = NON_IMAGE_EMBED_EXTS.has(ext) ? 'embed' : 'image';
      const resolved = await resolve({ role, url: rawUrl, line });
      const kind = resolved.kind;
      if (kind === 'video' || kind === 'pdf' || kind === 'html-sandbox') {
        const isStandaloneFigure = parent.type === 'element'
          && parent.tagName === 'figure'
          && Array.isArray(parent.properties.className)
          && parent.properties.className.includes('markdown-figure')
          && grandParent !== undefined
          && parentIndex !== undefined;
        if (!isStandaloneFigure) {
          throw new Error(file + ':' + line + ' [embed] 非图片嵌入必须独占一行书写');
        }
        const caption = figureCaptionText(parent)
          ?? (typeof properties.title === 'string' && properties.title.trim() ? properties.title.trim() : undefined);
        const media: ResolvedMedia = {
          logicalKey: resolved.logicalKey ?? cleanPath,
          href: resolved.href,
          mime: resolved.mime ?? 'application/octet-stream',
          kind,
          origin: resolved.origin ?? 'asset',
          ...(resolved.bytes !== undefined && { bytes: resolved.bytes }),
          ...(resolved.width !== undefined && { width: resolved.width }),
          ...(resolved.height !== undefined && { height: resolved.height }),
        };
        const rendered = defaultEmbedRegistry.render(media, {
          file,
          line,
          locale: post.locale,
          alt: typeof properties.alt === 'string' ? properties.alt : '',
          ...(caption !== undefined && { caption }),
          isLeadCover: false,
        });
        grandParent.children[parentIndex] = rendered;
        continue;
      }

      const { href, width, height, origin } = resolved;
      if (!width || !height) throw new Error(file + ':' + line + ' [image] 缺少实际尺寸');
      Object.assign(
        properties,
        { src: href, width, height, decoding: 'async' },
        origin === 'asset' ? { crossOrigin: 'anonymous' } : {},
        node === cover ? { loading: 'eager', fetchPriority: 'high' } : { loading: 'lazy' },
      );
    } else if (typeof properties.href === 'string') {
      const { href } = await resolve({ role: 'link', url: properties.href, line });
      properties.href = href;
    }
  }
}

function inspect(tree: Root, file: string) {
  let hasMath = false;
  const ids = new Set<string>();
  const links: string[] = [];
  const describedBy: string[] = [];
  let readable = false;
  const characters = new Set<string>();
  function collect(value: unknown) {
    if (typeof value === 'string') for (const char of value) characters.add(char);
  }
  visit(tree, 'text', node => {
    if (node.value.trim()) readable = true;
    collect(node.value);
  });
  visit(tree, 'element', node => {
    if (node.tagName === 'img' || node.tagName === 'video' || 'dataEmbedKind' in node.properties) readable = true;
    const p = node.properties;
    if (Array.isArray(p.className) && p.className.includes('katex')) hasMath = true;
    // 无脚本时也能用键盘横向阅读。交互启用后只保留确实溢出的公式焦点。
    if (Array.isArray(p.className) && p.className.includes('katex-display')) p.tabIndex = 0;
    // KaTeX 单列 aligned 没有列间距，空字符串会使 Firefox 拒绝该 MathML 属性。
    if (node.tagName === 'mtable' && p.columnspacing === '') delete p.columnspacing;
    for (const value of [p.alt, p.ariaLabel, p.title]) collect(value);
    if (node.tagName === 'h1') throw new Error(file + ' [heading] 一级标题由页面提供');
    if (typeof p.id === 'string') {
      if (!p.id || ids.has(p.id)) throw new Error(file + ' [id] 重复或空标识');
      ids.add(p.id);
    }
    if (node.tagName === 'a' && typeof p.href === 'string') {
      // 自动锚点直接拼接了原始 ID。只转义其中的字面百分号，保留既有中文链接与作者写好的 URL。
      if (Array.isArray(p.className) && p.className.includes('anchor-heading-link')) {
        p.href = p.href.replaceAll('%', '%25');
      }
      links.push(p.href);
    }
    for (const key of ['ariaLabelledBy', 'ariaDescribedBy']) {
      const value = p[key];
      if (value) describedBy.push(...(Array.isArray(value) ? value.map(String) : String(value).split(/\s+/)));
    }
    if (Array.isArray(p.className) && p.className.includes('katex-error')) {
      throw new Error(file + ' [math] 公式无法渲染');
    }
  });
  if (!readable) throw new Error(file + ' [content] 清洗后正文为空');
  if (describedBy.some(id => !ids.has(id))) throw new Error(file + ' [aria] 辅助说明目标缺失');
  return { ids: [...ids], links, characters: [...characters].sort().join(''), hasMath };
}

export async function compile(source: Source, sources: Source[], resolve: Resolver): Promise<Compiled> {
  const toc: TocItem[] = [];
  const { locale } = source.post;
  const chinese = locale === 'zh-CN';
  let text = '';
  let searchKeywords: string[] = [];
  let hasWikiLinks = false;
  let untrustedMath = false;
  let highlightWarnings: HighlightWarning[] = [];
  let definedNoteNumbers = new Set<string>();
  let references: ReturnType<typeof inspect> = { ids: [], links: [], characters: '', hasMath: false };
  // 每次编译签发不可预测的随机令牌，仅允许编译器自身生成的 Markdown 围栏携带元信息穿透清洗器。
  const fenceTokenPrefix = 'fc-' + randomBytes(8).toString('hex') + '-';
  const fenceMetaMap = new Map<string, FenceMeta>();
  const highlightedMeta = new WeakMap<Element, HighlightedBlockMeta>();
  const compileSchema: SanitizeSchema = {
    ...schema,
    attributes: {
      ...schema.attributes,
      code: [
        ...(schema.attributes?.code ?? []),
        ['dataFenceToken', new RegExp('^' + fenceTokenPrefix + '\\d+$')] as [string, RegExp],
      ],
    },
  };
  const rendered = await unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath)
    .use(() => (tree: MarkdownRoot) => prepareFenceMeta(tree, source.body, fenceMetaMap, fenceTokenPrefix))
    .use(() => prepareFootnotes)
    .use(() => (tree: MarkdownRoot) => { hasWikiLinks = expandWiki(tree, source, sources); })
    .use(remarkRehype, {
      allowDangerousHtml: true,
      clobberPrefix: '',
      footnoteLabel: chinese ? '脚注' : 'Footnotes',
      footnoteBackLabel: chinese ? (index, count) => '返回脚注引用 ' + (index + 1) + (count > 1 ? '-' + count : '') : undefined,
    })
    .use(() => (tree: Root) => alignFootnotes(tree, source.file))
    .use(rehypeRaw)
    .use(rehypeSanitize, compileSchema)
    .use(() => (tree: Root) => { definedNoteNumbers = structure(tree, locale); })
    .use(() => async (tree: Root) => resolveTree(tree, resolve, source))
    .use(rehypeExternalLinks, { target: '_blank', rel: ['noopener', 'noreferrer'] })
    .use(rehypeSlug)
    .use(() => alignAnchors)
    .use(() => (tree: Root) => {
      text = extractText(tree, toc);
      const { siteUrl, assetCdnOrigin, sandboxOrigin } = getPublicEnv();
      const ownOrigins = new Set(
        [siteUrl, assetCdnOrigin, sandboxOrigin]
          .filter((origin): origin is string => Boolean(origin))
          .map(origin => {
            try { return new URL(origin).origin; } catch { return ''; }
          })
          .filter(Boolean),
      );
      searchKeywords = extractSearchableLinkTerms(tree, ownOrigins);
    })
    .use(rehypeKatex, {
      trust: () => {
        untrustedMath = true;
        return false;
      },
      strict: (code: string) => (code === 'htmlExtension' ? 'error' : 'warn'),
      throwOnError: true,
    })
    .use(() => (tree: Root) => {
      markMathNoteRefs(tree, definedNoteNumbers);
      enhanceStandaloneLinks(tree);
    })
    .use(() => prepareCodeBlocks)
    .use(() => async (tree: Root) => {
      highlightWarnings = await highlightCodeBlocks(tree, fenceMetaMap, highlightedMeta);
    })
    .use(rehypeAutolinkHeadings, {
      test: node => !hiddenLabel(node),
      behavior: 'append',
      properties: {
        className: ['anchor-heading-link'],
        title: 'Link to this section',
        ariaLabel: chinese ? '本节链接' : 'Link to this section',
      },
      content: h('span', '#'),
    })
    .use(() => (tree: Root) => {
      references = inspect(tree, source.file);
      wrapCodeBlocks(tree, locale, references.ids, fenceMetaMap, highlightedMeta);
      // 兜底清除非围栏节点上任何残余的内部令牌（如未能进入 wrapCodeBlocks 的代码节点）。
      visit(tree, 'element', node => {
        if ('dataFenceToken' in node.properties) delete node.properties.dataFenceToken;
      });
    })
    .use(rehypeStringify)
    .process(source.body);
  // 拦截不信任命令（如 \htmlStyle、\href、\url），避免被 KaTeX 静默渲染为红字发布。
  if (untrustedMath) throw new Error(source.file + ' [math] 公式包含未授权命令');
  // 部分失败会由 KaTeX 生成红色占位字，没有 katex-error 类名。
  const warnings: string[] = highlightWarnings.map(
    item => source.file + ':' + (source.offset + item.line) + ' [code] 未注册高亮语言，保留代码原文',
  );
  for (const message of rendered.messages) {
    const kind = message.source === 'rehype-katex' ? 'math' : 'markdown';
    throw new Error(source.file + ':' + (source.offset + (message.line ?? 1)) + ' [' + kind + '] 渲染器报告错误');
  }
  if (toc.some(item => !item.text || !item.id)) throw new Error(source.file + ' [heading] 标题缺少文本或锚点');
  return { contentHtml: String(rendered), toc, text, searchKeywords, hasWikiLinks, warnings, readingTime: estimate(text), ...references };
}
