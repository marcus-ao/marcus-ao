import type { Element, ElementContent, Root } from 'hast';
import { h } from 'hastscript';
import {
  bundledLanguages,
  bundledLanguagesAlias,
  createHighlighter,
  type BundledLanguage,
  type ThemeRegistration,
  type ThemedToken,
} from 'shiki';
import { SKIP, visit } from 'unist-util-visit';

const LIGHT_FG = '#1C1E26';
const DARK_FG = '#E6E6EE';
const TAB_WIDTH = 2;

export const DESKTOP_COLLAPSE_THRESHOLD = 30;
export type CodeKind = 'code' | 'shell' | 'structured' | 'plain';

export const SHELL_LANGS = new Set([
  'bash', 'sh', 'shell', 'zsh', 'fish', 'ps1', 'powershell', 'bat', 'cmd', 'console', 'dockerfile', 'docker',
]);

export const STRUCTURED_LANGS = new Set([
  'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'xml', 'csv',
]);

const PLAIN_LANGUAGES = new Set(['text', 'txt', 'plaintext', 'plain']);

/** 外层文档示例语言（如 Markdown）：内部嵌套代码注释用于展示而非激活外层指令。 */
const DOC_EMBED_LANGUAGES = new Set([
  'md', 'markdown', 'mdx', 'mkd', 'mdown', 'mkdn', 'mkdown', 'rmd',
]);

/** 浅色编辑部画布主题（#FAFAFC）：以站点品牌电光紫呼应语法主色，全量 Token 对比度均 >= 5.2:1。 */
const editorialLightTheme: ThemeRegistration = {
  name: 'editorial-light',
  type: 'light',
  colors: {
    'editor.foreground': LIGHT_FG,
    'editor.background': '#FAFAFC',
  },
  tokenColors: [
    {
      scope: ['comment', 'punctuation.definition.comment', 'string.comment'],
      settings: { foreground: '#5A6270', fontStyle: 'italic' },
    },
    {
      scope: [
        'keyword',
        'keyword.control',
        'keyword.operator.logical',
        'keyword.operator.wordlike',
        'keyword.operator.expression',
        'keyword.operator.new',
        'storage.type',
        'storage.modifier',
      ],
      settings: { foreground: '#5E3BE8' },
    },
    {
      scope: ['keyword.operator', 'punctuation', 'meta.brace', 'meta.delimiter'],
      settings: { foreground: '#4B5563' },
    },
    {
      scope: [
        'entity.name.function',
        'support.function',
        'meta.function-call.generic',
        'variable.function',
      ],
      settings: { foreground: '#1850B8' },
    },
    {
      scope: [
        'entity.name.type',
        'entity.name.class',
        'entity.other.inherited-class',
        'support.type',
        'support.class',
        'meta.decorator',
        'punctuation.definition.decorator',
        'entity.name.function.decorator',
      ],
      settings: { foreground: '#9A3412' },
    },
    {
      scope: ['variable.language.self', 'variable.language.this', 'variable.language.super'],
      settings: { foreground: '#9A3412', fontStyle: 'italic' },
    },
    {
      scope: [
        'string',
        'string.quoted',
        'string.template',
        'punctuation.definition.string',
        'string.regexp',
      ],
      settings: { foreground: '#0C6B50' },
    },
    {
      scope: [
        'constant.numeric',
        'constant.language',
        'constant.character.escape',
        'constant.other.symbol',
        'constant.other.option',
      ],
      settings: { foreground: '#036096' },
    },
    {
      scope: ['variable.parameter', 'variable.parameter.function-call'],
      settings: { foreground: '#8C2D52' },
    },
    {
      scope: [
        'entity.name.tag',
        'entity.other.attribute-name',
        'support.type.property-name',
        'meta.object-literal.key',
        'meta.property-name',
        'variable.other.property',
      ],
      settings: { foreground: '#0B6174' },
    },
    {
      scope: ['markup.inserted', 'meta.diff.header.to-file'],
      settings: { foreground: '#146C43' },
    },
    {
      scope: ['markup.deleted', 'meta.diff.header.from-file'],
      settings: { foreground: '#B91C1C' },
    },
    {
      scope: ['markup.heading', 'entity.name.section'],
      settings: { foreground: '#5E3BE8', fontStyle: 'bold' },
    },
    {
      scope: ['markup.bold'],
      settings: { fontStyle: 'bold' },
    },
    {
      scope: ['markup.italic'],
      settings: { fontStyle: 'italic' },
    },
  ],
};

/** 深色曜石画布主题（#17171B）：与站点 #121212 炭黑底色同温衔接，全量 Token 对比度均 >= 5.2:1。 */
const editorialDarkTheme: ThemeRegistration = {
  name: 'editorial-dark',
  type: 'dark',
  colors: {
    'editor.foreground': DARK_FG,
    'editor.background': '#17171B',
  },
  tokenColors: [
    {
      scope: ['comment', 'punctuation.definition.comment', 'string.comment'],
      settings: { foreground: '#9097AA', fontStyle: 'italic' },
    },
    {
      scope: [
        'keyword',
        'keyword.control',
        'keyword.operator.logical',
        'keyword.operator.wordlike',
        'keyword.operator.expression',
        'keyword.operator.new',
        'storage.type',
        'storage.modifier',
      ],
      settings: { foreground: '#B794FF' },
    },
    {
      scope: ['keyword.operator', 'punctuation', 'meta.brace', 'meta.delimiter'],
      settings: { foreground: '#A1A8B8' },
    },
    {
      scope: [
        'entity.name.function',
        'support.function',
        'meta.function-call.generic',
        'variable.function',
      ],
      settings: { foreground: '#7CC4FA' },
    },
    {
      scope: [
        'entity.name.type',
        'entity.name.class',
        'entity.other.inherited-class',
        'support.type',
        'support.class',
        'meta.decorator',
        'punctuation.definition.decorator',
        'entity.name.function.decorator',
      ],
      settings: { foreground: '#F5C86B' },
    },
    {
      scope: ['variable.language.self', 'variable.language.this', 'variable.language.super'],
      settings: { foreground: '#F5C86B', fontStyle: 'italic' },
    },
    {
      scope: [
        'string',
        'string.quoted',
        'string.template',
        'punctuation.definition.string',
        'string.regexp',
      ],
      settings: { foreground: '#6EE7B7' },
    },
    {
      scope: [
        'constant.numeric',
        'constant.language',
        'constant.character.escape',
        'constant.other.symbol',
        'constant.other.option',
      ],
      settings: { foreground: '#F6AD7B' },
    },
    {
      scope: ['variable.parameter', 'variable.parameter.function-call'],
      settings: { foreground: '#F9A8D4' },
    },
    {
      scope: [
        'entity.name.tag',
        'entity.other.attribute-name',
        'support.type.property-name',
        'meta.object-literal.key',
        'meta.property-name',
        'variable.other.property',
      ],
      settings: { foreground: '#93C5FD' },
    },
    {
      scope: ['markup.inserted', 'meta.diff.header.to-file'],
      settings: { foreground: '#86EFAC' },
    },
    {
      scope: ['markup.deleted', 'meta.diff.header.from-file'],
      settings: { foreground: '#FDA4AF' },
    },
    {
      scope: ['markup.heading', 'entity.name.section'],
      settings: { foreground: '#B794FF', fontStyle: 'bold' },
    },
    {
      scope: ['markup.bold'],
      settings: { fontStyle: 'bold' },
    },
    {
      scope: ['markup.italic'],
      settings: { fontStyle: 'italic' },
    },
  ],
};

export type FenceMeta = {
  title?: string;
  highlightLines: number[];
  lineNumbers?: 'on' | 'off';
};

export type CodeLayoutPlan = {
  codeKind: CodeKind;
  lineCount: number;
  isLong: boolean;
  isCompact: boolean;
  showLineNumbers: boolean;
  forceLineNumbers: boolean;
};

export type HighlightedBlockMeta = {
  hasFocus: boolean;
  hasDirectives: boolean;
};

/** 统一代码类别划分：教学代码在窄屏默认软换行，Shell/结构化/纯文本默认保留原行横滚。 */
export function classifyCodeKind(rawLang: string): CodeKind {
  const key = rawLang.trim().toLowerCase();
  if (!key || PLAIN_LANGUAGES.has(key)) return 'plain';
  if (SHELL_LANGS.has(key)) return 'shell';
  if (STRUCTURED_LANGS.has(key)) return 'structured';
  return resolveShikiLanguage(key) ? 'code' : 'plain';
}

function isWideCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f)
    || (codePoint >= 0x2e80 && codePoint <= 0xa4cf)
    || (codePoint >= 0xac00 && codePoint <= 0xd7a3)
    || (codePoint >= 0xf900 && codePoint <= 0xfaff)
    || (codePoint >= 0xfe10 && codePoint <= 0xfe6f)
    || (codePoint >= 0xff00 && codePoint <= 0xff60)
    || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
  );
}

export function measureLineColumns(line: string): number {
  let cols = 0;
  for (const ch of line) {
    if (ch === '\t') {
      cols += TAB_WIDTH;
    } else {
      const cp = ch.codePointAt(0) ?? 0;
      cols += isWideCodePoint(cp) ? 2 : 1;
    }
  }
  return cols;
}

export function measureLeadingIndent(line: string): number {
  if (!line.trim()) return 0;
  let indent = 0;
  for (const ch of line) {
    if (ch === ' ') indent += 1;
    else if (ch === '\t') indent += TAB_WIDTH;
    else break;
  }
  return indent;
}

/** 高亮阶段与外壳阶段共用同一布局判定，防止行号与紧凑模式规则分叉。 */
export function computeCodeLayout(params: {
  rawLang: string;
  lines: string[];
  hasTitle: boolean;
  hasDirectives: boolean;
  lineNumOverride?: 'on' | 'off';
}): CodeLayoutPlan {
  const { rawLang, lines, hasTitle, hasDirectives, lineNumOverride } = params;
  const codeKind = classifyCodeKind(rawLang);
  const lineCount = Math.max(1, lines.length);
  let maxLineCols = 0;
  for (const line of lines) {
    const cols = measureLineColumns(line);
    if (cols > maxLineCols) maxLineCols = cols;
  }
  // 窄屏紧凑条可用约 30 列，超过该宽度的 1–3 行教学代码晋升为标准块以提供换行能力；短片段与 Shell 保持紧凑条。
  const longTeachingSnippet = codeKind === 'code' && maxLineCols > 30;
  const isCompact = lineCount <= 3
    && !hasTitle
    && !hasDirectives
    && lineNumOverride !== 'on'
    && !longTeachingSnippet;
  const forceLineNumbers = lineNumOverride === 'on';
  const showLineNumbers = forceLineNumbers
    || (lineNumOverride !== 'off' && !isCompact && lineCount >= 4);

  return {
    codeKind,
    lineCount,
    isLong: lineCount > DESKTOP_COLLAPSE_THRESHOLD,
    isCompact,
    showLineNumbers,
    forceLineNumbers,
  };
}

function parseHighlightSpec(spec: string, target: Set<number>): void {
  for (const part of spec.split(',')) {
    const token = part.trim();
    if (!token) continue;
    const single = /^([1-9]\d{0,4})$/.exec(token);
    if (single) {
      target.add(Number(single[1]));
      continue;
    }
    const span = /^([1-9]\d{0,4})\s*-\s*([1-9]\d{0,4})$/.exec(token);
    if (span) {
      const start = Number(span[1]);
      const rawEnd = Number(span[2]);
      if (rawEnd < start) continue;
      const end = Math.min(rawEnd, start + 500);
      for (let line = start; line <= end; line++) target.add(line);
    }
  }
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

function decodeTitleEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const cp = Number.parseInt(body.slice(2), 16);
      if (cp >= 0x20 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    if (body.startsWith('#')) {
      const cp = Number.parseInt(body.slice(1), 10);
      if (cp >= 0x20 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    const lower = body.toLowerCase();
    return Object.hasOwn(NAMED_HTML_ENTITIES, lower) ? NAMED_HTML_ENTITIES[lower]! : full;
  });
}

function hasLaterClosingQuote(raw: string, from: number, quote: string): boolean {
  let k = from;
  while (k < raw.length) {
    const ch = raw[k]!;
    if (ch === '\\' && k + 1 < raw.length) {
      k += 2;
      continue;
    }
    if (ch === quote) return true;
    k += 1;
  }
  return false;
}

const COMMONMARK_ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;

/**
 * 带引号边界的围栏元信息词法解析器：
 * - title="..." / title='...' 支持原始 Markdown 单反斜杠转义（\" / \' / \\）、兼容既有双反斜杠写法及 HTML 实体；
 * - 严格要求参数起止均具备空白或行边界，紧邻闭引号的 {2} / noLineNumbers 不触发解析，未闭合引号中止后续解析不泄漏内部控制项；
 * - 独立 {1,3-5} 解析行高亮范围（自动忽略 0、逆序与非数字，单段上限 +500）；
 * - 独立 showLineNumbers / noLineNumbers 显式覆盖默认行号策略（重复时以最后一个有效参数为准）。
 */
export function parseFenceMeta(rawMeta: string | null | undefined): FenceMeta {
  const result: FenceMeta = { highlightLines: [] };
  if (!rawMeta || !rawMeta.trim()) return result;

  const lines = new Set<number>();
  const len = rawMeta.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(rawMeta[i] ?? '')) i++;
    if (i >= len) break;

    // 1) 带引号的 title="..." 或 title='...'
    if (rawMeta.startsWith('title="', i) || rawMeta.startsWith("title='", i)) {
      const quote = rawMeta[i + 6]!;
      let j = i + 7;
      let buf = '';
      let closed = false;
      while (j < len) {
        const ch = rawMeta[j]!;
        if (ch === '\\' && j + 1 < len) {
          const next = rawMeta[j + 1]!;
          if (next === quote) {
            buf += quote;
            j += 2;
            continue;
          }
          if (next === '\\') {
            // 兼容既有双反斜杠写法 title="a\\"b\\"c"（若后续仍存在成对闭引号，则按转义引号消费）。
            if (j + 2 < len && rawMeta[j + 2] === quote && hasLaterClosingQuote(rawMeta, j + 3, quote)) {
              buf += quote;
              j += 3;
              continue;
            }
            buf += '\\';
            j += 2;
            continue;
          }
          if (COMMONMARK_ASCII_PUNCT_RE.test(next)) {
            buf += next;
            j += 2;
            continue;
          }
        }
        if (ch === quote) {
          closed = true;
          j += 1;
          break;
        }
        buf += ch;
        j += 1;
      }
      if (!closed) {
        // 未闭合引号立即中止解析，防止引号内部文本被误读为后续控制参数。
        break;
      }
      // 闭引号后必须为空白或行尾才构成完整参数边界；若紧邻其他字符则整段跳过，杜绝控制参数泄漏。
      const afterClose = rawMeta[j];
      if (afterClose !== undefined && !/\s/.test(afterClose)) {
        i = j;
        while (i < len && !/\s/.test(rawMeta[i] ?? '')) i++;
        continue;
      }
      const clean = decodeTitleEntities(buf).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
      if (clean) result.title = clean;
      i = j;
      continue;
    }

    // 2) 独立花括号范围 {1,3-5}
    if (rawMeta[i] === '{') {
      const closeIdx = rawMeta.indexOf('}', i + 1);
      if (closeIdx > i) {
        const after = rawMeta[closeIdx + 1];
        if (after === undefined || /\s/.test(after)) {
          parseHighlightSpec(rawMeta.slice(i + 1, closeIdx), lines);
          i = closeIdx + 1;
          continue;
        }
      }
      while (i < len && !/\s/.test(rawMeta[i] ?? '')) i++;
      continue;
    }

    // 3) 其他普通参数：若含引号（例如未支持的 key="a b"），整体跳过防止内部 token 泄露。
    let token = '';
    while (i < len && !/\s/.test(rawMeta[i] ?? '')) {
      const ch = rawMeta[i]!;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        token += ch;
        i++;
        while (i < len && rawMeta[i] !== quote) {
          if (rawMeta[i] === '\\' && i + 1 < len) {
            token += rawMeta[i]! + rawMeta[i + 1]!;
            i += 2;
            continue;
          }
          token += rawMeta[i]!;
          i++;
        }
        if (i < len) {
          token += rawMeta[i]!;
          i++;
        }
      } else {
        token += ch;
        i++;
      }
    }

    if (token === 'showLineNumbers') result.lineNumbers = 'on';
    else if (token === 'noLineNumbers') result.lineNumbers = 'off';
  }

  if (lines.size) result.highlightLines = [...lines].sort((a, b) => a - b);
  return result;
}

type LineDirective = 'highlight' | 'diff-add' | 'diff-remove' | 'focus';

const COMMENT_SCOPE_RE = /(?:^|\.)comment(?:\.|$)/;
const BLOCK_COMMENT_SCOPE_RE = /(?:^|\.)comment\.block(?:\.|$)/;
const STRING_SCOPE_RE = /(?:^|\.)string(?:\.|$)/;
const EMBEDDED_DOC_SCOPE_RE = /(?:^|\.)(?:markup\.fenced_code|text\.html\.markdown)(?:\.|$)/;
const ESCAPED_DIRECTIVE_RE = /\\(\[!code[ \t]+(?:highlight|\+\+|--|focus)\])/;
const ACTIVE_DIRECTIVE_RE = /\[!code[ \t]+(highlight|\+\+|--|focus)\]/;
const LINE_COMMENT_ONLY_DIRECTIVE_RE = /^[ \t]*(?:\/\/|#|--)[ \t]*\[!code[ \t]+(highlight|\+\+|--|focus)\][ \t]*$/;
const BLOCK_COMMENT_ONLY_DIRECTIVE_RE =
  /^[ \t]*(?:\/\*[ \t]*\[!code[ \t]+(highlight|\+\+|--|focus)\][ \t]*\*\/|<!--[ \t]*\[!code[ \t]+(highlight|\+\+|--|focus)\][ \t]*-->)[ \t]*$/;

function isConfirmedCommentToken(token: ThemedToken): boolean {
  const scopes = token.explanation?.[0]?.scopes?.map(item => item.scopeName) ?? [];
  if (!scopes.length) return false;
  let hasComment = false;
  for (const scope of scopes) {
    if (STRING_SCOPE_RE.test(scope) || EMBEDDED_DOC_SCOPE_RE.test(scope)) return false;
    if (COMMENT_SCOPE_RE.test(scope)) hasComment = true;
  }
  return hasComment;
}

function isBlockCommentSlice(tokens: ThemedToken[]): boolean {
  return tokens.some(tok =>
    (tok.explanation?.[0]?.scopes ?? []).some(item => BLOCK_COMMENT_SCOPE_RE.test(item.scopeName)),
  );
}

function mapDirective(token: string): LineDirective | null {
  if (token === 'highlight') return 'highlight';
  if (token === '++') return 'diff-add';
  if (token === '--') return 'diff-remove';
  if (token === 'focus') return 'focus';
  return null;
}

/**
 * 仅在 Shiki 确认的注释上下文中消费行尾指令：
 * - 字符串、模板字面量、非注释上下文、外层 Markdown 文档与无语言/纯文本/未知语言绝不误删；
 * - 单行注释与同行配对块注释分开判定：块注释仅当起止符在同一行成对出现且仅含指令时才整段移除；
 * - 跨行块注释或带正文的真实注释只剥离指令标记本身，完整保留块注释起止分隔符与说明文字；
 * - 注释内使用 \[!code ...] 可显式转义并原样展示指令字面量。
 */
function processCommentTokens(lineTokens: ThemedToken[]): {
  tokens: ThemedToken[];
  directive: LineDirective | null;
} {
  if (!lineTokens.length) return { tokens: lineTokens, directive: null };

  // 跳过行尾纯空白 token，定位最后一个连续的已确认注释区间。
  let end = lineTokens.length - 1;
  while (end >= 0 && /^[ \t]*$/.test(lineTokens[end]?.content ?? '')) {
    end--;
  }
  if (end < 0 || !isConfirmedCommentToken(lineTokens[end]!)) {
    return { tokens: lineTokens, directive: null };
  }

  let start = end;
  while (start > 0 && isConfirmedCommentToken(lineTokens[start - 1]!)) {
    start--;
  }

  const commentSlice = lineTokens.slice(start, end + 1);
  const combined = commentSlice.map(tok => tok.content).join('');
  if (!combined.includes('[!code')) {
    return { tokens: lineTokens, directive: null };
  }

  // 1) 转义字面量：# \[!code focus] -> # [!code focus]（不激活指令）
  const escapedMatch = ESCAPED_DIRECTIVE_RE.exec(combined);
  if (escapedMatch) {
    const slashOffset = escapedMatch.index;
    const updated = lineTokens.map(tok => ({ ...tok }));
    let cursor = 0;
    for (let idx = start; idx <= end; idx++) {
      const tok = updated[idx]!;
      const nextCursor = cursor + tok.content.length;
      if (slashOffset >= cursor && slashOffset < nextCursor) {
        const local = slashOffset - cursor;
        tok.content = tok.content.slice(0, local) + tok.content.slice(local + 1);
        break;
      }
      cursor = nextCursor;
    }
    return { tokens: updated, directive: null };
  }

  // 2) 同行配对块注释（/* [!code ...] */ 或 <!-- [!code ...] -->）或单行注释仅含指令时整段移除。
  const inBlockScope = isBlockCommentSlice(commentSlice);
  const pairedBlockMatch = BLOCK_COMMENT_ONLY_DIRECTIVE_RE.exec(combined);
  const lineOnlyMatch = !inBlockScope ? LINE_COMMENT_ONLY_DIRECTIVE_RE.exec(combined) : null;
  const wholeDirectiveToken = pairedBlockMatch?.[1] ?? pairedBlockMatch?.[2] ?? lineOnlyMatch?.[1];
  if (wholeDirectiveToken) {
    const directive = mapDirective(wholeDirectiveToken);
    if (!directive) return { tokens: lineTokens, directive: null };
    const before = lineTokens.slice(0, start).map(tok => ({ ...tok }));
    while (before.length > 0) {
      const prev = before[before.length - 1]!;
      const trimmed = prev.content.replace(/[ \t]+$/, '');
      if (trimmed.length === 0) {
        before.pop();
      } else {
        prev.content = trimmed;
        break;
      }
    }
    return { tokens: before, directive };
  }

  // 3) 跨行块注释或带正文的真实注释（如 /* [!code focus]、end [!code ++] */、# real note [!code highlight]）：
  // 仅剥离指令标记，完整保留注释起止分隔符与说明文字。
  const partialMatch = ACTIVE_DIRECTIVE_RE.exec(combined);
  if (partialMatch?.[1]) {
    const afterDirective = combined.slice(partialMatch.index + partialMatch[0].length);
    if (!/^[ \t]*(?:\*\/|-->)?[ \t]*$/.test(afterDirective)) {
      return { tokens: lineTokens, directive: null };
    }
    const directive = mapDirective(partialMatch[1]);
    if (!directive) return { tokens: lineTokens, directive: null };

    // 同步吞掉指令前方的空格/制表符，避免残留多余尾空白。
    let cutStart = partialMatch.index;
    while (cutStart > 0 && (combined[cutStart - 1] === ' ' || combined[cutStart - 1] === '\t')) {
      cutStart--;
    }
    const cutEnd = partialMatch.index + partialMatch[0].length;

    const updated = lineTokens.map(tok => ({ ...tok }));
    let cursor = 0;
    for (let idx = start; idx <= end; idx++) {
      const tok = updated[idx]!;
      const segStart = cursor;
      const segEnd = cursor + tok.content.length;
      cursor = segEnd;
      if (segEnd <= cutStart || segStart >= cutEnd) continue;
      const localStart = Math.max(0, cutStart - segStart);
      const localEnd = Math.min(tok.content.length, cutEnd - segStart);
      tok.content = tok.content.slice(0, localStart) + tok.content.slice(localEnd);
    }
    return {
      tokens: updated.filter(tok => tok.content.length > 0),
      directive,
    };
  }

  return { tokens: lineTokens, directive: null };
}

let highlighterPromise: ReturnType<typeof createHighlighter> | null = null;
const loadedLangs = new Set<string>();
const loadingLangs = new Map<string, Promise<void>>();

async function getHighlighter() {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: [editorialLightTheme, editorialDarkTheme],
      langs: [],
    });
  }
  return highlighterPromise;
}

/** 用 Object.hasOwn 严格核验 Shiki 注册表，拦截 constructor / __proto__ 等原型键穿透。 */
export function resolveShikiLanguage(raw: string): BundledLanguage | 'plaintext' | null {
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  if (PLAIN_LANGUAGES.has(key)) return 'plaintext';
  if (Object.hasOwn(bundledLanguages, key)) return key as BundledLanguage;
  if (Object.hasOwn(bundledLanguagesAlias, key)) return key as BundledLanguage;
  return null;
}

async function ensureLanguage(lang: BundledLanguage) {
  const highlighter = await getHighlighter();
  if (loadedLangs.has(lang)) return highlighter;
  let pending = loadingLangs.get(lang);
  if (!pending) {
    pending = highlighter.loadLanguage(lang).then(() => {
      loadedLangs.add(lang);
    }).finally(() => {
      loadingLangs.delete(lang);
    });
    loadingLangs.set(lang, pending);
  }
  await pending;
  return highlighter;
}

function buildTokenStyle(htmlStyle: Record<string, string> | undefined): string | null {
  if (!htmlStyle) return null;
  const entries: string[] = [];
  const light = htmlStyle['--shiki-light']?.toUpperCase();
  const dark = htmlStyle['--shiki-dark']?.toUpperCase();
  const isDefaultColor = light === LIGHT_FG && dark === DARK_FG;

  for (const [prop, val] of Object.entries(htmlStyle)) {
    if (!val) continue;
    if (isDefaultColor && (prop === '--shiki-light' || prop === '--shiki-dark')) continue;
    entries.push(`${prop}:${val}`);
  }
  return entries.length ? entries.join(';') : null;
}

function plainTextOf(node: Element): string | null {
  const parts: string[] = [];
  for (const child of node.children) {
    if (child.type === 'text') {
      parts.push(child.value);
    } else {
      return null;
    }
  }
  return parts.join('');
}

function extractLangClass(code: Element): string {
  const classes = code.properties.className;
  if (!Array.isArray(classes)) return '';
  return classes.map(String).find(item => item.startsWith('language-'))?.slice(9) ?? '';
}

function buildLineElement(
  children: ElementContent[],
  indentCols: number,
  directives: Set<LineDirective> | undefined,
): Element {
  const classes = ['code-line'];
  const props: Record<string, string | string[]> = { className: classes };
  if (indentCols > 0) {
    props.style = `--code-indent:${indentCols}`;
  }
  if (directives) {
    if (directives.has('highlight')) classes.push('is-highlighted');
    if (directives.has('focus')) classes.push('is-focused');
    if (directives.has('diff-add')) {
      classes.push('is-diff-add');
      props.role = 'insertion';
      props.dataDiff = 'add';
    } else if (directives.has('diff-remove')) {
      classes.push('is-diff-remove');
      props.role = 'deletion';
      props.dataDiff = 'remove';
    }
  }
  return h('span', props, children);
}

export type HighlightWarning = { line: number };

/** 在构建期用 Shiki 完整词法上下文分词并生成双主题静态 HAST；元信息仅来自编译器可信映射表。 */
export async function highlightCodeBlocks(
  tree: Root,
  fenceMetaMap?: ReadonlyMap<string, FenceMeta>,
  highlightedMeta?: WeakMap<Element, HighlightedBlockMeta>,
): Promise<HighlightWarning[]> {
  const targets: Element[] = [];
  visit(tree, 'element', (node, _, parent) => {
    if (node.tagName !== 'code' || parent?.type !== 'element' || parent.tagName !== 'pre') return;
    const classes = Array.isArray(node.properties.className) ? node.properties.className.map(String) : [];
    if (classes.includes('no-highlight') || classes.includes('language-math')) return SKIP;
    targets.push(node);
    return SKIP;
  });

  const warnings: HighlightWarning[] = [];

  for (const code of targets) {
    const rawText = plainTextOf(code);
    if (rawText === null) continue;

    const rawLang = extractLangClass(code);
    const fenceToken = typeof code.properties.dataFenceToken === 'string' ? code.properties.dataFenceToken : undefined;
    const trustedMeta = fenceToken ? fenceMetaMap?.get(fenceToken) : undefined;
    const metaHighlights = new Set(trustedMeta?.highlightLines ?? []);
    const hasCustomTitle = Boolean(trustedMeta?.title);
    const lineNumOverride = trustedMeta?.lineNumbers;

    const hadTrailingNewline = rawText.endsWith('\n');
    const body = hadTrailingNewline ? rawText.slice(0, -1) : rawText;
    const rawLines = body.length ? body.split('\n') : [''];

    let shikiLang: BundledLanguage | 'plaintext' | null = null;
    if (rawLang) {
      shikiLang = resolveShikiLanguage(rawLang);
      if (shikiLang === null) {
        warnings.push({ line: code.position?.start.line ?? 1 });
      }
    }

    const directivesByLine = new Map<number, Set<LineDirective>>();
    const addDirective = (lineNumber: number, kind: LineDirective) => {
      const set = directivesByLine.get(lineNumber) ?? new Set<LineDirective>();
      set.add(kind);
      directivesByLine.set(lineNumber, set);
    };
    for (const lineNum of metaHighlights) {
      if (lineNum >= 1 && lineNum <= rawLines.length) {
        addDirective(lineNum, 'highlight');
      }
    }

    let hasFocus = false;

    if (shikiLang && shikiLang !== 'plaintext') {
      const highlighter = await ensureLanguage(shikiLang);
      const isOuterDocLang = DOC_EMBED_LANGUAGES.has(rawLang.toLowerCase()) || DOC_EMBED_LANGUAGES.has(shikiLang);
      const inspectComments = !isOuterDocLang && body.includes('[!code');
      const { tokens } = highlighter.codeToTokens(body, {
        lang: shikiLang,
        themes: { light: 'editorial-light', dark: 'editorial-dark' },
        defaultColor: false,
        ...(inspectComments ? { includeExplanation: 'scopeName' as const } : {}),
      });

      const existingClasses = Array.isArray(code.properties.className) ? code.properties.className.map(String) : [];
      if (!existingClasses.includes('shiki')) existingClasses.push('shiki');
      code.properties.className = existingClasses;

      const children: ElementContent[] = [];
      for (let i = 0; i < rawLines.length; i++) {
        const lineNumber = i + 1;
        let lineTokens = tokens[i] ?? [];
        if (inspectComments) {
          const processed = processCommentTokens(lineTokens);
          lineTokens = processed.tokens;
          if (processed.directive) {
            addDirective(lineNumber, processed.directive);
            if (processed.directive === 'focus') hasFocus = true;
          }
        }
        const cleanedLineText = lineTokens.map(tok => tok.content).join('');
        const indentCols = measureLeadingIndent(cleanedLineText);
        const lineChildren: ElementContent[] = [];
        for (const token of lineTokens) {
          if (!token.content) continue;
          const style = buildTokenStyle(token.htmlStyle);
          if (style) {
            lineChildren.push(h('span', { style }, token.content));
          } else {
            lineChildren.push({ type: 'text', value: token.content });
          }
        }
        children.push(buildLineElement(lineChildren, indentCols, directivesByLine.get(lineNumber)));
        if (i < rawLines.length - 1 || hadTrailingNewline) {
          children.push({ type: 'text', value: '\n' });
        }
      }

      code.children = children;
      highlightedMeta?.set(code, { hasFocus, hasDirectives: directivesByLine.size > 0 });
      continue;
    }

    // 无语言 / 纯文本 / 未知语言：绝不解释注释指令；按统一布局规划决定是否生成行节点。
    const hasDirectives = directivesByLine.size > 0;
    const plan = computeCodeLayout({
      rawLang,
      lines: rawLines,
      hasTitle: hasCustomTitle,
      hasDirectives,
      lineNumOverride,
    });
    const needsLineWrappers = hasDirectives || plan.showLineNumbers || !plan.isCompact || hasCustomTitle;
    if (!needsLineWrappers) continue;

    const children: ElementContent[] = [];
    for (let i = 0; i < rawLines.length; i++) {
      const content = rawLines[i] ?? '';
      const indentCols = measureLeadingIndent(content);
      const lineChildren: ElementContent[] = content ? [{ type: 'text', value: content }] : [];
      children.push(buildLineElement(lineChildren, indentCols, directivesByLine.get(i + 1)));
      if (i < rawLines.length - 1 || hadTrailingNewline) {
        children.push({ type: 'text', value: '\n' });
      }
    }
    code.children = children;
    highlightedMeta?.set(code, { hasFocus: false, hasDirectives });
  }

  return warnings;
}
