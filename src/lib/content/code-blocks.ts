import type { Element, Nodes, Root } from 'hast';
import { h } from 'hastscript';
import { SKIP, visit } from 'unist-util-visit';
import { getCodeBlockLabels } from './code-labels';

const languageMap: Record<string, string> = {
  js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript',
  py: 'Python', python: 'Python', html: 'HTML', css: 'CSS', scss: 'SCSS', sass: 'Sass',
  less: 'LESS', md: 'Markdown', markdown: 'Markdown', json: 'JSON', bash: 'Bash', sh: 'Shell',
  shell: 'Shell', zsh: 'Zsh', fish: 'Fish', sql: 'SQL', go: 'Go', golang: 'Go', java: 'Java',
  c: 'C', cpp: 'C++', cxx: 'C++', cc: 'C++', cs: 'C#', csharp: 'C#', rust: 'Rust', rs: 'Rust',
  rb: 'Ruby', ruby: 'Ruby', php: 'PHP', swift: 'Swift', kt: 'Kotlin', kotlin: 'Kotlin',
  dart: 'Dart', yaml: 'YAML', yml: 'YAML', xml: 'XML', r: 'R', scala: 'Scala', sc: 'Scala',
  groovy: 'Groovy', lua: 'Lua', perl: 'Perl', pl: 'Perl', hs: 'Haskell', haskell: 'Haskell',
  erl: 'Erlang', erlang: 'Erlang', elixir: 'Elixir', ex: 'Elixir', clj: 'Clojure',
  clojure: 'Clojure', coffee: 'CoffeeScript', coffeescript: 'CoffeeScript', fsharp: 'F#', fs: 'F#',
  vb: 'Visual Basic', vba: 'Visual Basic', matlab: 'MATLAB', m: 'MATLAB', pas: 'Pascal',
  pascal: 'Pascal', delphi: 'Delphi', d: 'D', ada: 'Ada', fortran: 'Fortran', f: 'Fortran',
  cobol: 'COBOL', lisp: 'Lisp', scm: 'Scheme', scheme: 'Scheme', rkt: 'Racket', racket: 'Racket',
  jl: 'Julia', julia: 'Julia', tcl: 'Tcl', awk: 'Awk', v: 'V', zig: 'Zig', nim: 'Nim',
  crystal: 'Crystal', cr: 'Crystal', htm: 'HTML', vue: 'Vue', svelte: 'Svelte', toml: 'TOML',
  ini: 'INI', ps1: 'PowerShell', powershell: 'PowerShell', bat: 'Batch', cmd: 'Batch', h: 'C',
  hh: 'C++', hpp: 'C++', glsl: 'GLSL', hlsl: 'HLSL', cuda: 'CUDA', pro: 'Prolog', plg: 'Prolog',
};

function languageLabel(code: Element) {
  const classes = code.properties.className;
  if (!Array.isArray(classes)) return '';
  const name = classes.map(String).find(item => item.startsWith('language-'))?.slice(9).toLowerCase();
  if (!name) return '';
  return Object.hasOwn(languageMap, name) ? languageMap[name] : name.charAt(0).toUpperCase() + name.slice(1);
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

function button(className: string, id: string, label: string, aria: string) {
  return h('button.' + className, { type: 'button', ariaControls: [id], ariaLabel: aria, disabled: true }, [
    h('span.cb-icon', { ariaHidden: 'true' }), h('span.cb-label', label),
  ]);
}

// 只增强标准代码块。由应用生成的工具栏不属于可搜索正文，也不进入 pre 的可复制文本。
export function wrapCodeBlocks(tree: Root, locale: string, ids: string[]) {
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
    const language = languageLabel(code);
    Object.assign(pre.properties, {
      id, className: ['code-container'], tabIndex: 0, role: 'group',
      ariaLabel: language ? language + ' ' + labels.code : labels.code,
    });
    const toolbar = h('div.window-controls', [
      h('div.window-dots', { ariaHidden: 'true' }, ['close', 'minimize', 'maximize'].map(name => h('span.window-dot.' + name))),
      h('div.code-block-language', language || labels.code),
      h('div.code-block-actions', [
        button('code-block-copy-button', id, labels.copy, labels.copyAria),
        h('span.sr-only', { role: 'status', ariaAtomic: 'true' }),
      ]),
    ]);
    const long = text.replace(/\n$/, '').split('\n').length > 20;
    const block = h(long ? 'div.code-block.is-long' : 'div.code-block', [h('div.code-window', [toolbar, pre])]);
    if (long) {
      const expand = button('code-block-expand-button', id, labels.expand, labels.expandAria);
      expand.properties.ariaExpanded = 'false';
      block.children.push(expand);
    }
    parent.children[index] = block;
    return SKIP;
  });
}
