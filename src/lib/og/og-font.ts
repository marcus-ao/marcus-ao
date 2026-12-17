import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getPublicEnv } from '@/lib/config/env';
import { PROJECT_ROOT } from '@/lib/config/paths';

/**
 * 静态 NotoSerifSC-Regular.ttf 上传至 R2 后由 `pnpm fonts:split` 输出并锁定。
 * `pnpm test` 与 `pnpm content:check` 100% 离线；当冷构建环境（如 CI / Vercel）不存在本地
 * `fonts-src/` 与 `.next/cache/og-fonts/` 时，`pnpm build` 会向公开 R2 不可变 URL 拉取一次
 * 经此 SHA-256 强校验的 OG 静态源字体并落盘缓存（仅当 `sha256` 显式置空时回退本地 60 KB OFL 夹具）。
 */
export const OG_FONT_SHA256 = 'c358a69de3df5f423a8946a7b03e3126fb6ba116f1130a463455b4e39e1f0742';
export const OG_FONT_R2_PATH = '/fonts/og/NotoSerifSC-Regular.c358a69d.ttf';

/** 离线兜底与单测用 60 KB OFL 静态字体夹具摘要（tests/fixtures/tiny-og-font.woff）。 */
export const TINY_OG_FONT_SHA256 = 'cd04abf4ff314211cbcce808c108586fe9cecaca6afa43fa7dfc689f45dc3183';

/** 供 og-version.ts 零 I/O 计算版本号的确定性字体摘要常量。 */
export const OG_FONT_VERSION_HASH = OG_FONT_SHA256 || TINY_OG_FONT_SHA256;

const MAX_OG_FONT_BYTES = 64 * 1024 * 1024;
const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export type OgFontLoaderOptions = {
  sha256: string;
  r2Path: string;
  localSourcePath?: string;
  cacheDir?: string;
  assetCdnOrigin?: string;
  fetchFn?: typeof fetch;
  maxBytes?: number;
  fallbackFixturePath?: string;
  fallbackSha256?: string;
};

async function readVerifiedRegularFile(filePath: string, expectedSha256: string): Promise<Buffer | null> {
  let stat;
  try {
    stat = await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile()) return null;
  const bytes = await readFile(filePath);
  return sha256Hex(bytes) === expectedSha256 ? bytes : null;
}

/** 创建带进程内单例、三级查找与原子落盘校验的 OG 字体加载器（支持单测注入依赖）。 */
export function createOgFontLoader(options: OgFontLoaderOptions) {
  let fontPromise: Promise<Buffer> | undefined;

  async function load(): Promise<Buffer> {
    if (!options.sha256) {
      const fixturePath = options.fallbackFixturePath ?? path.join(PROJECT_ROOT, 'tests/fixtures/tiny-og-font.woff');
      const expected = options.fallbackSha256 ?? TINY_OG_FONT_SHA256;
      const bytes = await readVerifiedRegularFile(fixturePath, expected);
      if (!bytes) {
        throw new Error('OG 静态源字体尚未配置且离线兜底夹具缺失或摘要不符');
      }
      return bytes;
    }

    const expectedSha = options.sha256;
    const localSourcePath = options.localSourcePath ?? path.join(PROJECT_ROOT, 'fonts-src/NotoSerifSC-Regular.ttf');
    const localBytes = await readVerifiedRegularFile(localSourcePath, expectedSha);
    if (localBytes) return localBytes;

    const cacheDir = options.cacheDir ?? path.join(PROJECT_ROOT, '.next/cache/og-fonts');
    const cacheFile = path.join(cacheDir, `NotoSerifSC-Regular.${expectedSha.slice(0, 16)}.ttf`);
    try {
      const stat = await lstat(cacheFile);
      if (stat.isFile()) {
        const cached = await readFile(cacheFile);
        if (sha256Hex(cached) === expectedSha) return cached;
        await unlink(cacheFile).catch(() => {});
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    if (!options.r2Path) {
      throw new Error('已配置 OG_FONT_SHA256 但缺少 OG_FONT_R2_PATH');
    }
    if (!options.r2Path.startsWith('/') || options.r2Path.startsWith('//')) {
      throw new Error(`OG_FONT_R2_PATH 必须为以单斜杠开头的路径：${options.r2Path}`);
    }
    const origin = options.assetCdnOrigin ?? getPublicEnv().assetCdnOrigin;
    const baseOrigin = new URL(origin);
    const resolvedUrl = new URL(options.r2Path, baseOrigin);
    if (resolvedUrl.origin !== baseOrigin.origin) {
      throw new Error(`OG_FONT_R2_PATH 不得越权指向外部 Origin：${options.r2Path}`);
    }
    const url = resolvedUrl.href;
    const fetchImpl = options.fetchFn ?? fetch;
    const maxBytes = options.maxBytes ?? MAX_OG_FONT_BYTES;
    const response = await fetchImpl(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`拉取 OG 静态源字体失败：HTTP ${response.status} (${options.r2Path})`);
    }
    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
      const declaredBytes = Number(contentLengthHeader.trim());
      if (declaredBytes > maxBytes) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`拉取的 OG 静态源字体超出体积上限（${declaredBytes} > ${maxBytes} 字节），拒绝落盘 (${options.r2Path})`);
      }
    }
    let downloaded: Buffer;
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(`拉取的 OG 静态源字体超出体积上限（>${maxBytes} 字节），拒绝落盘 (${options.r2Path})`);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      downloaded = Buffer.concat(chunks, total);
    } else {
      downloaded = Buffer.from(await response.arrayBuffer());
      if (downloaded.length > maxBytes) {
        throw new Error(`拉取的 OG 静态源字体超出体积上限（${downloaded.length} > ${maxBytes} 字节），拒绝落盘 (${options.r2Path})`);
      }
    }
    if (sha256Hex(downloaded) !== expectedSha) {
      throw new Error(`拉取的 OG 静态源字体 SHA-256 校验不符，拒绝落盘 (${options.r2Path})`);
    }

    await mkdir(cacheDir, { recursive: true });
    const tempFile = path.join(cacheDir, `.tmp-${process.pid}-${randomUUID()}`);
    try {
      await writeFile(tempFile, downloaded, { flag: 'wx' });
      await rename(tempFile, cacheFile);
    } catch (error) {
      await unlink(tempFile).catch(() => {});
      throw error;
    }
    return downloaded;
  }

  return function getFont(): Promise<Buffer> {
    if (!fontPromise) {
      fontPromise = load().catch(error => {
        fontPromise = undefined;
        throw error;
      });
    }
    return fontPromise;
  };
}

const defaultLoader = createOgFontLoader({
  sha256: OG_FONT_SHA256,
  r2Path: OG_FONT_R2_PATH,
});

/** 进程内单例读取 OG 分享图静态字体，异常后自动释放单例允许重试。 */
export function getOgFont(): Promise<Buffer> {
  return defaultLoader();
}
