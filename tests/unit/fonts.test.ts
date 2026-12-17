import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildFontSplitArgs, CN_FONT_SPLIT_VERSION, postProcessFontSplitCss } from '../../scripts/media/split-fonts';
import { LATIN_ASCII, verifyFont, verifyFonts } from '../../scripts/media/verify-fonts';

test('manifests/font-sources.json 登记的拉丁字体与四份 OFL 许可与 public/fonts 字节逐一匹配', async () => {
  const sources = JSON.parse(await readFile('manifests/font-sources.json', 'utf8')) as {
    latin: Record<string, { sha256: string }>;
    licenses: Record<string, { sha256: string }>;
  };
  assert.equal(Object.keys(sources.latin).length, 6);
  assert.equal(Object.keys(sources.licenses).length, 4);
  for (const [file, entry] of Object.entries({ ...sources.licenses, ...sources.latin })) {
    const actual = createHash('sha256').update(await readFile('public/fonts/' + file)).digest('hex');
    assert.equal(actual, entry.sha256, file);
  }
  await verifyFonts();
});

test('拉丁可变字体校验对损坏字节、错误格式、非可变字重及缺字均中止', async () => {
  const name = 'public-sans-latin.woff2';
  const font = await readFile('public/fonts/' + name);
  verifyFont(name, font, LATIN_ASCII, true);
  assert.throws(() => verifyFont(name, font.subarray(0, 11), 'abc', true), /无法解码/);
  assert.throws(() => verifyFont('public-sans-latin.woff', font, 'abc', true), /格式/);
  assert.throws(() => verifyFont(name, font, 'abc', false), /字重/);
  assert.throws(() => verifyFont(name, font, '\u{10fffe}\u{10ffff}', true), /U\+10FFFE U\+10FFFF/);
});

test('cn-font-split CSS 后处理统一字体族、重写 R2 绝对路径，并仅为 Noto Sans SC 注入行高度量', () => {
  const rawCss = `
@font-face {
  font-family: "NotoSansSC-Regular";
  src: url("./chunk-01.woff2") format("woff2");
  font-style: normal;
  font-weight: 400;
  unicode-range: U+4E00-4E50;
}
`;
  const sansCss = postProcessFontSplitCss(rawCss, {
    assetCdnOrigin: 'https://assets.marcusao.stream',
    family: 'Noto Sans SC',
    slug: 'noto-sans-sc',
    weight: 400,
  });
  assert.ok(sansCss.includes('font-family: "Noto Sans SC";'));
  assert.ok(sansCss.includes('font-weight: 400;'));
  assert.ok(sansCss.includes('font-display: swap;'));
  assert.ok(sansCss.includes('ascent-override: 100%;'));
  assert.ok(sansCss.includes('descent-override: 20%;'));
  assert.ok(sansCss.includes('line-gap-override: 0%;'));
  assert.ok(sansCss.includes('url("https://assets.marcusao.stream/fonts/noto-sans-sc/400/chunk-01.woff2") format("woff2")'));
  assert.ok(sansCss.includes('unicode-range: U+4E00-4E50;'));

  const serifCss = postProcessFontSplitCss(rawCss, {
    assetCdnOrigin: 'https://assets.marcusao.stream',
    family: 'Noto Serif SC',
    slug: 'noto-serif-sc',
    weight: 700,
  });
  assert.ok(serifCss.includes('font-family: "Noto Serif SC";'));
  assert.ok(serifCss.includes('font-weight: 700;'));
  assert.ok(serifCss.includes('url("https://assets.marcusao.stream/fonts/noto-serif-sc/700/chunk-01.woff2") format("woff2")'));
  assert.doesNotMatch(serifCss, /ascent-override/);

  // 兼容省略末尾分号的 unicode-range 声明（部分工具生成的最后一个声明不带分号）。
  const noSemicolonCss = `@font-face { font-family: "NotoSansSC"; src: url("./chunk-02.woff2") format("woff2"); unicode-range: U+4E51-4EFF }`;
  const processedNoSemi = postProcessFontSplitCss(noSemicolonCss, {
    assetCdnOrigin: 'https://assets.marcusao.stream',
    family: 'Noto Sans SC',
    slug: 'noto-sans-sc',
    weight: 400,
  });
  assert.ok(processedNoSemi.includes('unicode-range: U+4E51-4EFF;'));

  // 验证 pnpm dlx + cn-font-split@8.0.0 CLI 参数顺序与标志。
  const args = buildFontSplitArgs('/tmp/in.ttf', '/tmp/out');
  assert.deepEqual(args, [
    'dlx',
    '--allow-build=!koffi',
    `--package=cn-font-split@${CN_FONT_SPLIT_VERSION}`,
    'cn-font-split',
    'run',
    '-i',
    '/tmp/in.ttf',
    '-o',
    '/tmp/out',
    '--chunkSize',
    '71680',
    '--testHtml',
    'false',
    '--reporter',
    'false',
  ]);
  assert.equal(args.includes('--silent'), false);
});
