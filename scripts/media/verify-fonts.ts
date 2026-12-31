import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { create } from 'fontkit';
import { PROJECT_ROOT } from '@/lib/config/paths';

export const LATIN_ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(i + 32)).join('');

type FontSourcesManifest = {
  latin: Record<string, { sha256: string; license: string }>;
  licenses: Record<string, { sha256: string }>;
};

export function verifyFont(
  name: string,
  bytes: Buffer,
  required: string,
  variable: boolean | { min: number; max: number } = false,
) {
  const missing: string[] = [];
  try {
    const font = create(bytes);
    const expected = name.endsWith('.woff2') ? 'WOFF2' : 'WOFF';
    if (font.type !== expected) throw new Error('字体格式不符');
    const weight = font.variationAxes.wght;
    const range = variable === true ? { min: 100, max: 900 } : variable;
    if (range ? weight?.min !== range.min || weight.max !== range.max : weight || font['OS/2'].usWeightClass !== 400) {
      throw new Error('字重不符');
    }
    for (const char of required) {
      const code = char.codePointAt(0)!;
      if (!font.hasGlyphForCodePoint(code)) missing.push('U+' + code.toString(16).toUpperCase().padStart(4, '0'));
    }
  } catch (error) {
    const reason = error instanceof Error && ['字体格式不符', '字重不符'].includes(error.message) ? error.message : '无法解码';
    throw new Error('fonts/' + name + ' ' + reason);
  }
  if (missing.length) throw new Error('fonts/' + name + ' 缺少 ' + missing.length + ' 个码点 ' + missing.slice(0, 20).join(' '));
}

/** 校验自托管拉丁可变字体（8 份 WOFF2）与 5 份 OFL 许可文件；中文全量分片由 R2 提供，不再阻断生僻汉字。 */
export async function verifyFonts() {
  const fontsDir = path.join(PROJECT_ROOT, 'public/fonts');
  const sourcesPath = path.join(PROJECT_ROOT, 'manifests/font-sources.json');
  const sources = JSON.parse(await readFile(sourcesPath, 'utf8')) as FontSourcesManifest;

  async function readRegular(name: string) {
    const file = path.join(fontsDir, name);
    if (!(await lstat(file)).isFile()) throw new Error('fonts/' + name + ' 不是普通文件');
    return readFile(file);
  }

  for (const [file, entry] of Object.entries({ ...sources.licenses, ...sources.latin })) {
    const bytes = await readRegular(file);
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== entry.sha256) {
      throw new Error('fonts/' + file + ' 与 manifests/font-sources.json 摘要不符');
    }
  }

  for (const name of ['fraunces', 'public-sans']) {
    verifyFont(name + '-latin.woff2', await readRegular(name + '-latin.woff2'), LATIN_ASCII, true);
    for (const subset of ['latin-ext', 'vietnamese']) {
      verifyFont(name + '-' + subset + '.woff2', await readRegular(name + '-' + subset + '.woff2'), '', true);
    }
  }
  for (const file of ['jetbrains-mono-latin.woff2', 'jetbrains-mono-italic-latin.woff2']) {
    verifyFont(file, await readRegular(file), LATIN_ASCII, { min: 100, max: 800 });
  }

  console.log('拉丁字体与许可校验通过（8 份 WOFF2、5 份 OFL 许可，中文字体由 R2 分片提供）');
}
