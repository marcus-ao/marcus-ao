import assert from 'node:assert/strict';
import { readFile, rename, symlink, unlink } from 'node:fs/promises';
import test from 'node:test';
import hashes from '@manifests/retired-hashes.json';
import { retiredAssets, retiredPath } from '@/lib/content/retired';
import { openCatalog } from '@/lib/content/catalog';
import type { Post } from '@/lib/content/model';
import type { SearchDefaultItem } from '@/lib/search/pagefind-index';
import { fixture } from '../fixtures/site';
import { expectedEntries, expectedDownloads, publicationSources, rejectedSources } from '../fixtures/publication';

const articleKey = 'blog/笔记/入门 一.md' as const;
const article = 'content/' + articleKey;
const original = String(publicationSources[articleKey]);
const listing = 'build/content/manifest.json';
const defaultsFile = 'build/content/search-defaults.json';
const pagefindEntry = 'public/pagefind/pagefind-entry.json';

test('分离的清单、正文、搜索、标签、审批资源与期望公开集合逐项一致', async t => {
  const { build, text, list, at, data, getSearchRecords } = await fixture(t);
  const first = await build();
  assert.equal(first.compiled, 3);
  const { manifest } = first;
  assert.deepEqual(manifest.posts.map(post => {
    const copy: Partial<Post> = { ...post };
    delete copy.og;
    return copy;
  }), expectedEntries);
  assert.deepEqual(JSON.parse(await text(listing)), manifest);
  assert.deepEqual(openCatalog(manifest).topics.get('合集')?.members, ['blog/笔记/入门 一', 'share/reading-list']);
  const rawDefaults = await text(defaultsFile);
  const defaults = JSON.parse(rawDefaults) as SearchDefaultItem[];
  assert.deepEqual(defaults.map(item => item.href), expectedEntries.map(item => item.href));
  const records = getSearchRecords();
  assert.deepEqual(records.map(item => item.url), expectedEntries.map(item => item.href));
  assert.ok(records[1]?.content.includes('Notes on essays and books.'));
  assert.doesNotMatch(rawDefaults + JSON.stringify(records) + JSON.stringify(manifest), /DRAFT_ONLY|草稿独有|隐藏|my pic|\\.md"/);
  assert.match(await text(pagefindEntry), /"zh-cn"/);
  const resources = JSON.parse(await text('build/content/resources.json'));
  assert.deepEqual(resources.map((x: { key: string }) => x.key), ['/pics/nighthawks.webp', 'blog/shared/cover.webp', data]);
  const published = await list('public/content');
  assert.deepEqual(published.filter(file => file.includes('.')), ['blog/shared/cover.webp']);
  assert.deepEqual((await list('build/content/downloads')).filter(file => file.includes('.')), [data]);
  const id = manifest.bodies['blog/笔记/入门 一'];
  const { contentHtml } = JSON.parse(await text('build/content/bodies/' + id + '.json'));
  assert.ok(contentHtml.includes('href="' + expectedDownloads[0] + '"'));
  assert.ok(contentHtml.replace(/<[^>]+>/g, '').includes('**"name"**'));
  assert.equal(await text('build/content/downloads/' + data), publicationSources[data]);
  assert.deepEqual(await readFile(at('public/content/blog/shared/cover.webp')), publicationSources['blog/shared/cover.webp']);
  const again = await build();
  assert.equal(again.compiled, 0);
  assert.deepEqual(again.manifest, manifest);
});

test('增加标签只刷新元数据，编辑一篇只重编一篇，撤稿清除独占资源和缓存', async t => {
  const { build, put, list, at, text, data, getSearchRecords } = await fixture(t);
  const { manifest } = await build();
  const tagged = original.replace('入门]', '入门, 新标签]');
  await put(article, tagged);
  const metadata = await build();
  assert.equal(metadata.compiled, 0);
  assert.notEqual(metadata.manifest.revision, manifest.revision);
  assert.notEqual(metadata.manifest.posts[0]?.og, manifest.posts[0]?.og);
  assert.ok(openCatalog(metadata.manifest).topics.has('新标签'));
  await put(article, tagged + '\n新增的文字段落。');
  assert.equal((await build()).compiled, 1);
  assert.match(JSON.stringify(getSearchRecords()), /新增的文字段落/);
  await put(article, tagged.replace('published', 'draft'));
  const after = await build();
  assert.equal(after.compiled, 0);
  assert.equal(after.manifest.posts.length, 2);
  assert.equal(after.manifest.topics.length, 2);
  assert.doesNotMatch(await text(defaultsFile) + JSON.stringify(getSearchRecords()), /新标签|新增的文字段落/);
  await assert.rejects(readFile(at('build/content/downloads/' + data)), { code: 'ENOENT' });
  await assert.rejects(readFile(at('public/content/' + data)), { code: 'ENOENT' });
  assert.equal((await list('build/content/cache')).length, 2);
  assert.ok((await list('public/content')).includes('blog/shared/cover.webp'));
});

test('相对地址、编码、片段、引用、嵌图和普通站内路径分别解析，图片写入实际尺寸', async t => {
  const { build, put, text } = await fixture(t);
  await put(article, original + [
    '', '## 小节', '', '![图](../shared/cover.webp?a=1#b)', '', '![[../shared/cover.webp|说明]]', '',
    '[下载](files/%E7%A4%BA%E4%BE%8B%20%E6%95%B0%E6%8D%AE.csv)', '',
    '[编码扩展名](<./files/示例 数据%2Ecsv?rev=123#row1>)', '',
    '[章节](#小节) [首页](/) [文章](/share/notes/no_cover.md) [[/share/notes/no_cover|随笔]]',
  ].join('\n'));
  const { manifest } = await build();
  const html = JSON.parse(await text('build/content/bodies/' + manifest.bodies['blog/笔记/入门 一'] + '.json')).contentHtml;
  assert.match(html, /src="\/content\/blog\/shared\/cover.webp\?a=1#b"/);
  assert.equal(html.match(/width="\d+" height="\d+"/g).length, 2);
  assert.equal(html.match(/href="\/share\/notes\/no_cover"/g).length, 2);
  assert.match(html, /href="\/"/);
  assert.ok(html.includes(expectedDownloads[0].split('?')[0] + '?rev=123#row1'));
  assert.doesNotMatch(html, /%25E7/);
});

test('拒绝未授权用途、穿越、缺文件、悬空锚点、重名和旧资料，不改变上一次产物', async t => {
  const { build, put, text, at, data, approvals, approve } = await fixture(t);
  await build();
  const originalManifest = await text(listing);
  const oldDefaults = await text(defaultsFile);
  const oldEntry = await text(pagefindEntry);
  for (const bad of ['[a](../../escape.csv)', '[a](files%2Fdata.csv)', '![a](../shared/no.webp)',
    '[a](/no-page)', '[a](#missing)', '[a](//example.invalid/file)', '[x](missing.md)']) {
    await put(article, original + '\n' + bad);
    await assert.rejects(build(), /入门 一.md/);
  }
  await put(article, original);
  for (const [file, value] of Object.entries(rejectedSources)) {
    await put('content/' + file, value);
    await assert.rejects(build(), error => error instanceof Error && error.message.startsWith(file));
    await unlink(at('content/' + file));
  }
  const dataRule = approvals[data];
  assert.ok(dataRule);
  dataRule.uses = ['cover'];
  await approve();
  await assert.rejects(build(), /未经批准/);
  dataRule.uses = ['download'];
  await approve();
  await put('content/' + data, 'PRIVATE');
  await assert.rejects(build(), /摘要/);
  await unlink(at('content/' + data));
  await assert.rejects(build(), /不存在/);
  await put('content/blog/scrapy-primary-information-crawling/teachers.json', 'PRIVATE');
  await assert.rejects(build(), /已撤回/);
  assert.equal(await text(listing), originalManifest);
  assert.equal(await text(defaultsFile), oldDefaults);
  assert.equal(await text(pagefindEntry), oldEntry);
  assert.equal(await text('build/content/downloads/' + data), publicationSources[data]);
});

test('隐藏素材和孤立文件不进入输出，源或输出目录符号链接必须中止', async t => {
  const { build, put, list, at } = await fixture(t);
  await put('content/.hidden/data.csv', 'PRIVATE');
  await put('content/blog/orphan.xml', 'PRIVATE');
  await build();
  assert.ok(!(await list('public/content')).some(file => /orphan|hidden/.test(file)));
  await symlink(at('content/blog/shared/cover.webp'), at('content/blog/extra.webp'));
  await assert.rejects(build(), /符号链接/);
  await unlink(at('content/blog/extra.webp'));
  await rename(at('public'), at('other'));
  await symlink(at('other'), at('public'), 'dir');
  await assert.rejects(build(), /符号链接/);
});

test('缓存损坏或授权变更不能沿用上一次正文，清理后可重建', async t => {
  const { build, put, text, list, at, data, approvals, approve } = await fixture(t);
  const first = await build();
  const filename = 'build/content/cache/' + (await list('build/content/cache'))[0];
  await put(filename, 'CORRUPTED');
  await assert.rejects(build(), /缓存已损坏/);
  assert.deepEqual(JSON.parse(await text(listing)), first.manifest);
  await unlink(at(filename));
  assert.equal((await build()).compiled, 1);
  // 校验恶意构造的畸形缓存结构与 BLOG_NO_CACHE 跳过读取。
  const latest = 'build/content/cache/' + (await list('build/content/cache'))[0];
  const badPayload = JSON.stringify({ offset: 0, dependencies: [], result: { contentHtml: '<script>x</script>' } });
  const { cacheDigest } = await import('@/lib/content/catalog');
  await put(latest, cacheDigest(latest.split('/').pop()!, badPayload) + '\n' + badPayload);
  await assert.rejects(build(), /缓存已损坏/);
  process.env.BLOG_NO_CACHE = '1';
  try {
    assert.equal((await build()).compiled, 3);
  } finally {
    delete process.env.BLOG_NO_CACHE;
  }
  delete approvals[data];
  await approve();
  await assert.rejects(build(), /未经批准/);
  assert.equal(await text('build/content/downloads/' + data), publicationSources[data]);
});

test('阻止不同 Unicode 写法重复授权、共享目录链接及已批准文件被替换为链接', async t => {
  const { build, put, approvals, approve, data, at } = await fixture(t);
  const dataRule = approvals[data];
  assert.ok(dataRule);
  approvals['blog/é.csv'] = dataRule;
  approvals['blog/e\u0301.csv'] = dataRule;
  await approve();
  await assert.rejects(build(), /无效/);
  delete approvals['blog/e\u0301.csv'];
  await approve();
  await rename(at('public/pics'), at('other'));
  await symlink(at('other'), at('public/pics'), 'dir');
  await assert.rejects(build(), /符号链接/);
  await unlink(at('public/pics'));
  await rename(at('other'), at('public/pics'));
  await put('file.csv', publicationSources[data]);
  await unlink(at('content/' + data));
  await symlink(at('file.csv'), at('content/' + data));
  await assert.rejects(build(), /符号链接/);
});

test('原始 picture 的未审批候选无法覆盖已核准的本地图片', async t => {
  const { build, put, text } = await fixture(t);
  await put(article, original + '\n\n<picture><source srcset="/content/share/orphan.webp 1x"><img src="../shared/cover.webp" alt="图"></picture>');
  const { manifest } = await build();
  const html = JSON.parse(await text('build/content/bodies/' + manifest.bodies['blog/笔记/入门 一'] + '.json')).contentHtml;
  assert.doesNotMatch(html, /srcset|orphan\.webp/);
  assert.match(html, /<img src="\/content\/blog\/shared\/cover.webp"/);
});

test('附件和封面即使重复授权也不能混用文件类型', async t => {
  const { build, put, approve, approvals, data } = await fixture(t);
  const dataRule = approvals[data];
  assert.ok(dataRule);
  dataRule.uses = ['download', 'cover'];
  await approve();
  const file = 'share/notes/no_cover.md';
  await put('content/' + file, String(publicationSources[file]).replace('title: 无封面', 'title: 无封面\nimage: /content/' + data));
  await assert.rejects(build(), /类型/);
});

test('目标变更时，实体编码的 WikiLink 也按真实解析结果失效', async t => {
  const { build, put, at, text } = await fixture(t);
  await put(article, original + '\n\n&#91;&#91;/share/reading-list#sec|Open&#93;&#93;');
  const file = 'share/reading-list.md';
  await put('content/' + file, String(publicationSources[file]) + '\n<div id="sec">内容</div>');
  const first = await build();
  await put('content/' + file, String(publicationSources[file]) + '\n## Sec');
  const warm = await build();
  await rename(at('build/content/cache'), at('old-cache'));
  const cold = await build();
  assert.notDeepEqual(first.manifest.bodies, cold.manifest.bodies);
  assert.deepEqual(warm.manifest, cold.manifest);
  const id = warm.manifest.bodies['blog/笔记/入门 一'];
  const html = JSON.parse(await text('build/content/bodies/' + id + '.json')).contentHtml;
  assert.match(html, /href="\/share\/reading-list#sec"/);
});

test('固定公共文件即使未被文章引用也要核验，未知资料不允许直接放入 public', async t => {
  const { build, put, at } = await fixture(t);
  await unlink(at('content/share/notes/no_cover.md'));
  await build();
  await put('public/pics/other.csv', 'PRIVATE');
  await assert.rejects(build(), /未经批准的文件/);
  await unlink(at('public/pics/other.csv'));
  await put('public/pics/nighthawks.webp', 'PRIVATE');
  await assert.rejects(build(), /与批准摘要不符/);
});

test('已发布文章的 slug 可含附件后缀，WikiLink 优先按已知详情识别', async t => {
  const { build, put, text } = await fixture(t);
  await put('content/share/demo.json.md', String(publicationSources['share/notes/no_cover.md']));
  await put(article, original + '\n\n[[/share/demo.json|说明]] [同名文章](/share/demo%2Ejson)');
  const { manifest } = await build();
  const html = JSON.parse(await text('build/content/bodies/' + manifest.bodies['blog/笔记/入门 一'] + '.json')).contentHtml;
  assert.equal(html.split('href="/share/demo.json"').length - 1, 2);
});

test('所有页面都校验宿主锚点，站内路径规范化后保留查询和片段', async t => {
  const { build, put, text } = await fixture(t);
  await put('content/share/C++.md', String(publicationSources['share/notes/no_cover.md']).replace('[随笔]', '["C++"]'));
  await put(article, original + [
    '', '[首页](/#main-content) [列表](/blog#main-content) [正文](#main-content)',
    '[标签](/tags/C++#main-content) [笔记](/share/C%2b%2b?q=a#main-content)',
  ].join('\n'));
  const { manifest } = await build();
  const html = JSON.parse(await text('build/content/bodies/' + manifest.bodies['blog/笔记/入门 一'] + '.json')).contentHtml;
  assert.ok(html.includes('/tags/C%2B%2B#main-content'));
  assert.ok(html.includes('/share/C%2B%2B?q=a#main-content'));
  for (const target of ['/#lost', '/share#lost', '/tags/C++#lost', '/blog%2Fother', '']) {
    await put(article, original + '\n\n[链接](' + target + ')');
    await assert.rejects(build(), /找不到锚点|编码不明确|链接为空/);
  }
});

test('跨页显式片段指向清洗后目标，目标恢复为普通标题时缓存同步更新', async t => {
  const { build, put, text } = await fixture(t);
  const second = 'share/notes/no_cover.md';
  await put(article, original + '\n\n[目标](/share/notes/no_cover.md?x=1&y=2#frag)\n\n`href="#frag"`');
  const currentHtml = async () => {
    const { manifest } = await build();
    const file = manifest.bodies['blog/笔记/入门 一'];
    return JSON.parse(await text('build/content/bodies/' + file + '.json')).contentHtml;
  };
  await put('content/' + second, publicationSources[second] + '\n<div id="frag">内容</div>');
  const first = await currentHtml();
  assert.match(first, /user-content-frag/);
  assert.ok(first.includes('<code>href="#frag"</code>'));
  await put('content/' + second, publicationSources[second] + '\n## Frag');
  assert.doesNotMatch(await currentHtml(), /user-content-frag/);
  await put(article, original + '\n\n[目标](/share/notes/no_cover.md#post-code-1)');
  const explicit = publicationSources[second] + '\n<div id="post-code-1">内容</div>\n';
  await put('content/' + second, explicit);
  assert.match(await currentHtml(), /#user-content-post-code-1/);
  await put('content/' + second, explicit + '\n~~~\nexample\n~~~');
  assert.match(await currentHtml(), /#user-content-post-code-1/);
});

test('整份缓存文件恢复到错误路径时，拒绝把已撤下的文章混入另一篇', async t => {
  const { build, put, text, list, at, getSearchRecords } = await fixture(t);
  const folder = 'build/content/cache/';
  await put(article, original.split('站内正文')[0] + 'FICTIONAL_REMOVED');
  await build();
  const names = await list(folder);
  assert.equal(names.length, 3);
  const matched = [];
  for (const name of names) {
    if ((await text(folder + name)).includes('FICTIONAL_REMOVED')) matched.push(name);
  }
  assert.equal(matched.length, 1);
  const a = matched[0];
  const b = names.find(name => name !== a)!;
  const wrong = await text(folder + a);
  await put(article, original.replace('published', 'draft'));
  await build();
  const previous = await text(defaultsFile);
  assert.doesNotMatch(previous + JSON.stringify(getSearchRecords()), /FICTIONAL_REMOVED/);
  await put(folder + b, wrong);
  await assert.rejects(build(), /正文缓存已损坏/);
  assert.equal(await text(defaultsFile), previous);
  await unlink(at(folder + b));
  assert.equal((await build()).compiled, 1);
  assert.equal(await text(defaultsFile), previous);
});

test('清理后的教学资料不能恢复旧路径或换名重用历史字节', async t => {
  assert.ok(retiredAssets.includes('scrapy-primary-information-crawling/image-14.webp'));
  assert.ok(retiredAssets.includes('docker-pyspider-web-crawlers/image-21.webp'));
  for (const path of retiredAssets) {
    assert.ok(retiredPath(path));
    assert.ok(retiredPath('blog/' + path.toUpperCase()));
    assert.ok(!retiredPath(path + '.new'));
  }
  const { put, build, approvals, approve, at } = await fixture(t);
  const previous = 'content/blog/scrapy-primary-information-crawling/IMAGE-14.WEBP';
  await put(previous, 'FICTIONAL_ONLY');
  await assert.rejects(build(), /已撤回/);
  await unlink(at(previous));
  approvals['blog/renamed.webp'] = { sha256: hashes.at(-1)!, uses: ['image'] };
  await approve();
  await assert.rejects(build(), /已撤回/);
});

test('拦截同源双斜杠路径并归一化外链、拒绝大小写冲突批准', async t => {
  const { build, put, text, approvals, approve } = await fixture(t);
  await put(article, original + '\n\n[归一化](https://@example.invalid/path)');
  const { manifest } = await build();
  const html = JSON.parse(await text('build/content/bodies/' + manifest.bodies['blog/笔记/入门 一'] + '.json')).contentHtml;
  assert.match(html, /href="https:\/\/example\.invalid\/path"/);
  assert.doesNotMatch(html, /https:\/\/@/);
  await put(article, original + '\n\n[双斜杠](https://www.marcusao.stream//evil.invalid/blog)');
  await assert.rejects(build(), /不允许的路径/);
  await put(article, original);
  const sharedRule = approvals['/pics/nighthawks.webp'];
  assert.ok(sharedRule);
  approvals['/PICS/nighthawks.webp'] = sharedRule;
  await approve();
  await assert.rejects(build(), /无效/);
});

test('已批准的 PDF 附件进入隔离下载目录并记录 application/pdf，未批准 PDF 被拒绝', async t => {
  const { build, put, text, list, approvals, approve } = await fixture(t);
  const { digest } = await import('@/lib/content/catalog');
  const pdfKey = 'blog/笔记/files/sample.pdf';
  const pdfBytes = Buffer.from('%PDF-1.4\n%test\n%%EOF\n', 'utf8');
  await put('content/' + pdfKey, pdfBytes);
  await put(article, original + '\n\n[下载 PDF](files/sample.pdf)');
  await assert.rejects(build(), /未经批准/);
  approvals[pdfKey] = { sha256: digest(pdfBytes), uses: ['download'] };
  await approve();
  const { manifest } = await build();
  const resources: Array<{ key: string; mime: string; uses: string[]; href: string }> =
    JSON.parse(await text('build/content/resources.json'));
  const pdfEntry = resources.find(item => item.key === pdfKey);
  assert.ok(pdfEntry);
  assert.equal(pdfEntry.mime, 'application/pdf');
  assert.deepEqual(pdfEntry.uses, ['download']);
  assert.ok(!(await list('public/content')).includes(pdfKey));
  assert.ok((await list('build/content/downloads')).includes(pdfKey));
  const html = JSON.parse(await text('build/content/bodies/' + manifest.bodies['blog/笔记/入门 一'] + '.json')).contentHtml;
  assert.ok(html.includes('href="' + pdfEntry.href + '"'));
});
