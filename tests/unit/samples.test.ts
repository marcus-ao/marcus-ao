import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { resolveFromRoot } from '@/lib/config/paths';

type Stem = 'faculty-demo' | 'quotes-demo';
type SampleRecord = Record<string, string | string[]>;

const FIELDS: Record<Stem, readonly string[]> = {
  'faculty-demo': ['Name', 'Position', 'Email', 'Research', 'Link'],
  'quotes-demo': ['text', 'author', 'tags'],
};

class SampleError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`示例文件不符合批准规则或格式，未输出原始数据（${code}）`);
    this.name = 'SampleError';
    this.code = code;
  }
}

function fail(code: string): never {
  throw new SampleError(code);
}

function requireRule(condition: unknown, code = 'ValidationError'): asserts condition {
  if (!condition) fail(code);
}

// 手写严格 JSON 递归下降解析器，在任意对象层级阻断重复键（原生 JSON.parse 会静默覆盖前值）。
function parseStrictJson(source: string): unknown {
  let index = 0;
  const len = source.length;

  function skipWs() {
    while (index < len) {
      const ch = source.charCodeAt(index);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) index++;
      else break;
    }
  }

  function parseString(): string {
    requireRule(source[index] === '"', 'JsonParseError');
    const start = index;
    index++;
    while (index < len) {
      const ch = source.charCodeAt(index);
      if (ch === 0x22) {
        index++;
        try {
          return JSON.parse(source.slice(start, index)) as string;
        } catch {
          fail('JsonParseError');
        }
      }
      if (ch === 0x5c) {
        index += 2;
        continue;
      }
      if (ch < 0x20) fail('JsonParseError');
      index++;
    }
    fail('JsonParseError');
  }

  function parseNumber(): number {
    const start = index;
    if (source[index] === '-') index++;
    if (source[index] === '0') {
      index++;
    } else if (index < len && source.charCodeAt(index) >= 0x31 && source.charCodeAt(index) <= 0x39) {
      while (index < len && source.charCodeAt(index) >= 0x30 && source.charCodeAt(index) <= 0x39) index++;
    } else {
      fail('JsonParseError');
    }
    if (source[index] === '.') {
      index++;
      const fracStart = index;
      while (index < len && source.charCodeAt(index) >= 0x30 && source.charCodeAt(index) <= 0x39) index++;
      requireRule(index > fracStart, 'JsonParseError');
    }
    if (source[index] === 'e' || source[index] === 'E') {
      index++;
      if (source[index] === '+' || source[index] === '-') index++;
      const expStart = index;
      while (index < len && source.charCodeAt(index) >= 0x30 && source.charCodeAt(index) <= 0x39) index++;
      requireRule(index > expStart, 'JsonParseError');
    }
    const num = Number(source.slice(start, index));
    requireRule(Number.isFinite(num), 'JsonParseError');
    return num;
  }

  function parseArray(): unknown[] {
    index++; // '['
    skipWs();
    const items: unknown[] = [];
    if (source[index] === ']') {
      index++;
      return items;
    }
    while (true) {
      items.push(parseValue());
      skipWs();
      if (source[index] === ',') {
        index++;
        skipWs();
        continue;
      }
      requireRule(source[index] === ']', 'JsonParseError');
      index++;
      return items;
    }
  }

  function parseObject(): Record<string, unknown> {
    index++; // '{'
    skipWs();
    const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    const seen = new Set<string>();
    if (source[index] === '}') {
      index++;
      return { ...obj };
    }
    while (true) {
      skipWs();
      const key = parseString();
      requireRule(!seen.has(key), 'JsonDuplicateKeyError');
      seen.add(key);
      skipWs();
      requireRule(source[index] === ':', 'JsonParseError');
      index++;
      obj[key] = parseValue();
      skipWs();
      if (source[index] === ',') {
        index++;
        continue;
      }
      requireRule(source[index] === '}', 'JsonParseError');
      index++;
      return { ...obj };
    }
  }

  function parseValue(): unknown {
    skipWs();
    requireRule(index < len, 'JsonParseError');
    const ch = source[index];
    if (ch === '{') return parseObject();
    if (ch === '[') return parseArray();
    if (ch === '"') return parseString();
    if (ch === '-' || (ch !== undefined && ch >= '0' && ch <= '9')) return parseNumber();
    if (source.startsWith('true', index)) { index += 4; return true; }
    if (source.startsWith('false', index)) { index += 5; return false; }
    if (source.startsWith('null', index)) { index += 4; return null; }
    fail('JsonParseError');
  }

  const result = parseValue();
  skipWs();
  requireRule(index === len, 'JsonParseError');
  return result;
}

// 严格 RFC 4180 CSV 解析器：支持双引号内跨行换行符与 "" 转义，拒绝畸形引号与列数错位。
function parseStrictCsv(source: string, fields: readonly string[]): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const len = source.length;

  function parseField(): string {
    if (source[i] === '"') {
      i++;
      let value = '';
      while (i < len) {
        const ch = source[i];
        if (ch === '"') {
          if (source[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i++;
          // 闭引号后只能紧跟逗号、换行或文本结束
          requireRule(i === len || source[i] === ',' || source[i] === '\n' || source[i] === '\r', 'CsvParseError');
          return value;
        }
        if (ch === '\r' && source[i + 1] === '\n') {
          value += '\n';
          i += 2;
        } else {
          value += ch;
          i++;
        }
      }
      fail('CsvParseError');
    }
    let value = '';
    while (i < len) {
      const ch = source[i];
      if (ch === ',' || ch === '\n' || ch === '\r') break;
      requireRule(ch !== '"', 'CsvParseError');
      value += ch;
      i++;
    }
    return value;
  }

  while (i < len) {
    row.push(parseField());
    if (i < len && source[i] === ',') {
      i++;
      if (i === len) {
        row.push('');
        rows.push(row);
        row = [];
      }
      continue;
    }
    if (i < len && source[i] === '\r') {
      requireRule(source[i + 1] === '\n', 'CsvParseError');
      i += 2;
    } else if (i < len && source[i] === '\n') {
      i++;
    }
    rows.push(row);
    row = [];
  }
  if (row.length > 0) rows.push(row);
  requireRule(rows.length >= 2, 'CsvParseError');

  const header = rows[0]!;
  requireRule(header.length === fields.length && header.every((col, idx) => col === fields[idx]), 'CsvHeaderError');

  const records: Record<string, string>[] = [];
  for (const dataRow of rows.slice(1)) {
    requireRule(dataRow.length === fields.length, 'CsvRowWidthError');
    const obj: Record<string, string> = {};
    for (let col = 0; col < fields.length; col++) {
      obj[fields[col]!] = dataRow[col]!;
    }
    records.push(obj);
  }
  return records;
}

type XmlElement = {
  tag: string;
  children: XmlElement[];
  text: string;
};

function decodeXmlText(raw: string): string {
  return raw.replace(/&([^;]+);/g, (_match, entity: string) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (/^#[0-9]+$/.test(entity)) {
      const code = Number.parseInt(entity.slice(1), 10);
      requireRule(code > 0 && code <= 0x10ffff, 'XmlEntityError');
      return String.fromCodePoint(code);
    }
    if (/^#x[0-9a-fA-F]+$/.test(entity)) {
      const code = Number.parseInt(entity.slice(2), 16);
      requireRule(code > 0 && code <= 0x10ffff, 'XmlEntityError');
      return String.fromCodePoint(code);
    }
    fail('XmlEntityError');
  });
}

// 严格 XML 子集解析器：只允许精确 UTF-8 声明、无属性标签与纯文本/子元素节点，拒绝注释/PI/DOCTYPE/CDATA/属性/混合文本。
function parseStrictXml(source: string, fields: readonly string[]): SampleRecord[] {
  let index = 0;
  const len = source.length;
  const isWs = (ch: string | undefined) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';

  function skipWs() {
    while (index < len && isWs(source[index])) index++;
  }

  // 允许且严格校验开头的 XML 声明（如 <?xml version='1.0' encoding='utf-8'?>）
  if (source.startsWith('<?xml')) {
    const end = source.indexOf('?>', 5);
    requireRule(end !== -1, 'XmlDeclError');
    const decl = source.slice(5, end);
    const match = decl.match(/^\s+version=(['"])1\.0\1(?:\s+encoding=(['"])utf-8\2)?\s*$/i);
    requireRule(match, 'XmlDeclError');
    index = end + 2;
  }

  skipWs();
  requireRule(index < len && source[index] === '<', 'XmlParseError');

  function readTagName(): string {
    const start = index;
    while (index < len) {
      const ch = source[index]!;
      if (/[A-Za-z0-9._-]/.test(ch)) index++;
      else break;
    }
    requireRule(index > start && /^[A-Za-z_]/.test(source[start]!), 'XmlTagError');
    return source.slice(start, index);
  }

  function parseElement(): XmlElement {
    requireRule(source[index] === '<', 'XmlParseError');
    index++;
    // 禁止注释、DOCTYPE、CDATA、处理指令和孤立闭合标签
    requireRule(source[index] !== '!' && source[index] !== '?' && source[index] !== '/', 'XmlMarkupError');
    const tag = readTagName();
    // 严禁任何属性（包括 xmlns）或自闭合简写
    requireRule(source[index] === '>', 'XmlAttributeError');
    index++;

    const children: XmlElement[] = [];
    let rawText = '';

    while (index < len) {
      const nextTag = source.indexOf('<', index);
      requireRule(nextTag !== -1, 'XmlUnclosedError');
      const chunk = source.slice(index, nextTag);
      requireRule(!chunk.includes(']]>'), 'XmlMarkupError');
      index = nextTag;

      if (source.startsWith('</', index)) {
        if (children.length > 0) {
          requireRule(!chunk.trim(), 'XmlTailTextError');
        } else {
          rawText += chunk;
        }
        index += 2;
        const closeTag = readTagName();
        requireRule(closeTag === tag && source[index] === '>', 'XmlCloseTagError');
        index++;
        if (children.length > 0) {
          requireRule(!rawText.trim(), 'XmlMixedTextError');
          return { tag, children, text: '' };
        }
        requireRule(!rawText.includes('&') || /^([^&]|&(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)*$/.test(rawText), 'XmlEntityError');
        return { tag, children, text: decodeXmlText(rawText) };
      }

      // 遇到子元素前，只允许纯空白文本
      requireRule(!chunk.trim(), 'XmlMixedTextError');
      requireRule(!rawText.trim(), 'XmlMixedTextError');
      children.push(parseElement());
    }
    fail('XmlUnclosedError');
  }

  const root = parseElement();
  skipWs();
  requireRule(index === len, 'XmlTrailingError');

  requireRule(root.tag === 'items' && root.children.length === 3, 'XmlStructureError');
  const records: SampleRecord[] = [];
  for (const item of root.children) {
    requireRule(
      item.tag === 'item'
      && item.children.length === fields.length
      && item.children.every((child, idx) => child.tag === fields[idx]),
      'XmlItemError',
    );
    const record: SampleRecord = {};
    for (const node of item.children) {
      if (node.tag === 'tags') {
        requireRule(
          node.children.length > 0 && node.children.every(v => v.tag === 'value' && v.children.length === 0),
          'XmlTagsError',
        );
        record[node.tag] = node.children.map(v => v.text);
      } else {
        requireRule(node.children.length === 0, 'XmlLeafError');
        record[node.tag] = node.text;
      }
    }
    records.push(record);
  }
  return records;
}

function collectStrings(value: unknown, out: string[]) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
}

export async function verifyTutorialSamples(rootDir: string): Promise<void> {
  try {
    for (const stem of Object.keys(FIELDS) as Stem[]) {
      const fields = FIELDS[stem];
      const readSample = async (ext: string) => {
        try {
          return await readFile(join(rootDir, stem + ext), 'utf8');
        } catch {
          fail('ReadError');
        }
      };

      const jsonRaw = await readSample('.json');
      const parsedJson = parseStrictJson(jsonRaw);
      requireRule(Array.isArray(parsedJson) && parsedJson.length === 3, 'JsonShapeError');

      const records: SampleRecord[] = [];
      for (const entry of parsedJson) {
        requireRule(entry && typeof entry === 'object' && !Array.isArray(entry), 'JsonRecordError');
        const obj = entry as Record<string, unknown>;
        const keys = Object.keys(obj);
        requireRule(keys.length === fields.length && fields.every(f => Object.hasOwn(obj, f)), 'JsonFieldsError');
        const normalized: SampleRecord = {};
        for (const field of fields) {
          const val = obj[field];
          if (stem === 'quotes-demo' && field === 'tags') {
            requireRule(Array.isArray(val) && val.length > 0 && val.every(item => typeof item === 'string'), 'JsonTagsError');
            normalized[field] = val as string[];
          } else {
            requireRule(typeof val === 'string', 'JsonFieldTypeError');
            normalized[field] = val as string;
          }
        }
        records.push(normalized);
      }

      const csvRaw = await readSample('.csv');
      const csvRowsRaw = parseStrictCsv(csvRaw, fields);
      const csvRecords: SampleRecord[] = csvRowsRaw.map(row => {
        if (stem !== 'quotes-demo') return { ...row };
        const parsedTags = parseStrictJson(row.tags ?? '');
        requireRule(Array.isArray(parsedTags) && parsedTags.length > 0 && parsedTags.every(item => typeof item === 'string'), 'CsvTagsError');
        return { ...row, tags: parsedTags as string[] };
      });

      const xmlRaw = await readSample('.xml');
      const xmlRecords = parseStrictXml(xmlRaw, fields);

      if (stem === 'quotes-demo') {
        const authors = new Set(['示例作者甲', '示例作者乙', '示例作者丙']);
        for (const row of records) {
          requireRule(typeof row.author === 'string' && authors.has(row.author), 'AuthorWhitelistError');
        }
      } else {
        requireRule(records.some(row => typeof row.Research === 'string' && row.Research.includes('\n')), 'MultilineResearchError');
        const suffixes = ['a', 'b', 'c'] as const;
        const labels = ['甲', '乙', '丙'] as const;
        for (let i = 0; i < records.length; i++) {
          const row = records[i]!;
          const suffix = suffixes[i]!;
          const label = labels[i]!;
          requireRule(row.Name === '示例教师' + label, 'FacultyNameError');
          requireRule(row.Email === `demo-${suffix}@example.invalid`, 'FacultyEmailError');
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(String(row.Link));
          } catch {
            fail('FacultyUrlError');
          }
          requireRule(
            parsedUrl.protocol === 'https:'
            && parsedUrl.host === 'example.invalid'
            && parsedUrl.hostname === 'example.invalid'
            && !parsedUrl.port
            && !parsedUrl.username
            && !parsedUrl.password
            && parsedUrl.pathname === '/faculty/' + suffix
            && !parsedUrl.search
            && !parsedUrl.hash,
            'FacultyUrlError',
          );
        }
      }

      const strings: string[] = [];
      collectStrings(records, strings);
      for (const text of strings) {
        for (const match of text.matchAll(/[\w.+-]+@[\w.-]+/g)) {
          requireRule(match[0].endsWith('@example.invalid'), 'EmailDomainError');
        }
      }

      try {
        assert.deepEqual(records, csvRecords);
        assert.deepEqual(records, xmlRecords);
      } catch {
        fail('FormatMismatchError');
      }
    }
  } catch (error) {
    if (error instanceof SampleError) throw error;
    fail('UnexpectedError');
  }
}

async function createFixture(t: TestContext) {
  const temp = await mkdtemp(join(tmpdir(), 'blog-sample-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const sourceDir = resolveFromRoot('content/blog/scrapy-primary-information-crawling');
  for (const stem of ['faculty-demo', 'quotes-demo'] as const) {
    for (const type of ['json', 'csv', 'xml']) {
      const file = `${stem}.${type}`;
      const content = await readFile(join(sourceDir, file), 'utf8');
      await writeFile(join(temp, file), content);
    }
  }
  await verifyTutorialSamples(temp);

  async function expectRejected() {
    let caught: unknown;
    try {
      await verifyTutorialSamples(temp);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error, '预期样本校验抛错但通过了');
    const message = caught.message;
    assert.match(message, /批准规则/);
    assert.doesNotMatch(message, /private-canary|示例教师|示例作者|Traceback/);
    for (const secretPath of [temp, process.cwd(), resolveFromRoot()]) {
      assert.ok(!message.includes(secretPath), '错误消息不应包含本机路径');
    }
  }

  return { temp, expectRejected };
}

test('直接校验仓库中的 6 份真实教程样例文件', async () => {
  await verifyTutorialSamples(resolveFromRoot('content/blog/scrapy-primary-information-crawling'));
});

test('拒绝三份格式同步替换的未批准地址，不在错误中泄露资料或路径', async t => {
  const { temp, expectRejected } = await createFixture(t);
  for (const type of ['json', 'csv', 'xml']) {
    const file = join(temp, 'faculty-demo.' + type);
    const source = await readFile(file, 'utf8');
    await writeFile(file, source.replace('demo-a@example.invalid', 'private-canary@example.test'));
  }
  await expectRejected();
});

test('拒绝 JSON 任意层级的同名重复键，且不泄露私密值或路径', async t => {
  const { temp, expectRejected } = await createFixture(t);
  const file = join(temp, 'quotes-demo.json');
  const source = await readFile(file, 'utf8');
  const mutated = source.replace(
    '"author": "示例作者甲",',
    '"author": "private-canary",\n    "author": "示例作者甲",',
  );
  assert.notEqual(mutated, source);
  await writeFile(file, mutated);
  await expectRejected();
});

test('XML 不能夹带属性、混合文本、注释、处理指令或额外节点', async t => {
  const { temp, expectRejected } = await createFixture(t);
  const file = join(temp, 'quotes-demo.xml');
  const source = await readFile(file, 'utf8');
  for (const [target, replacement] of [
    ['<items>', '<items note="private-canary">'],
    ['<items>', '<items xmlns:unused="urn:private-canary">'],
    ['<items>', '<!DOCTYPE items [<!ENTITY name "private-canary">]><items>'],
    ["encoding='utf-8'", "encoding='private-canary'"],
    ['<value>', '<value note="private-canary">'],
    ['<items>', '<items>private-canary'],
    ['<item>', '<item>private-canary'],
    ['<tags>', '<tags>private-canary'],
    ['</text>', '</text>private-canary'],
    ['</value>', '</value>private-canary'],
    ['<items>', '<!-- private-canary --><items>'],
    ['<author>', '<?private-canary check?><author>'],
    ['</items>', '</items><?private-canary check?>'],
    ['</value>', '<extra>private-canary</extra></value>'],
    ['<value>阅读</value>', '<private-canary>阅读</private-canary>'],
  ] as const) {
    const changed = source.replace(target, replacement);
    assert.ok(changed !== source);
    await writeFile(file, changed);
    await expectRejected();
  }
});
