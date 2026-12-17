import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPostDate } from '@/lib/utils/dates';
import { parseSource, readSources } from '@/lib/content/source';
import { safeSegments } from '@/lib/content/paths';
import { expectedEntries, publicationSources, rejectedSources } from '../fixtures/publication';

const name = 'blog/synthetic.md';
const header = ['status: published', 'title: Demo', 'date: 2024-02-29'];
const make = (...lines: string[]) => ['---', ...lines, '---', '正文'].join('\n');

test('本地原稿必须明确批准且含有效正文，草稿不作为正文', async () => {
  const { sources } = await readSources('content');
  assert.ok(sources.length);
  for (const source of sources) {
    assert.ok(source.body.trim().length > 0);
    assert.ok(!Object.hasOwn(source.post, 'status'));
  }
  const sourceMap: Record<string, string | Buffer> = publicationSources;
  for (const entry of expectedEntries) {
    const file = `${entry.section}/${entry.slug}.md`;
    const result = parseSource(file, String(sourceMap[file]));
    const expected = { ...entry };
    Reflect.deleteProperty(expected, 'readingTime');
    assert.deepEqual(result?.post, expected);
    assert.ok(result && result.body.trim().length > 0);
  }
  assert.equal(parseSource('share/draft.md', String(publicationSources['share/draft.md'])), null);
  assert.throws(() => parseSource(name, rejectedSources['blog/invalid-date.md']), /\[date\]/);
  assert.throws(() => parseSource(name, rejectedSources['blog/external-post.md']), /\[external\]/);
});

test('表头允许 BOM、CRLF、闰日、专辑、标签去重与显式语言', () => {
  const source = '\ufeff' + make(...header, 'locale: zh-CN', 'album: Demo', 'artist: A', 'albumDate: "2002"',
    'tags: [重复, " 重复 ", ABC]').replaceAll('\n', '\r\n');
  const result = parseSource(name, source);
  assert.equal(result?.body, '正文');
  assert.equal(result?.post.album, 'Demo');
  assert.equal(result?.post.artist, 'A');
  assert.equal(result?.post.albumDate, '2002');
  assert.equal(result?.post.locale, 'zh-CN');
  assert.deepEqual(result?.post.tags, ['重复', 'ABC']);
  for (const zone of ['Pacific/Kiritimati', 'America/Los_Angeles', 'UTC']) {
    assert.equal(formatPostDate(result?.post.date, 'en-US', { day: 'numeric', timeZone: zone }), '29');
  }
});

test('错误定位到相对文件和字段，不输出敏感值、原文或栈内容', () => {
  const reject = (raw: string, field: string) => assert.throws(() => parseSource(name, raw), error =>
    error instanceof Error && error.message.startsWith(name + ' [' + field)
      && !error.message.includes('PRIVATE') && !error.message.includes(process.cwd()));
  reject('---\ntitle: PRIVATE', 'frontmatter');
  reject('prefix\n' + make(...header), 'frontmatter');
  reject(make('title: [PRIVATE'), 'frontmatter');
  reject(make('[]'), 'frontmatter');
  reject(make(...header, 'mystery: PRIVATE'), 'mystery');
  reject(make(...header.slice(1)), 'status');
  reject(make(...header).replace('published', 'PRIVATE'), 'status');
  reject(make(...header).replace('Demo', '""'), 'title');
  reject(make(...header).replace('Demo', '42'), 'title');
  for (const value of ['2025-02-29', '"2025-02-29"', '2024-02-31', '2024-1-2', '2024-03-01T05:00:00Z', 'true']) {
    reject(make(...header).replace('2024-02-29', value), 'date');
  }
  for (const line of ['updated: 2023-11-30', 'updated: 2024-13-01', 'locale: fr-FR', 'tags: [false]',
    'tags: [""]', 'tags: string', 'description: null', 'image: //example.invalid/PRIVATE',
    'external: https://example.invalid/PRIVATE', 'artist: []']) {
    reject(make(...header, line), line.split(':')[0] ?? '');
  }
  reject(make(...header).replace('正文', ''), 'content');
  reject(make(...header).replace('正文', 'External Notion article.'), 'content');
});

test('原始路径不接受空段、路径分隔歧义、隐藏名或已编码文件名', () => {
  for (const value of ['../a', '.hidden/x', 'a//b', 'a\\b', 'a%2Fb', 'a%20b', 'a#b', 'x?x', 'x\0', 'C/ .']) {
    assert.equal(safeSegments(value), null);
  }
  assert.deepEqual(safeSegments('中文/100% 的笔记'), ['中文', '100% 的笔记']);
  assert.throws(() => parseSource('elsewhere/a.md', make(...header)), /section/);
});

test('路由末段与标签不能使用 Next 的 .rsc 后缀，普通扩展名不受影响', () => {
  for (const value of ['summary.rsc', 'x.prefetch.rsc']) {
    assert.throws(() => parseSource('blog/' + value + '.md', make(...header)), /slug/);
    assert.throws(() => parseSource(name, make(...header, 'tags: [' + value + ']')), /tags/);
  }
  assert.ok(parseSource('blog/section.rsc/demo.json.md', make(...header, 'tags: [plan.html]')));
});

test('拒绝与完整动态模板重名的实际页面，不扩大到嵌套路径和其他方括号', () => {
  assert.throws(() => parseSource('blog/[...slug].md', make(...header)), /路由模板/);
  assert.throws(() => parseSource('share/[...slug].md', make(...header)), /路由模板/);
  assert.throws(() => parseSource(name, make(...header, 'tags: ["[tag]"]')), /路由模板/);
  assert.ok(parseSource('blog/folder/[...slug].md', make(...header, 'tags: ["[id]"]')));
});
