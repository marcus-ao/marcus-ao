import assert from 'node:assert/strict';
import fs, { readFile, unlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import test, { type TestContext } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { digest } from '@/lib/content/catalog';
import retired from '@manifests/retired-hashes.json';
import { publicationSources } from '../fixtures/publication';
import { fixture } from '../fixtures/site';

const file = 'blog/笔记/入门 一.md' as const;
const base = 'blog/shared/demo';
const names = [base + '.png', base + '.jpg'] as const;

async function create(t: TestContext) {
  const site = await fixture(t);
  const body = String(publicationSources[file]).replace('shared/cover.webp', 'shared/demo.png')
    + '\n\n![截图](../shared/demo.png?rev=1#part)\n\n![照片](../shared/demo.jpg)\n';
  await site.put('content/' + file, body);
  const image = sharp({ create: { width: 960, height: 360, channels: 3, background: '#67b1ae' } });
  const samples: readonly [Buffer, Buffer] = [await image.png().toBuffer(), await image.jpeg().toBuffer()];
  for (let i = 0; i < names.length; i++) {
    const name = names[i]!;
    const sample = samples[i]!;
    await site.put('content/' + name, sample);
    site.approvals[name] = { sha256: digest(sample), uses: ['image', 'cover'] };
  }
  await site.approve();
  const enable = async (webp: boolean) => {
    for (const name of names) {
      const rule = site.approvals[name];
      if (rule) rule.webp = webp;
    }
    await site.approve();
  };
  return { ...site, samples, enable, body };
}

test('同名 PNG 与 JPEG 可预览、独立启用、复用结果和撤回，原文与原图不变', async t => {
  const { build, at, list, samples, text, enable, body } = await create(t);
  const before = await list('public');
  const preview = await build(false, true);
  assert.deepEqual(await list('public'), before);
  assert.deepEqual(preview.previews.map(item => item.candidate), names.map(name => name + '.webp'));
  assert.ok(preview.previews.every(item => !item.enabled && item.webpBytes < item.originalBytes));
  const plain = await build();
  assert.equal(plain.manifest.posts[0]?.image, '/content/' + names[0]);
  await enable(true);
  const first = await build();
  assert.equal(first.manifest.posts[0]?.image, '/content/' + names[0] + '.webp');
  assert.equal(first.compiled, 1);
  const html = JSON.parse(await text('build/content/bodies/' + first.manifest.bodies[file.slice(0, -3)] + '.json')).contentHtml;
  assert.ok(html.includes('/content/' + names[0] + '.webp?rev=1#part'));
  assert.ok(html.includes('/content/' + names[1] + '.webp'));
  for (const [i, name] of names.entries()) {
    const output = await readFile(at('public/content/' + name + '.webp'));
    const original = await readFile(at('content/' + name));
    assert.deepEqual(samples[i], original);
    assert.deepEqual(await sharp(output).raw().toBuffer(), await sharp(original).raw().toBuffer());
    await assert.rejects(readFile(at('public/content/' + name)), { code: 'ENOENT' });
  }
  assert.equal(await text('content/' + file), body);
  const next = await build();
  assert.deepEqual(first.manifest, next.manifest);
  assert.equal(next.compiled, 0);
  assert.ok(next.previews.length === 2 && next.previews.every(item => item.reused));
  await enable(false);
  assert.deepEqual((await build()).manifest, plain.manifest);
  assert.ok(!(await list('public/content')).some(name => name.endsWith('.png.webp')));
});

test('转换之前拒绝冲突、重复压缩和损坏图片，保留上一批结果', async t => {
  const { build, put, text, enable, at, approvals, approve } = await create(t);
  await build();
  const previous = await text('build/content/manifest.json');
  await enable(true);
  for (const suffix of ['.webp', '.WEBP']) {
    await put('content/' + names[0] + suffix, '已有文件');
    await assert.rejects(build(), /同名/);
    await unlink(at('content/' + names[0] + suffix));
  }
  const coverRule = approvals['blog/shared/cover.webp'];
  assert.ok(coverRule);
  coverRule.webp = true;
  await approve();
  await assert.rejects(build(), /无效/);
  delete coverRule.webp;
  await put('content/' + names[1], 'bad image');
  const jpgRule = approvals[names[1]];
  assert.ok(jpgRule);
  jpgRule.sha256 = digest('bad image');
  await approve();
  await assert.rejects(build(), /无法读取|图片/);
  assert.equal(await text('build/content/manifest.json'), previous);
});

test('派生图无法写入时不改原图、原文或公开结果，撤销故障后可重试', async t => {
  const { build, text, at, samples, body, enable } = await create(t);
  await build();
  await enable(true);
  const previous = await text('build/content/manifest.json');
  const originalWrite = fs.writeFile;
  const mock = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof originalWrite>) => {
    if (String(args[0]).endsWith('demo.jpg.webp')) throw Object.assign(new Error('模拟权限拒绝'), { code: 'EACCES' });
    return originalWrite(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(build(), /EACCES/);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await text('build/content/manifest.json'), previous);
  assert.equal(await text('content/' + file), body);
  for (const [i, name] of names.entries()) {
    assert.deepEqual(await readFile(at('content/' + name)), samples[i]);
    assert.deepEqual(await readFile(at('public/content/' + name)), samples[i]);
  }
  assert.equal((await build()).previews.length, 2);
});

test('只在公开图集变化时更新优化地址，换图、撤下和恢复都能使旧地址失效', async t => {
  const { build, put, text, enable, body, approvals, approve } = await create(t);
  async function refresh() {
    await build();
    const query = JSON.parse(await text('build/content/version.json')).imageQuery;
    assert.match(query, /^\?v=[a-f0-9]{16}$/);
    return query;
  }
  const initial = await refresh();
  await put('content/' + file, body + '\n\nText only');
  assert.equal(await refresh(), initial);
  await enable(true);
  assert.notEqual(await refresh(), initial);
  await enable(false);
  assert.equal(await refresh(), initial);
  const image = await sharp({ create: { width: 960, height: 360, channels: 3, background: '#116732' } }).png().toBuffer();
  await put('content/' + names[0], image);
  const pngRule = approvals[names[0]];
  assert.ok(pngRule);
  pngRule.sha256 = digest(image);
  await approve();
  const changed = await refresh();
  assert.notEqual(changed, initial);
  await put('content/' + file, publicationSources[file]);
  const withdrawn = await refresh();
  assert.notEqual(withdrawn, changed);
  assert.notEqual(withdrawn, initial);
  await put('content/' + file, body);
  assert.equal(await refresh(), changed);
});

test('同名同尺寸换图后，上一版派生缓存错位不能覆盖当前公开图', async t => {
  const { build, put, list, approvals, approve, at } = await create(t);
  const dir = 'build/content/cache/';
  const key = names[0];
  const rule = approvals[key];
  assert.ok(rule);
  rule.webp = true;
  await approve();
  await build();
  const cached = async () => dir + (await list(dir)).find(name => name.endsWith('.webp.cache'));
  const before = await cached();
  const oldBytes = await readFile(at(before));
  const updated = await sharp({ create: { width: 960, height: 360, channels: 3, background: '#233040' } }).png().toBuffer();
  await put('content/' + key, updated);
  rule.sha256 = digest(updated);
  await approve();
  await build();
  const after = await cached();
  assert.notEqual(before, after);
  const live = at('public/content/' + key + '.webp');
  const expected = await readFile(live);
  await put(after, oldBytes);
  await assert.rejects(build(), /缓存损坏/);
  assert.deepEqual(await readFile(live), expected);
  await unlink(at(after));
  assert.equal((await build()).previews[0]?.reused, false);
  assert.deepEqual(await readFile(live), expected);
});

test('撤回摘要也覆盖转换后的实际字节，包括缓存复用', async t => {
  const { build, at, list, enable, text } = await create(t);
  await enable(true);
  await build();
  const hash = digest(await readFile(at('public/content/' + names[0] + '.webp')));
  const before = await text('build/content/manifest.json');
  // 只在隔离测试进程中模拟撤回纯色样例，不改磁盘上的清单。
  retired.push(hash);
  t.after(() => { retired.pop(); });
  await assert.rejects(build(), /已撤回/);
  for (const name of await list('build/content/cache')) {
    if (name.endsWith('.webp.cache')) await unlink(at('build/content/cache/' + name));
  }
  await assert.rejects(build(), /已撤回/);
  assert.equal(await text('build/content/manifest.json'), before);
});

function twoFramePng() {
  function int(n: number) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  }
  function chunk(type: string, ...data: Buffer[]) {
    const body = Buffer.concat([Buffer.from(type), ...data]);
    return Buffer.concat([int(body.length - 4), body, int(crc32(body))]);
  }
  const size = Buffer.concat([int(256), int(128)]);
  const frame = (i: number) => chunk('fcTL', int(i), size, int(0), int(0), Buffer.from([0, 1, 0, 2, 0, 0]));
  const pixels = (value: number) => {
    const row = Buffer.concat([Buffer.of(0), Buffer.alloc(256 * 3, value)]);
    return deflateSync(Buffer.concat(Array(128).fill(row)));
  };
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', size, Buffer.from([8, 2, 0, 0, 0])),
    chunk('acTL', int(2), int(0)), frame(0), chunk('IDAT', pixels(255)),
    frame(1), chunk('fdAT', int(2), pixels(0)), chunk('IEND'),
  ]);
}

test('APNG 保留原始两帧，不得在预览或应用转换时静默丢帧', async t => {
  const { put, build, approvals, approve, at } = await create(t);
  const data = twoFramePng();
  const key = names[0];
  const rule = approvals[key];
  assert.ok(rule);
  await put('content/' + key, data);
  rule.sha256 = digest(data);
  await approve();
  await build();
  await assert.rejects(build(false, true), /多帧图片/);
  rule.webp = true;
  await approve();
  await assert.rejects(build(), /多帧图片/);
  assert.deepEqual(await readFile(at('public/content/' + key)), data);
});

test('16 位 PNG 可原样发布，预览和启用 WebP 均拒绝降位深', async t => {
  const { put, build, approvals, approve, at, text } = await create(t);
  const raw = { width: 256, height: 128, channels: 3 } as const;
  // 低 8 位含有效数据，降成 8 位通道无法还原。
  const pixels = new Uint16Array(raw.width * raw.height * raw.channels).fill(0x1234);
  const png = await sharp(pixels, { raw }).toColourspace('rgb16').png().toBuffer();
  assert.equal((await sharp(png).metadata()).bitsPerSample, 16);
  const key = names[0];
  const rule = approvals[key];
  assert.ok(rule);
  await put('content/' + key, png);
  rule.sha256 = digest(png);
  await approve();
  await build();
  const before = await text('build/content/manifest.json');
  await assert.rejects(build(false, true), /16 位 PNG/);
  rule.webp = true;
  await approve();
  await assert.rejects(build(), /16 位 PNG/);
  assert.equal(await text('build/content/manifest.json'), before);
  assert.deepEqual(await readFile(at('content/' + key)), png);
  assert.deepEqual(await readFile(at('public/content/' + key)), png);
  await assert.rejects(readFile(at('public/content/' + key + '.webp')), { code: 'ENOENT' });
});
