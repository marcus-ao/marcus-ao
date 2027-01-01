import type { Element, Nodes, Root } from 'hast';
import { h } from 'hastscript';
import { SKIP, visit } from 'unist-util-visit';
import {
  computeCodeLayout,
  SHELL_LANGS,
  STRUCTURED_LANGS,
  type FenceMeta,
  type HighlightedBlockMeta,
} from './code-highlight';
import { getCodeBlockLabels } from './code-labels';

const languageMap: Record<string, string> = {
  js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript',
  jsx: 'JSX', tsx: 'TSX', py: 'Python', python: 'Python', html: 'HTML', css: 'CSS',
  scss: 'SCSS', sass: 'Sass', less: 'LESS', md: 'Markdown', markdown: 'Markdown',
  json: 'JSON', jsonc: 'JSONC', bash: 'Bash', sh: 'Shell', shell: 'Shell', zsh: 'Zsh',
  fish: 'Fish', sql: 'SQL', go: 'Go', golang: 'Go', java: 'Java', c: 'C', cpp: 'C++',
  cxx: 'C++', cc: 'C++', cs: 'C#', csharp: 'C#', rust: 'Rust', rs: 'Rust', rb: 'Ruby',
  ruby: 'Ruby', php: 'PHP', swift: 'Swift', kt: 'Kotlin', kotlin: 'Kotlin', dart: 'Dart',
  yaml: 'YAML', yml: 'YAML', xml: 'XML', r: 'R', scala: 'Scala', sc: 'Scala',
  groovy: 'Groovy', lua: 'Lua', perl: 'Perl', pl: 'Perl', hs: 'Haskell', haskell: 'Haskell',
  erl: 'Erlang', erlang: 'Erlang', elixir: 'Elixir', ex: 'Elixir', clj: 'Clojure',
  clojure: 'Clojure', coffee: 'CoffeeScript', coffeescript: 'CoffeeScript', fsharp: 'F#',
  fs: 'F#', vb: 'Visual Basic', vba: 'Visual Basic', matlab: 'MATLAB', m: 'MATLAB',
  pas: 'Pascal', pascal: 'Pascal', delphi: 'Delphi', d: 'D', ada: 'Ada', fortran: 'Fortran',
  f: 'Fortran', cobol: 'COBOL', lisp: 'Lisp', scm: 'Scheme', scheme: 'Scheme',
  rkt: 'Racket', racket: 'Racket', jl: 'Julia', julia: 'Julia', tcl: 'Tcl', awk: 'Awk',
  v: 'V', zig: 'Zig', nim: 'Nim', crystal: 'Crystal', cr: 'Crystal', htm: 'HTML',
  vue: 'Vue', svelte: 'Svelte', toml: 'TOML', ini: 'INI', ps1: 'PowerShell',
  powershell: 'PowerShell', bat: 'Batch', cmd: 'Batch', h: 'C', hh: 'C++', hpp: 'C++',
  glsl: 'GLSL', hlsl: 'HLSL', cuda: 'CUDA', pro: 'Prolog', plg: 'Prolog', diff: 'Diff',
  dockerfile: 'Dockerfile', docker: 'Dockerfile', csv: 'CSV',
};

function rawLanguageKey(code: Element): string {
  const classes = code.properties.className;
  if (!Array.isArray(classes)) return '';
  return classes.map(String).find(item => item.startsWith('language-'))?.slice(9).toLowerCase() ?? '';
}

function languageLabel(code: Element) {
  const name = rawLanguageKey(code);
  if (!name) return '';
  return Object.hasOwn(languageMap, name) ? languageMap[name] : name.charAt(0).toUpperCase() + name.slice(1);
}

/** 根据语言类别生成极简线性 SVG 徽标（无外链、视网膜屏锐利、零正文污染）。 */
function languageIcon(rawLang: string, hasTitle: boolean) {
  const base = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.9',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    ariaHidden: 'true',
  };
  let paths: Element[];
  if (hasTitle) {
    paths = [
      h('path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }),
      h('path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }),
    ];
  } else if (SHELL_LANGS.has(rawLang)) {
    paths = [
      h('polyline', { points: '4 17 10 11 4 5' }),
      h('line', { x1: '12', y1: '19', x2: '20', y2: '19' }),
    ];
  } else if (STRUCTURED_LANGS.has(rawLang)) {
    paths = [
      h('path', { d: 'M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1' }),
      h('path', { d: 'M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1' }),
    ];
  } else {
    paths = [
      h('polyline', { points: '16 18 22 12 16 6' }),
      h('polyline', { points: '8 6 2 12 8 18' }),
    ];
  }
  return h('span.code-lang-icon', { ariaHidden: 'true' }, [h('svg', base, paths)]);
}

// 高亮器会重建子树。先把原始 HTML 的换行变成可复制文本，带锚点或嵌套标记的代码保留作者节点。
export function prepareCodeBlocks(tree: Root) {
  visit(tree, 'element', (code, _, parent) => {
    if (code.tagName !== 'code' || parent?.type !== 'element' || parent.tagName !== 'pre') return;
    if (!code.children.some(child => child.type === 'element')) return;
    visit(code, 'element', (node, index, container) => {
      if (node.tagName !== 'br' || index === undefined || !container) return;
      container.children[index] = Object.keys(node.properties).length
        ? h('span', node.properties, '\n')
        : { type: 'text', value: '\n' };
    });
    const classes = code.properties.className;
    if (Array.isArray(classes) && code.children.some(child => child.type === 'element')) {
      classes.push('no-highlight');
    }
    return SKIP;
  });
}

function codeText(node: Nodes): string | undefined {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element' || !['code', 'span'].includes(node.tagName) || node.properties.hidden) return;
  const parts = node.children.map(codeText);
  if (!parts.includes(undefined)) return parts.join('');
}

function button(className: string, id: string, label: string, aria: string, extra: Record<string, string | boolean> = {}) {
  return h('button.' + className, { type: 'button', ariaControls: [id], ariaLabel: aria, disabled: true, ...extra }, [
    h('span.cb-icon', { ariaHidden: 'true' }),
    ...(label ? [h('span.cb-label', label)] : []),
  ]);
}

// 只增强标准代码块。由应用生成的工具栏不属于可搜索正文，也不进入 pre 的可复制文本。
export function wrapCodeBlocks(
  tree: Root,
  locale: string,
  ids: string[],
  fenceMetaMap?: ReadonlyMap<string, FenceMeta>,
  highlightedMeta?: WeakMap<Element, HighlightedBlockMeta>,
) {
  const labels = getCodeBlockLabels(locale);
  const reserved = new Set(ids);
  let sequence = 0;
  visit(tree, 'element', (pre, index, parent) => {
    if (pre.tagName !== 'pre' || !parent || index === undefined || pre.children.length !== 1) return;
    const code = pre.children[0];
    if (!code || code.type !== 'element' || code.tagName !== 'code') return;
    const text = codeText(code);
    if (text === undefined) return;

    let id = String(pre.properties.id ?? '');
    if (!id) {
      // 清洗器给作者 ID 加前缀，跨页链接仍允许使用原名。
      do { id = 'post-code-' + ++sequence; } while (reserved.has(id) || reserved.has('user-content-' + id));
      reserved.add(id);
      ids.push(id);
    }

    const rawLang = rawLanguageKey(code);
    const language = languageLabel(code);
    const fenceToken = typeof code.properties.dataFenceToken === 'string' ? code.properties.dataFenceToken : undefined;
    const trustedMeta = fenceToken ? fenceMetaMap?.get(fenceToken) : undefined;
    const highlightState = highlightedMeta?.get(code);
    const title = trustedMeta?.title?.trim() ?? '';
    const lineNumOverride = trustedMeta?.lineNumbers;
    const hasFocus = Boolean(highlightState?.hasFocus);
    const hasDirectives = Boolean(highlightState?.hasDirectives);

    // 彻底移除编译器内部令牌，确保输出 DOM 零临时属性残留。
    delete code.properties.dataFenceToken;

    const stripped = text.replace(/\n$/, '');
    const lines = stripped ? stripped.split('\n') : [''];
    const plan = computeCodeLayout({
      rawLang,
      lines,
      hasTitle: Boolean(title),
      hasDirectives,
      lineNumOverride,
    });
    const hasLineSpans = code.children.some(
      child => child.type === 'element'
        && Array.isArray(child.properties.className)
        && child.properties.className.includes('code-line'),
    );
    const showLineNumbers = hasLineSpans && plan.showLineNumbers;

    Object.assign(pre.properties, {
      id,
      className: ['code-container'],
      tabIndex: 0,
      role: 'group',
      ariaLabel: title
        ? `${title} (${language || labels.code})`
        : language
          ? language + ' ' + labels.code
          : labels.code,
    });

    const actions = [
      ...(!plan.isCompact
        ? [button('code-block-wrap-button', id, '', labels.wrapAria, { ariaPressed: 'false', title: labels.wrapTitle })]
        : []),
      button('code-block-copy-button', id, '', labels.copyAria, { title: labels.copyTitle }),
      h('span.sr-only', { role: 'status', ariaAtomic: 'true' }),
    ];

    const header = plan.isCompact
      ? h('div.code-block-header.is-compact-bar', { dataCodeChrome: '' }, [
          h('span.code-block-language', language || labels.code),
          h('div.code-block-actions', actions),
        ])
      : h('div.code-block-header', { dataCodeChrome: '' }, [
          h('div.code-block-meta', [
            languageIcon(rawLang, Boolean(title)),
            ...(title
              ? [
                  h('span.code-block-title', title),
                  ...(language ? [h('span.code-block-language.is-pill', language)] : []),
                ]
              : [h('span.code-block-language', language || labels.code)]),
          ]),
          h('div.code-block-actions', actions),
        ]);

    const body = h('div.code-body', [pre]);
    const windowChildren: Element[] = plan.isCompact ? [body, header] : [header, body];

    if (plan.isLong) {
      const expandText = labels.expandLines(plan.lineCount);
      const expand = button('code-block-expand-button', id, expandText, expandText, {
        ariaExpanded: 'false',
      });
      windowChildren.push(h('div.code-block-footer', { dataCodeChrome: '' }, [expand]));
    }

    const blockClasses = ['code-block'];
    if (plan.isLong) blockClasses.push('is-long');
    if (plan.isCompact) blockClasses.push('is-compact');
    if (showLineNumbers) blockClasses.push('has-line-numbers');
    if (showLineNumbers && plan.forceLineNumbers) blockClasses.push('force-line-numbers');
    if (showLineNumbers && plan.lineCount >= 100) blockClasses.push('has-wide-gutter');
    if (hasFocus) blockClasses.push('has-focus');

    const block = h(
      'div',
      {
        className: blockClasses,
        dataLineCount: String(plan.lineCount),
        dataCodeKind: plan.codeKind,
      },
      [h('div.code-window', windowChildren)],
    );
    parent.children[index] = block;
    return SKIP;
  });
}
