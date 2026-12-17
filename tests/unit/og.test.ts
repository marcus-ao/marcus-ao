import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ImageResponse } from 'next/og';
import { createElement } from 'react';
import sharp from 'sharp';
import { cardColors, cardStyle, cardText } from '@/lib/og/og-card';
import { imageVersioner, cardVersion, siteImagePath } from '@/lib/og/og-version';
import { themeColors } from '@/lib/config/theme';

test('全站分享图使用独立版本，默认配色与网页深色品牌一致', async () => {
  const path = await siteImagePath();
  assert.match(path, /^\/opengraph-image\?v=[a-f0-9]{16}$/);
  assert.equal(await siteImagePath(), path);
  assert.equal(cardColors.background, themeColors.dark);
  const css = (await readFile('src/styles/globals.css', 'utf8')).split("[data-theme='dark'] {")[1]?.split('}')[0] ?? '';
  assert.ok(css.includes('--foreground: ' + cardColors.text));
  assert.ok(css.includes('--primary: ' + cardColors.accent));
});

test('分享图的版本跟随标题、日期、标签、语言、字体和模板变化', async () => {
  const card = { section: 'blog' as const, title: '文章一', date: '2024-12-01', tags: ['学习'], locale: 'zh-CN' as const };
  const fontSha = 'a'.repeat(64);
  const version = cardVersion(card, 'a', fontSha);
  assert.equal(cardVersion({ ...card }, 'a', fontSha), version);
  for (const patch of [{ title: '文章二' }, { date: '2024-12-02' }, { tags: ['书'] }, { locale: 'en-US' as const }]) {
    assert.notEqual(cardVersion({ ...card, ...patch }, 'a', fontSha), version);
  }
  assert.notEqual(cardVersion(card, 'b', fontSha), version);
  assert.notEqual(cardVersion(card, 'a', 'b'.repeat(64)), version);
  const articleImage = await imageVersioner();
  assert.match(articleImage({ ...card, slug: 'a/b 1' }), /^\/og\/blog\/a\/b%201\?v=[a-f0-9]{16}$/);
});

test('分享图按语言生成日期和栏目，无标签时不保留分隔符', () => {
  const base = { title: 'Article', date: '2024-12-01', tags: [] };
  const blog = cardText({ ...base, section: 'blog', locale: 'zh-CN' });
  assert.match(blog.label, /博客$/);
  assert.equal(blog.subtitle, '2024年12月1日');
  const share = cardText({ ...base, section: 'share', locale: 'en-US', tags: ['Review'] });
  assert.match(share.label, /Share$/);
  assert.equal(share.subtitle, 'December 1, 2024  |  #Review');
});

test('真实渲染器在超长无空格文本上限制标题为四行，说明为两行', async () => {
  const data = await readFile('tests/fixtures/tiny-og-font.woff');
  const value = 'W'.repeat(160);
  for (const subtitle of [false, true]) {
    const text = createElement('div', { style: cardStyle(value, 1056, subtitle) }, value);
    const style = { display: 'flex', flexDirection: 'column', padding: 72, width: '100%', height: '100%',
      color: 'white', background: 'black', fontFamily: 'Noto Serif SC OG' };
    const response = new ImageResponse(createElement('div', { style }, text), {
      width: 1200, height: 630, fonts: [{ name: style.fontFamily, data, weight: 400, style: 'normal' }],
    });
    const pixels = await sharp(Buffer.from(await response.arrayBuffer())).greyscale().raw().toBuffer();
    let lines = 0;
    let last = false;
    for (let y = 0; y < 630; y++) {
      const row = pixels.subarray(y * 1200, (y + 1) * 1200);
      const ink = row.some(v => v > 60);
      if (ink && !last) lines++;
      last = ink;
    }
    assert.equal(lines, subtitle ? 2 : 4);
  }
});

test('站点图和特殊空白的文章图离线渲染，不向外部字体服务补字', async t => {
  const original = globalThis.fetch;
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('data:')) return original(input, init);
    requests++;
    throw new Error('测试禁止外部取字');
  });
  const data = await readFile('tests/fixtures/tiny-og-font.woff');
  const post = { section: 'blog', title: 'Hello\u3000World', date: '2024-12-01',
    locale: 'en-US', tags: ['Tag\u00a0One'] } as const;
  const card = cardText({ ...post, tags: [...post.tags] });
  const text = createElement('div', { style: { fontFamily: 'Noto Serif SC OG' } }, Object.values(card).join(' '));
  const response = new ImageResponse(text, {
    width: 1200, height: 630, fonts: [{ name: 'Noto Serif SC OG', data, weight: 400, style: 'normal' }],
  });
  const { default: siteImage } = await import('@/app/opengraph-image');
  for (const image of [response, siteImage()]) {
    const meta = await sharp(Buffer.from(await image.arrayBuffer())).metadata();
    assert.deepEqual([meta.width, meta.height], [1200, 630]);
  }
  assert.equal(requests, 0);
  assert.equal(card.title, 'Hello World');
  assert.match(card.subtitle, /#Tag One$/);
  assert.equal(post.title, 'Hello\u3000World');
});
