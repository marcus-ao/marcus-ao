import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

// 兼容 `pnpm run measure:build -- --time`（pnpm 12 透传前导 `--`）与 `--time`。
const rawArgs = process.argv.slice(2);
const cliArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
const { values } = parseArgs({
  args: cliArgs,
  options: {
    time: { type: 'boolean' },
    artifacts: { type: 'boolean' },
    output: { type: 'string' },
  },
});
if (values.time && values.artifacts) throw new Error('--time 与 --artifacts 不能同时使用');

type SizeInfo = { bytes: number; gzip: number };
type AssetGroup = 'js' | 'css' | 'font';
type AssetTotal = { count: number; bytes: number; gzip: number };
type PageReport = {
  html: SizeInfo;
  js: AssetTotal;
  css: AssetTotal & { files: string[]; hasProseCss: boolean; hasKatexCss: boolean };
  font: AssetTotal;
  rsc?: SizeInfo;
};
type TraceBucket = { count: number; bytes: number; missing: number };
type ReadCounts = Record<'sync' | 'callback' | 'promise' | 'stream', number>;
type PhaseSummary = {
  legacySync: number;
  markdown: ReadCounts;
  generated: ReadCounts;
  compile: { calls: number; unique: number; repeats: number } | null;
};

const root = process.cwd();
const read = (file: string) => fs.readFileSync(file, 'utf8');
const slash = (file: string) => file.split(path.sep).join('/');
const files = (base: string) =>
  (fs.readdirSync(base, { recursive: true }) as string[]).map(slash).sort();

function summarize(log: string): { prepare: PhaseSummary; next: PhaseSummary } {
  const events = read(log).trimEnd().split('\n').map(line => line.split(' '));
  function phase(name: string): PhaseSummary {
    const rows = events.filter(row => row[0] === name);
    const keys = (kind: string) => rows.filter(row => row[1] === kind).map(row => row[2] ?? '');
    if (!keys('process').length) throw new Error('计数器未覆盖构建阶段 ' + name);
    const reads = (prefix: string): ReadCounts => ({
      sync: keys(prefix + 'sync').length,
      callback: keys(prefix + 'callback').length,
      promise: keys(prefix + 'promise').length,
      stream: keys(prefix + 'stream').length,
    });
    const compiles = keys('compile');
    const unique = new Set(compiles);
    return {
      legacySync: keys('legacy').length,
      markdown: reads(''),
      generated: reads('generated-'),
      // 未在编译模块接入通道时返回 null，不能把无法观测记成零次。
      compile: keys('probe').length || compiles.length
        ? { calls: compiles.length, unique: unique.size, repeats: compiles.length - unique.size }
        : null,
    };
  }
  return { prepare: phase('prepare'), next: phase('next') };
}

function build(): { milliseconds: number } | { prepare: PhaseSummary; next: PhaseSummary } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-probe-'));
  const log = path.join(dir, 'events');
  const env: NodeJS.ProcessEnv = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
  if (!values.time) {
    const probe = new URL('observe-build.ts', import.meta.url);
    env.BLOG_PROBE_LOG = log;
    env.BLOG_PROBE_ROOT = root;
    env.NODE_OPTIONS = [env.NODE_OPTIONS, '--import=' + probe.href].filter(Boolean).join(' ');
  }
  try {
    const start = performance.now();
    const result = spawnSync('pnpm', ['run', 'build'], { env, stdio: 'inherit' });
    const milliseconds = Math.round(performance.now() - start);
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('构建失败，停止采集');
    return values.time ? { milliseconds } : summarize(log);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// 同一文件在不同路由的追踪清单中会重复出现，不能把各路由体积直接相加。
function trace(file: string): Record<string, TraceBucket> {
  const stats: Record<string, TraceBucket> = {};
  const parsed = JSON.parse(read(file)) as { files: string[] };
  for (const item of new Set(parsed.files)) {
    const filePath = path.resolve(path.dirname(file), item);
    const relative = slash(path.relative(root, filePath));
    const group = ['content/', 'build/content/', 'public/content/'].find(p => relative.startsWith(p))
      || (/\.(?:woff2?|otf|ttf)$/i.test(item) ? 'fonts' : 'other');
    const bucket = (stats[group] ??= { count: 0, bytes: 0, missing: 0 });
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    bucket.count++;
    if (!stat) bucket.missing++;
    else if (stat.isFile()) bucket.bytes += stat.size;
  }
  return stats;
}

const sizes = new Map<string, SizeInfo>();
function size(file: string): SizeInfo {
  const cached = sizes.get(file);
  if (cached) return cached;
  const bytes = fs.readFileSync(file);
  const info: SizeInfo = { bytes: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
  sizes.set(file, info);
  return info;
}

const cssMarkers = new Map<string, { prose: boolean; katex: boolean }>();
function inspectCss(file: string): { prose: boolean; katex: boolean } {
  const cached = cssMarkers.get(file);
  if (cached) return cached;
  const text = read(file);
  const markers = {
    prose: text.includes('.markdown-body') || text.includes('.article-content'),
    katex: text.includes('KaTeX_Main'),
  };
  cssMarkers.set(file, markers);
  return markers;
}

function directorySize(dir: string): AssetTotal | undefined {
  if (!fs.existsSync(dir)) return undefined;
  const total: AssetTotal = { count: 0, bytes: 0, gzip: 0 };
  for (const name of files(dir)) {
    const target = path.join(dir, name);
    if (!fs.statSync(target).isFile()) continue;
    const info = size(target);
    total.count += 1;
    total.bytes += info.bytes;
    total.gzip += info.gzip;
  }
  return total;
}

// 这里只列出预渲染 HTML 显式引用的本地静态文件。实际网络请求及浏览器缓存需另测。
function page(file: string): PageReport {
  const assets: Record<AssetGroup, Set<string>> = { js: new Set(), css: new Set(), font: new Set() };
  for (const match of read(file).matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const tag = match[0];
    if (/\bnomodule\b/i.test(tag)) continue;
    const href = tag.match(/\s(?:href|src)="(\/(?:_next\/static|fonts)\/[^"?#]+)(?:[?#][^"]*)?"/)?.[1];
    if (!href) continue;
    const [prefix, folder] = href.startsWith('/fonts/')
      ? ['/fonts/', 'public/fonts']
      : ['/_next/static/', '.next/static'];
    const asset = path.resolve(folder, decodeURIComponent(href.slice(prefix.length)));
    if (!asset.startsWith(path.resolve(folder) + path.sep)) throw new Error('静态资源越界');
    const group = /\.woff2?$/.test(asset) ? 'font' : path.extname(asset).slice(1);
    if (group === 'js' || group === 'css' || group === 'font') assets[group].add(asset);
  }
  const totals = (refs: Set<string>): AssetTotal => {
    const total: AssetTotal = { count: refs.size, bytes: 0, gzip: 0 };
    for (const ref of refs) {
      const info = size(ref);
      total.bytes += info.bytes;
      total.gzip += info.gzip;
    }
    return total;
  };
  const cssRefs = [...assets.css].sort();
  const cssAnalysis = cssRefs.map(ref => inspectCss(ref));
  const result: PageReport = {
    html: size(file),
    js: totals(assets.js),
    css: {
      ...totals(assets.css),
      files: cssRefs.map(ref => slash(path.relative(root, ref))),
      hasProseCss: cssAnalysis.some(item => item.prose),
      hasKatexCss: cssAnalysis.some(item => item.katex),
    },
    font: totals(assets.font),
  };
  const rsc = file.replace(/\.html$/, '.rsc');
  if (fs.existsSync(rsc)) result.rsc = size(rsc);
  return result;
}

const nextPkg = JSON.parse(read('node_modules/next/package.json')) as { version: string };
const report: {
  node: string;
  nextVersion: string;
  nextCachePresent: boolean;
  milliseconds?: number;
  prepare?: PhaseSummary;
  next?: PhaseSummary;
  pages: Record<string, PageReport>;
  traces: Record<string, Record<string, TraceBucket>>;
  images: Record<string, SizeInfo>;
  fonts: Record<string, SizeInfo>;
  search?: AssetTotal;
} = {
  node: process.version,
  nextVersion: nextPkg.version,
  nextCachePresent: fs.existsSync('.next/cache'),
  ...(values.artifacts ? {} : build()),
  pages: {},
  traces: {},
  images: {},
  fonts: {},
};

const base = '.next/server/app/';
for (const name of files(base)) {
  if (name.endsWith('.html')) report.pages[name] = page(base + name);
  if (name.endsWith('.nft.json')) report.traces[name] = trace(base + name);
  if (/^(?:og\/.*|opengraph-image)\.body$/.test(name)) report.images[name] = size(base + name);
}
for (const name of files('public/fonts')) {
  if (/\.(?:woff2?|ttf|otf)$/i.test(name)) report.fonts[name] = size('public/fonts/' + name);
}
const pagefindTotal = directorySize('public/pagefind');
if (pagefindTotal) report.search = pagefindTotal;
const json = JSON.stringify(report, null, 2) + '\n';
if (values.output) fs.writeFileSync(values.output, json, { flag: 'wx', mode: 0o600 });
else process.stdout.write(json);
