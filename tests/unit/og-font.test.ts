import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createOgFontLoader, OG_FONT_VERSION_HASH, TINY_OG_FONT_SHA256 } from '@/lib/og/og-font';
import { cardVersion, imageVersioner } from '@/lib/og/og-version';

test('cardVersion 与 imageVersioner 零字体二进制读取、零外部网络请求', async t => {
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls++;
    throw new Error('不应触发 fetch');
  });
  const card = { section: 'blog' as const, title: '离线版本', date: '2025-01-01', tags: ['测试'], locale: 'zh-CN' as const };
  const v1 = cardVersion(card, 'tpl');
  const v2 = cardVersion(card, 'tpl', OG_FONT_VERSION_HASH);
  assert.match(v1, /^[a-f0-9]{16}$/);
  assert.equal(v1, v2);
  const versioner = await imageVersioner();
  assert.match(versioner({ ...card, slug: 'offline' }), /^\/og\/blog\/offline\?v=[a-f0-9]{16}$/);
  assert.equal(fetchCalls, 0);
});

test('getOgFont 并发调用 10 次仅发起 1 次拉取，并原子落盘复用磁盘缓存', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'og-font-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixtureBytes = await readFile('tests/fixtures/tiny-og-font.woff');
  const sha = createHash('sha256').update(fixtureBytes).digest('hex');
  assert.equal(sha, TINY_OG_FONT_SHA256);

  let fetches = 0;
  const cacheDir = join(dir, 'cache');
  const fetchMock: typeof fetch = async (url, init) => {
    fetches++;
    assert.equal(String(url), `https://assets.marcusao.stream/fonts/og/NotoSerifSC-Regular.${sha.slice(0, 8)}.ttf`);
    assert.equal(init?.redirect, 'error');
    await new Promise(resolve => setTimeout(resolve, 15));
    return new Response(new Uint8Array(fixtureBytes), { status: 200 });
  };

  const loader = createOgFontLoader({
    sha256: sha,
    r2Path: `/fonts/og/NotoSerifSC-Regular.${sha.slice(0, 8)}.ttf`,
    localSourcePath: join(dir, 'missing-local.ttf'),
    cacheDir,
    assetCdnOrigin: 'https://assets.marcusao.stream',
    fetchFn: fetchMock,
  });

  const results = await Promise.all(Array.from({ length: 10 }, () => loader()));
  assert.equal(fetches, 1);
  for (const buf of results) assert.ok(buf.equals(fixtureBytes));

  // 确认仅存在正式缓存文件，无残留 .tmp-* 临时文件。
  const files = await readdir(cacheDir);
  assert.deepEqual(files, [`NotoSerifSC-Regular.${sha.slice(0, 16)}.ttf`]);

  // 全新加载器命中磁盘缓存时不再发网络请求。
  const secondLoader = createOgFontLoader({
    sha256: sha,
    r2Path: `/fonts/og/NotoSerifSC-Regular.${sha.slice(0, 8)}.ttf`,
    localSourcePath: join(dir, 'missing-local.ttf'),
    cacheDir,
    assetCdnOrigin: 'https://assets.marcusao.stream',
    fetchFn: fetchMock,
  });
  const fromCache = await secondLoader();
  assert.ok(fromCache.equals(fixtureBytes));
  assert.equal(fetches, 1);
});

test('损坏的磁盘缓存会被自动清除并重拉，摘要不匹配时拒绝落盘且允许后续重试', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'og-font-corrupt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixtureBytes = await readFile('tests/fixtures/tiny-og-font.woff');
  const sha = TINY_OG_FONT_SHA256;
  const cacheDir = join(dir, 'cache');
  const cacheFile = join(cacheDir, `NotoSerifSC-Regular.${sha.slice(0, 16)}.ttf`);
  await mkdir(cacheDir, { recursive: true });
  await writeFile(cacheFile, Buffer.from('corrupted-cache-bytes'));

  let attempt = 0;
  const loader = createOgFontLoader({
    sha256: sha,
    r2Path: `/fonts/og/NotoSerifSC-Regular.${sha.slice(0, 8)}.ttf`,
    localSourcePath: join(dir, 'missing-local.ttf'),
    cacheDir,
    assetCdnOrigin: 'https://assets.marcusao.stream',
    fetchFn: async () => {
      attempt++;
      if (attempt === 1) {
        return new Response(new Uint8Array(Buffer.from('wrong-remote-payload')), { status: 200 });
      }
      return new Response(new Uint8Array(fixtureBytes), { status: 200 });
    },
  });

  // 第一次拉取返回篡改内容：拒绝落盘，旧损坏缓存已清除，且单例自动重置。
  await assert.rejects(() => loader(), /SHA-256 校验不符/);
  assert.deepEqual(await readdir(cacheDir), []);

  // 第二次调用正常重试并原子落盘。
  const recovered = await loader();
  assert.ok(recovered.equals(fixtureBytes));
  assert.equal(attempt, 2);
  assert.deepEqual(await readdir(cacheDir), [`NotoSerifSC-Regular.${sha.slice(0, 16)}.ttf`]);
});

test('本地 fonts-src 存在匹配 SHA-256 的源字体时直接命中，零网络请求', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'og-font-local-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixtureBytes = await readFile('tests/fixtures/tiny-og-font.woff');
  const localSourcePath = join(dir, 'NotoSerifSC-Regular.ttf');
  await writeFile(localSourcePath, fixtureBytes);

  let fetches = 0;
  const loader = createOgFontLoader({
    sha256: TINY_OG_FONT_SHA256,
    r2Path: `/fonts/og/NotoSerifSC-Regular.${TINY_OG_FONT_SHA256.slice(0, 8)}.ttf`,
    localSourcePath,
    cacheDir: join(dir, 'cache'),
    fetchFn: async () => {
      fetches++;
      throw new Error('不应触发网络请求');
    },
  });

  const buf = await loader();
  assert.ok(buf.equals(fixtureBytes));
  assert.equal(fetches, 0);
});

test('getOgFont 拒绝指向第三方或协议相对路径的 r2Path，绝不发起外部 fetch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'og-font-ssrf-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let fetches = 0;
  for (const badPath of ['//evil.invalid/font.ttf', 'https://evil.invalid/font.ttf', 'relative/font.ttf']) {
    const loader = createOgFontLoader({
      sha256: TINY_OG_FONT_SHA256,
      r2Path: badPath,
      localSourcePath: join(dir, 'missing.ttf'),
      cacheDir: join(dir, 'cache'),
      assetCdnOrigin: 'https://assets.marcusao.stream',
      fetchFn: async () => {
        fetches++;
        throw new Error('不应触发网络请求');
      },
    });
    await assert.rejects(() => loader(), /OG_FONT_R2_PATH/);
  }
  assert.equal(fetches, 0);
});

test('getOgFont 拒绝超体积上限的远程响应（Content-Length 与流式载荷双校验）且零落盘', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'og-font-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cacheDir = join(dir, 'cache');

  // 1. 声明的 Content-Length 超限直接拦截
  const headerLoader = createOgFontLoader({
    sha256: TINY_OG_FONT_SHA256,
    r2Path: '/fonts/og/huge.ttf',
    localSourcePath: join(dir, 'missing.ttf'),
    cacheDir,
    assetCdnOrigin: 'https://assets.marcusao.stream',
    maxBytes: 1024,
    fetchFn: async (_url, init) => {
      assert.equal(init?.redirect, 'error');
      return new Response(new Uint8Array(16), {
        status: 200,
        headers: { 'content-length': '2048' },
      });
    },
  });
  await assert.rejects(() => headerLoader(), /超出体积上限/);

  // 2. 无 Content-Length 的流式响应体超限立即中止且不落盘
  const streamLoader = createOgFontLoader({
    sha256: TINY_OG_FONT_SHA256,
    r2Path: '/fonts/og/stream-huge.ttf',
    localSourcePath: join(dir, 'missing.ttf'),
    cacheDir,
    assetCdnOrigin: 'https://assets.marcusao.stream',
    maxBytes: 1024,
    fetchFn: async (_url, init) => {
      assert.equal(init?.redirect, 'error');
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(600));
          controller.enqueue(new Uint8Array(600));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    },
  });
  await assert.rejects(() => streamLoader(), /超出体积上限/);
  await assert.rejects(() => readdir(cacheDir), { code: 'ENOENT' });
});
