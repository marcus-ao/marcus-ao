import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { getPublicEnv } from '@/lib/config/env';
import { PROJECT_ROOT } from '@/lib/config/paths';
import { createR2Client } from '@/lib/media/r2-client';
import { normalizeCliArgs } from '../publish/shared';

export const CN_FONT_SPLIT_VERSION = '8.0.0';
const CHUNK_SIZE_BYTES = '71680';

type CjkSourceSpec = {
  family: string;
  slug: string;
  weight: number;
  format: 'ttf';
  ogSource?: boolean;
  url: string;
  sha256: string;
  license: string;
};

type FontSourcesManifest = {
  cjkStatic: Record<string, CjkSourceSpec>;
  licenses: Record<string, { sha256: string }>;
};

const sha256Hex = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

const R2_CORS_GUIDE = JSON.stringify(
  [
    {
      AllowedOrigins: ['*'],
      AllowedMethods: ['GET', 'HEAD'],
      AllowedHeaders: ['*'],
      ExposeHeaders: ['ETag', 'Content-Length', 'Content-Type'],
      MaxAgeSeconds: 86400,
    },
  ],
  null,
  2,
);

/** 构造经实测校验的 pnpm dlx + cn-font-split@8.0.0 CLI 参数（显式禁用 koffi 构建审批与多余产物）。 */
export function buildFontSplitArgs(inputPath: string, outDir: string): string[] {
  return [
    'dlx',
    '--allow-build=!koffi',
    `--package=cn-font-split@${CN_FONT_SPLIT_VERSION}`,
    'cn-font-split',
    'run',
    '-i',
    inputPath,
    '-o',
    outDir,
    '--chunkSize',
    CHUNK_SIZE_BYTES,
    '--testHtml',
    'false',
    '--reporter',
    'false',
  ];
}

/**
 * 后处理 cn-font-split 生成的 result.css：
 * - 重写分片路径为 R2 公开 CDN 绝对路径；
 * - 统一 font-family、font-weight、font-display: swap；
 * - 兼容省略末尾分号的 unicode-range 声明；
 * - 为 Noto Sans SC 注入原有行高度量，防止正文中文基线下移。
 */
export function postProcessFontSplitCss(
  rawCss: string,
  options: {
    assetCdnOrigin: string;
    family: string;
    slug: string;
    weight: number;
  },
): string {
  const { assetCdnOrigin, family, slug, weight } = options;
  const basePrefix = `${assetCdnOrigin}/fonts/${slug}/${weight}/`;
  const blocks = rawCss.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  const injectMetrics = family === 'Noto Sans SC';

  return blocks
    .map(block => {
      const inner = block.replace(/^@font-face\s*\{/, '').replace(/\}$/, '');
      const srcMatch = inner.match(/url\((["']?)(?:\.\/)?([^"')]+?\.woff2)\1\)/i);
      if (!srcMatch?.[2]) return '';
      const chunkFile = path.posix.basename(srcMatch[2]);
      const rangeMatch = inner.match(/unicode-range\s*:\s*([^;}]+)/i);
      const lines = [
        '@font-face {',
        `  font-family: "${family}";`,
        '  font-style: normal;',
        `  font-weight: ${weight};`,
        '  font-display: swap;',
      ];
      if (injectMetrics) {
        lines.push(
          '  ascent-override: 100%;',
          '  descent-override: 20%;',
          '  line-gap-override: 0%;',
        );
      }
      lines.push(`  src: url("${basePrefix}${chunkFile}") format("woff2");`);
      if (rangeMatch?.[1]) {
        lines.push(`  unicode-range: ${rangeMatch[1].trim()};`);
      }
      lines.push('}');
      return lines.join('\n');
    })
    .filter(Boolean)
    .join('\n\n');
}

async function assertRegularFile(filePath: string, label: string): Promise<Buffer> {
  let stat;
  try {
    stat = await lstat(filePath);
  } catch {
    throw new Error(`缺少源字体文件：${label}（请放置在 ${path.relative(PROJECT_ROOT, filePath)}）`);
  }
  if (!stat.isFile()) {
    throw new Error(`源字体必须为普通文件，拒绝符号链接：${label}`);
  }
  return readFile(filePath);
}

async function assertNotSymlinkDir(dirPath: string, label: string): Promise<boolean> {
  try {
    const stat = await lstat(dirPath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`目录异常或为符号链接，拒绝操作：${label}`);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function writeAtomicText(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  const tempFile = path.join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  try {
    await writeFile(tempFile, content, { encoding: 'utf8', flag: 'wx' });
    await rename(tempFile, filePath);
  } catch (error) {
    await unlink(tempFile).catch(() => {});
    throw error;
  }
}

function loadLocalEnvIfPresent() {
  const envFile = path.join(PROJECT_ROOT, '.env.local');
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function verifyCorsHeader(sampleChunkUrl: string) {
  const response = await fetch(sampleChunkUrl, {
    method: 'HEAD',
    headers: { Origin: 'http://127.0.0.1:3000' },
    signal: AbortSignal.timeout(15_000),
  });
  const acao = response.headers.get('access-control-allow-origin');
  if (!response.ok || acao !== '*') {
    throw new Error(
      `R2 公开桶 CORS 自检失败（${sampleChunkUrl} -> HTTP ${response.status}，Access-Control-Allow-Origin=${acao ?? '缺失'}）。\n` +
      `请在 Cloudflare R2 桶设置中配置以下 CORS JSON 后重试：\n${R2_CORS_GUIDE}`,
    );
  }
}

async function main() {
  loadLocalEnvIfPresent();
  const { values } = parseArgs({
    args: normalizeCliArgs(),
    options: {
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const dryRun = values['dry-run'];
  const { assetCdnOrigin } = getPublicEnv();
  const manifestPath = path.join(PROJECT_ROOT, 'manifests/font-sources.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as FontSourcesManifest;
  const entries = Object.entries(manifest.cjkStatic);
  if (!entries.length) throw new Error('manifests/font-sources.json 中缺少 cjkStatic 配置');

  const verifiedSources: Array<{
    name: string;
    spec: CjkSourceSpec;
    filePath: string;
    bytes: Buffer;
    sha256: string;
  }> = [];

  for (const [name, spec] of entries) {
    const filePath = path.join(PROJECT_ROOT, 'fonts-src', name);
    const bytes = await assertRegularFile(filePath, name);
    const actualSha = sha256Hex(bytes);
    if (!/^[a-f0-9]{64}$/.test(spec.sha256)) {
      throw new Error(
        `manifests/font-sources.json 中 ${name} 尚未锁定 sha256。实测 SHA-256 为：${actualSha}，请核对上游官方发布后写入清单再执行。`,
      );
    }
    if (actualSha !== spec.sha256) {
      throw new Error(`源字体校验失败：${name} 实际 SHA-256 (${actualSha}) 与清单 (${spec.sha256}) 不符`);
    }
    verifiedSources.push({ name, spec, filePath, bytes, sha256: actualSha });
  }

  const buildDir = path.join(PROJECT_ROOT, 'build');
  const stageRoot = path.join(buildDir, 'font-split-stage');
  await assertNotSymlinkDir(buildDir, 'build');
  if (await assertNotSymlinkDir(stageRoot, 'build/font-split-stage')) {
    await rm(stageRoot, { recursive: true, force: true });
  }
  await mkdir(stageRoot, { recursive: true });

  const cssSections: string[] = [
    '/* 本文件由 scripts/media/split-fonts.ts 自动生成，请勿手工修改。 */',
  ];
  const uploads: Array<{ key: string; body: Uint8Array; contentType: string; sha256: string }> = [];
  let sampleChunkKey = '';
  let ogSummary: { r2Path: string; sha256: string } | undefined;

  try {
    for (const source of verifiedSources) {
      const outDir = path.join(stageRoot, `${source.spec.slug}-${source.spec.weight}`);
      await mkdir(outDir, { recursive: true });
      const result = spawnSync('pnpm', buildFontSplitArgs(source.filePath, outDir), {
        cwd: PROJECT_ROOT,
        stdio: 'inherit',
      });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        throw new Error(`cn-font-split 切分失败：${source.name}（退出码 ${result.status ?? '未知'}）`);
      }

      const rawCss = await readFile(path.join(outDir, 'result.css'), 'utf8');
      const processed = postProcessFontSplitCss(rawCss, {
        assetCdnOrigin,
        family: source.spec.family,
        slug: source.spec.slug,
        weight: source.spec.weight,
      });
      if (!processed) throw new Error(`未从 ${source.name} 的 result.css 解析到有效分片`);
      cssSections.push(processed);

      const chunks = (await readdir(outDir)).filter(file => file.endsWith('.woff2')).sort();
      for (const chunk of chunks) {
        const body = await readFile(path.join(outDir, chunk));
        const key = `fonts/${source.spec.slug}/${source.spec.weight}/${chunk}`;
        if (!sampleChunkKey) sampleChunkKey = key;
        uploads.push({ key, body, contentType: 'font/woff2', sha256: sha256Hex(body) });
      }

      if (source.spec.ogSource) {
        const key = `fonts/og/NotoSerifSC-Regular.${source.sha256.slice(0, 8)}.ttf`;
        ogSummary = { r2Path: '/' + key, sha256: source.sha256 };
        uploads.push({ key, body: source.bytes, contentType: 'font/ttf', sha256: source.sha256 });
      }
    }

    const licenseDirs = new Set(verifiedSources.map(item => `${item.spec.slug}:${item.spec.license}`));
    for (const pair of licenseDirs) {
      const [slug, licenseFile] = pair.split(':');
      if (!slug || !licenseFile) continue;
      const licensePath = path.join(PROJECT_ROOT, 'public/fonts', licenseFile);
      const body = await assertRegularFile(licensePath, licenseFile);
      const expectedSha = manifest.licenses[licenseFile]?.sha256;
      const actualSha = sha256Hex(body);
      if (!expectedSha || actualSha !== expectedSha) {
        throw new Error(`许可文件摘要不符：${licenseFile}`);
      }
      uploads.push({
        key: `fonts/${slug}/${licenseFile}`,
        body,
        contentType: 'text/plain; charset=utf-8',
        sha256: actualSha,
      });
    }

    const cssOutput = cssSections.join('\n\n') + '\n';

    if (dryRun) {
      // dry-run 严禁污染仓库跟踪的 src/styles/fonts-cjk-r2.css，预览写入 build/font-split-preview.css。
      const previewPath = path.join(buildDir, 'font-split-preview.css');
      await writeAtomicText(previewPath, cssOutput);
      console.log(`dry-run 完成：预览样式已写入 build/font-split-preview.css（共 ${uploads.length} 个待托管文件，未修改跟踪文件、未上传 R2）`);
      if (ogSummary) {
        console.log(`OG 静态源字体待锁定常量：OG_FONT_SHA256=${ogSummary.sha256}，OG_FONT_R2_PATH=${ogSummary.r2Path}`);
      }
      return;
    }

    const r2 = createR2Client();
    let uploadedCount = 0;
    let skippedCount = 0;
    for (const item of uploads) {
      const res = await r2.uploadImmutable(item);
      if (res.uploaded) uploadedCount++;
      else skippedCount++;
    }
    console.log(`R2 字体上传完成：新上传 ${uploadedCount} 个，幂等跳过 ${skippedCount} 个`);

    if (sampleChunkKey) {
      await verifyCorsHeader(`${assetCdnOrigin}/${sampleChunkKey}`);
      console.log('R2 公开桶 CORS 自检通过（Access-Control-Allow-Origin: *）');
    }

    // 仅在 R2 上传与 CORS 自检全部通过后，再原子覆盖写入仓库跟踪的 src/styles/fonts-cjk-r2.css。
    const cssPath = path.join(PROJECT_ROOT, 'src/styles/fonts-cjk-r2.css');
    await writeAtomicText(cssPath, cssOutput);
    console.log('已原子更新 src/styles/fonts-cjk-r2.css');

    if (ogSummary) {
      console.log(`请将以下常量锁定写入 src/lib/og/og-font.ts：\n  OG_FONT_SHA256 = '${ogSummary.sha256}'\n  OG_FONT_R2_PATH = '${ogSummary.r2Path}'`);
    }
  } finally {
    if (await assertNotSymlinkDir(stageRoot, 'build/font-split-stage')) {
      await rm(stageRoot, { recursive: true, force: true });
    }
  }
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
