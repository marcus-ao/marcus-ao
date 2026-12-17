import { readFile, readdir } from 'node:fs/promises';
import { extname } from 'node:path';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { getPublicEnv } from '@/lib/config/env';
import { mediaR2At, type R2MediaEntry, type Resource } from '@/lib/content/assets';
import type { Manifest } from '@/lib/content/catalog';
import { retiredAssets, retiredBytes, retiredPath } from '@/lib/content/retired';
import { isSearchDefaultItem, type SearchDefaultItem } from '@/lib/search/pagefind-index';
import { check, checkLinks, checkMissingPage, digest, inspectPage, sameMembers, type PageImageSummary, type PageInspection } from './dom';

const tutorial = '/blog/scrapy-primary-information-crawling/';
const downloadTypes: Record<string, string> = {
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.pdf': 'application/pdf',
};
export const downloadType = (filePath: string) => downloadTypes[extname(filePath).toLowerCase()];
const encode = (filePath: string) => filePath.split('/').map(encodeURIComponent).join('/');

function indexByRoute(records: unknown, manifest: Manifest) {
  check(Array.isArray(records), '搜索默认清单不是数组');
  check(records.length === manifest.posts.length, '搜索默认清单与 manifest 文章数量不一致');
  const groups = new Map<string, string[]>([['/blog', []], ['/share', []]]);
  const articles = new Map<string, SearchDefaultItem>();
  const manifestByHref = new Map(manifest.posts.map(post => [post.href, post]));
  const keys = new Set<string>();
  const validated: SearchDefaultItem[] = [];

  for (const raw of records) {
    check(isSearchDefaultItem(raw), '搜索默认清单存在非法条目');
    const record = raw;
    const manifestPost = manifestByHref.get(record.href);
    check(manifestPost, record.href + ' 在 manifest.json 中缺失');
    check(
      manifestPost.section === record.section &&
      manifestPost.title === record.title &&
      manifestPost.description === record.description &&
      manifestPost.date === record.date &&
      manifestPost.tags.length === record.tags.length &&
      manifestPost.tags.every((tag, idx) => tag === record.tags[idx]),
      record.href + ' 搜索默认条目与 manifest.json 字段不一致',
    );
    check(!keys.has(record.href), '搜索默认清单中有重复路径');
    keys.add(record.href);
    check(new Set(record.tags).size === record.tags.length, record.href + ' 重复标签');
    articles.set(record.href, record);
    validated.push(record);
    groups.get('/' + record.section)?.push(record.href);
    for (const tag of record.tags) {
      const tagPath = '/tags/' + encodeURIComponent(tag);
      const list = groups.get(tagPath);
      if (list) list.push(record.href);
      else groups.set(tagPath, [record.href]);
    }
  }
  return { articles, groups, defaults: validated };
}

async function publicHashes(dir = 'public', prefix = ''): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = dir + '/' + entry.name;
    const route = prefix + '/' + encodeURIComponent(entry.name.normalize('NFC'));
    if (entry.isDirectory()) Object.assign(result, await publicHashes(file, route));
    else {
      check(entry.isFile(), '公开目录中有特殊文件或符号链接');
      const hash = digest(await readFile(file));
      result[route] = hash;
      check(!retiredBytes(hash), '公开目录中含已撤回的文件内容');
    }
  }
  return result;
}

async function inspectPagefindDirectory(dir: string, retired: readonly string[]) {
  let bytes = 0;
  let gzip = 0;
  async function walk(current: string) {
    const entries = (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const file = current + '/' + entry.name;
      if (entry.isDirectory()) {
        await walk(file);
        continue;
      }
      check(entry.isFile(), 'Pagefind 目录包含非常规文件或符号链接：' + file);
      const data = await readFile(file);
      check(!retiredBytes(digest(data)), 'Pagefind 产物包含已撤回内容摘要');
      check(!retired.some(retiredUrl => data.includes(retiredUrl)), 'Pagefind 产物包含旧教学资料路径：' + file);
      bytes += data.length;
      gzip += gzipSync(data, { level: 9 }).length;
    }
  }
  await walk(dir);
  check(bytes > 0, 'Pagefind 索引产物为空');
  return { bytes, gzip };
}

async function checkCard(png: Buffer, route: string) {
  const image = sharp(png);
  const { format, width, height } = await image.metadata();
  check(format === 'png' && width === 1200 && height === 630, route + ' 分享图格式或尺寸错误');
  const pixels = await image.greyscale().raw().toBuffer();
  const base = pixels[0] ?? 0;
  let ink = 0;
  for (let i = 0; i < pixels.length; i++) {
    if (Math.abs((pixels[i] ?? base) - base) < 40) continue;
    ink++;
    const x = i % width;
    const y = Math.floor(i / width);
    check(x >= 32 && x < width - 32 && y >= 32 && y < height - 32, route + ' 分享图内容触碰安全边界');
  }
  check(ink > 1000, route + ' 分享图缺少可见内容');
}

async function decoded(image: Buffer, filePath: string) {
  try {
    const asset = sharp(image);
    const metadata = await asset.metadata();
    await asset.raw().toBuffer();
    return metadata;
  } catch {
    throw new Error(filePath + ' 图片无法完整解码');
  }
}

// 仅接受本地回环地址，永不跟随跳转。连图片优化器的源地址也必须是站内相对路径。
export function localTarget(origin: URL, filePath: string) {
  const target = new URL(filePath, origin);
  check(origin.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(origin.hostname)
    && origin.pathname === '/' && !origin.search && !origin.hash && !origin.username && !origin.password
    && target.origin === origin.origin && filePath.startsWith('/') && !filePath.startsWith('//'),
  '巡检只允许本机回环地址和站内路径');
  if (target.pathname === '/_next/image') {
    const params = target.searchParams.getAll('url');
    const first = params[0];
    check(params.length === 1 && first && first.startsWith('/') && new URL(first, origin).origin === origin.origin,
      '拒绝站外图片优化请求');
  }
  return target;
}

/** 校验页面图片尺寸声明规则：本地 `/content/` 图片与 `.markdown-body` 内的 R2 图片必须声明正整数宽高；列表页 R2 `<Image fill>` 封面仅在显式声明宽高时核对一致性。 */
export function recordPageImages(
  route: string,
  pageImages: readonly PageImageSummary[],
  images: Set<string>,
  sizes: Map<string, { width: number; height: number }>,
  assetCdnOrigin: string,
) {
  for (const { src, width, height, inBody } of pageImages) {
    images.add(src);
    const isLocalContent = src.startsWith('/content/');
    const isR2Asset = src.startsWith(assetCdnOrigin + '/');
    if (isLocalContent || (isR2Asset && inBody)) {
      check(width !== null && height !== null && width > 0 && height > 0, route + ' 正文图片未声明实际尺寸');
      const previous = sizes.get(src);
      check(!previous || (previous.width === width && previous.height === height), route + ' 同图多处尺寸不一致');
      sizes.set(src, { width, height });
    } else if (isR2Asset && (width !== null || height !== null)) {
      check(width !== null && height !== null && width > 0 && height > 0, route + ' R2 图片尺寸声明不完整');
      const previous = sizes.get(src);
      check(!previous || (previous.width === width && previous.height === height), route + ' 同图多处尺寸不一致');
      sizes.set(src, { width, height });
    }
  }
}

export async function audit(origin: URL) {
  const { assetCdnOrigin, sandboxOrigin } = getPublicEnv();
  const r2Entries = await mediaR2At('manifests/media-r2.json');
  const r2ByKey = new Map<string, { logicalKey: string; entry: R2MediaEntry }>();
  for (const [logicalKey, entry] of r2Entries) {
    r2ByKey.set(entry.r2Key.normalize('NFC'), { logicalKey, entry });
  }

  async function get(filePath: string, type: string | null | undefined, status = 200, options?: { skipCsp?: boolean }) {
    const response = await fetch(localTarget(origin, filePath), {
      redirect: 'manual', signal: AbortSignal.timeout(20000),
      headers: { accept: type === 'image/' ? 'image/webp' : '*/*' },
    });
    const mime = response.headers.get('content-type')?.split(';')[0];
    const cleanPath = filePath.split('?')[0] ?? filePath;
    check(response.status === status, cleanPath + ' HTTP ' + response.status + '，预期 ' + status);
    if (type) check(type === 'image/' ? mime?.startsWith(type) : mime === type, cleanPath + ' MIME 错误');
    if (status === 404) {
      check(!response.headers.has('content-disposition'), '缺页不应触发下载');
      if (mime === 'text/html' && !options?.skipCsp) {
        check(response.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"),
          cleanPath + ' 缺页缺少 HTTP CSP 保护');
      }
    }
    if (status === 200) {
      const optimized = filePath.startsWith('/_next/image?');
      const headers = response.headers;
      check(headers.get('x-content-type-options') === 'nosniff'
        && headers.get('referrer-policy') === 'strict-origin'
        && headers.get('permissions-policy') === 'camera=(), microphone=(), geolocation=()'
        && headers.get('x-frame-options') === 'DENY'
        && headers.get('content-security-policy')?.includes(optimized ? 'sandbox' : "frame-ancestors 'none'"),
      cleanPath + ' 缺少基础响应保护');
      if (mime === 'text/html' && process.env.BLOG_CSP !== 'baseline') {
        const csp = headers.get('content-security-policy') ?? '';
        const policy = csp.split(/;\s*/);
        check([
          "default-src 'self'",
          "script-src-attr 'none'",
          "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
          "style-src 'self' 'unsafe-inline'",
          `img-src 'self' data: ${assetCdnOrigin}`,
          `font-src 'self' ${assetCdnOrigin}`,
          `connect-src 'self' ${assetCdnOrigin}`,
          `media-src 'self' ${assetCdnOrigin}`,
          "form-action 'self'",
          `frame-src ${sandboxOrigin ?? "'none'"}`,
          "object-src 'none'",
          "base-uri 'self'",
        ].every(rule => policy.includes(rule)), filePath + ' 页面响应策略不完整');
      }
      const name = decodeURIComponent(new URL(response.url).pathname);
      if (name.startsWith('/content/') && downloadType(name)) {
        check(headers.get('content-disposition') === 'attachment' && mime === downloadType(name)
          && headers.get('content-security-policy')?.includes('sandbox'), name + ' 下载保护或类型错误');
      } else if (optimized) {
        check(mime?.startsWith('image/'), '优化器响应不是图像');
      } else {
        check(!headers.has('content-disposition'), name + ' 普通资源不应触发下载');
      }
    }
    return response;
  }

  const xml = await (await get('/sitemap.xml', 'application/xml')).text();
  const urls = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), match => new URL((match[1] ?? '').replaceAll('&amp;', '&')));
  const firstUrl = urls[0];
  check(firstUrl && xml.includes('<urlset ') && xml.trimEnd().endsWith('</urlset>')
    && urls.length === xml.split('<url>').length - 1 && urls.length === xml.split('</url>').length - 1,
  '站点地图结构错误');
  const site = firstUrl.origin;
  check(urls.every(url => url.protocol === 'https:' && url.origin === site && !url.search && !url.hash),
    '站点地图混入外站或无效路径');
  const robots = await (await get('/robots.txt', 'text/plain')).text();
  check(robots.includes('Sitemap: ' + site + '/sitemap.xml') && /^User-Agent:\s*\*\s*$/im.test(robots)
    && /^Allow:\s*\/\s*$/im.test(robots),
    'robots 与站点地图不一致');
  check(!/^Disallow:\s*\S+/im.test(robots), 'robots 存在未批准的抓取限制');

  const manifest = JSON.parse(await readFile('build/content/manifest.json', 'utf8')) as Manifest;
  const rawDefaults = await readFile('build/content/search-defaults.json', 'utf8');
  const parsedDefaults: unknown = JSON.parse(rawDefaults);
  const { articles, groups, defaults } = indexByRoute(parsedDefaults, manifest);

  // 核验 Pagefind 静态入口与单一 zh-cn 索引结构。
  const pagefindJsResponse = await get('/pagefind/pagefind.js', null);
  const pagefindJsMime = pagefindJsResponse.headers.get('content-type')?.split(';')[0];
  check(
    pagefindJsMime === 'application/javascript' || pagefindJsMime === 'text/javascript',
    '/pagefind/pagefind.js MIME 错误',
  );
  const pagefindJsText = await pagefindJsResponse.text();
  check(pagefindJsText.trim().length > 0, '/pagefind/pagefind.js 内容为空');

  const entryJson = JSON.parse(
    await (await get('/pagefind/pagefind-entry.json', 'application/json')).text(),
  ) as { languages?: Record<string, { page_count?: number }> };
  const languages = Object.keys(entryJson.languages ?? {});
  check(languages.length === 1 && languages[0] === 'zh-cn', 'Pagefind 索引必须仅包含单一 zh-cn 语种库');
  check(
    entryJson.languages?.['zh-cn']?.page_count === defaults.length,
    'Pagefind 索引文章数与公开文章数不一致',
  );

  sameMembers(urls.map(u => u.pathname), ['/', '/tags', ...groups.keys(), ...articles.keys()],
    '站点地图与栏目、索引、标签集合不一致');
  const pages = new Map<string, PageInspection>();
  const files = await publicHashes();
  const resources = new Set<string>();
  const inventory = JSON.parse(await readFile('build/content/resources.json', 'utf8')) as Resource[];
  const downloads = inventory.filter(item => (item.origin ?? 'local') === 'local' && item.uses.includes('download'));
  sameMembers(Object.keys(files).filter(file => file.startsWith('/content/')),
    inventory.filter(item => (item.origin ?? 'local') === 'local' && item.href.startsWith('/content/') && item.mime.startsWith('image/')).map(item => item.href),
    '图片目录与发布清单不一致或含裸附件');
  for (const { href, key, sha256, mime } of downloads) {
    check(href === '/content/' + encode(key) && downloadType(href) === mime && !Object.hasOwn(files, href),
      '下载路径、类型或唯一性异常');
    files[href] = digest(await readFile('build/content/downloads/' + key));
    check(files[href] === sha256 && !retiredBytes(sha256), href + ' 下载产物与批准清单不符');
    const alias = href.replace(/\.(?=[^.]+$)/, '%2E');
    for (const downloadPath of [href, alias]) {
      const bytes = Buffer.from(await (await get(downloadPath, mime)).arrayBuffer());
      check(digest(bytes) === sha256, href + ' 公开下载内容不一致');
    }
    const wrong = href.replace(/\.[a-z]+$/i, ext => ext === ext.toUpperCase() ? ext.toLowerCase() : ext.toUpperCase());
    // Next headers 正则忽略大小写，与获准下载仅大小写不同的 404 走文档 meta CSP + X-Frame-Options 兜底。
    await (await get(wrong, 'text/html', 404, { skipCsp: true })).arrayBuffer();
  }
  const images = new Set<string>();
  const sizes = new Map<string, { width: number; height: number }>();
  const og: Record<string, { hash: string; cache: string | null }> = {};
  const retiredProbes = [...new Set(retiredAssets.flatMap(suffix => {
    const encoded = encode(suffix);
    const urls = ['/content/blog/' + encoded, '/content/share/' + encoded];
    if (suffix.startsWith('pics/')) urls.push('/' + encoded);
    return urls;
  }))];
  const retiredPatterns = [...new Set([
    ...retiredProbes,
    ...retiredAssets.flatMap(suffix => {
      const urls = ['/content/blog/' + suffix, '/content/share/' + suffix];
      if (suffix.startsWith('pics/')) urls.push('/' + suffix);
      return urls;
    }),
  ])];
  for (const pathname of Object.keys(files)) {
    let decodedPath = pathname;
    try {
      decodedPath = decodeURIComponent(pathname).normalize('NFC');
    } catch {
      // 保留原始路径供撤回检查
    }
    check(!retiredPath(decodedPath), '公开目录或下载产物中含已撤回资源：' + pathname);
  }
  check(!retiredPatterns.some(retiredUrl => rawDefaults.includes(retiredUrl)), '搜索默认清单含已撤回资源路径');
  const pagefindStats = await inspectPagefindDirectory('public/pagefind', retiredPatterns);

  for (const url of urls) {
    const route = url.pathname;
    const html = await (await get(route, 'text/html')).text();
    check(!retiredPatterns.some(retiredUrl => html.includes(retiredUrl)), route + ' 含已撤回资源路径');
    const page = inspectPage(html, url, articles.get(route));
    pages.set(route, page);
    const groupRoutes = groups.get(route);
    if (groupRoutes) {
      sameMembers(page.cards.map(c => c ?? ''), groupRoutes, route + ' 卡片与搜索索引不一致');
    }
    for (const link of page.links) {
      if (!Object.hasOwn(files, link.pathname)) continue;
      const resourcePath = link.pathname + link.search;
      if (resources.has(resourcePath)) continue;
      const mime = downloadType(link.pathname);
      const response = await get(resourcePath, mime);
      const bytes = Buffer.from(await response.arrayBuffer());
      check(digest(bytes) === files[link.pathname], link.pathname + ' 静态资源内容不一致');
      if (mime && link.pathname.startsWith('/content/')) {
        check(/^attachment\b/i.test(response.headers.get('content-disposition') ?? '')
          && response.headers.get('x-content-type-options') === 'nosniff', link.pathname + ' 缺少下载保护');
        check(digest(bytes) === digest(await readFile(decodeURIComponent(link.pathname.slice(1)))),
          link.pathname + ' 下载内容与批准的源文件不同');
      }
      resources.add(resourcePath);
    }
    recordPageImages(route, page.summary.images, images, sizes, assetCdnOrigin);
    const ogPath = page.summary.og;
    if (!og[ogPath]) {
      const response = await get(ogPath, 'image/png');
      const png = Buffer.from(await response.arrayBuffer());
      await checkCard(png, route);
      if (ogPath.includes('?')) {
        const direct = await get(ogPath.split('?')[0] ?? ogPath, 'image/png');
        check(png.equals(Buffer.from(await direct.arrayBuffer())), route + ' 分享图版本与原路径不一致');
      }
      og[ogPath] = { hash: digest(png), cache: response.headers.get('cache-control') };
    }
  }
  checkLinks(pages, resources);
  const referenced = new Set([...resources].map(resourcePath => resourcePath.split('?')[0] ?? resourcePath));
  for (const { href } of downloads) check(referenced.has(href), href + ' 已发布但没有公开入口');
  const tutorialPage = pages.get(tutorial.slice(0, -1));
  if (tutorialPage) {
    const expected = ['quotes-demo', 'faculty-demo'].flatMap(stem =>
      ['.csv', '.json', '.xml'].map(ext => '/content' + tutorial + stem + ext));
    const actual = tutorialPage.links.filter(url => url.pathname.startsWith('/content/')
      && downloadType(url.pathname)).map(url => url.pathname);
    sameMembers(actual, expected, '教程虚构样例下载入口缺失、重复或未获批准');
  }
  const tagsPage = pages.get('/tags');
  check(tagsPage, '缺少标签总览页面');
  const cloud = tagsPage.summary.tags;
  sameMembers(cloud.map(tag => tag.href ?? ''), [...groups.keys()].filter(key => key.startsWith('/tags/')),
    '标签总览与标签路径不一致');
  for (const { href, count } of cloud) {
    check(href && groups.get(href)?.length === count, (href ?? '') + ' 标签数量错误');
  }
  for (const imgPath of images) {
    if (imgPath.startsWith(assetCdnOrigin + '/')) {
      const r2Key = decodeURIComponent(new URL(imgPath).pathname.slice(1)).normalize('NFC');
      const record = r2ByKey.get(r2Key);
      check(
        record && record.entry.status === 'active'
          && !retiredPath(record.logicalKey)
          && !retiredPath(r2Key)
          && !retiredBytes(record.entry.sha256),
        imgPath + ' 未在 manifests/media-r2.json 登记为有效激活条目或已撤回',
      );
      const expectedSize = sizes.get(imgPath);
      if (expectedSize) {
        check(record.entry.width === expectedSize.width && record.entry.height === expectedSize.height,
          imgPath + ' R2 图片尺寸与清单声明不匹配');
      }
      continue;
    }
    const response = await get(imgPath, 'image/');
    const bytes = Buffer.from(await response.arrayBuffer());
    const asset = new URL(imgPath, origin);
    if (asset.pathname === '/_next/image') {
      const sourceParam = asset.searchParams.get('url');
      check(sourceParam, '优化图片缺少源地址');
      const source = new URL(sourceParam, origin);
      check(/^\?v=[0-9a-f]{16}$/.test(source.search), '优化图片缺少发布版本');
      // 即使优化器已有缓存，也不允许通过旧参数取到已经撤回的封面。
      for (const query of ['', '?v=retired']) {
        const old = new URL(asset);
        old.searchParams.set('url', source.pathname + query);
        await (await get(old.pathname + old.search, null, 400)).arrayBuffer();
      }
      const original = await get(source.pathname + source.search, 'image/');
      check(digest(Buffer.from(await original.arrayBuffer())) === files[source.pathname], '优化图片原文件不一致');
    } else {
      check(digest(bytes) === files[asset.pathname], asset.pathname + ' 图片内容不一致');
    }
    const info = await decoded(bytes, asset.pathname);
    const expectedSize = sizes.get(imgPath);
    if (expectedSize) {
      check(info.autoOrient.width === expectedSize.width && info.autoOrient.height === expectedSize.height,
        asset.pathname + ' 图片尺寸与正文不匹配');
    }
  }
  for (const badPath of [...retiredProbes, '/content/nonexistent', '/content/%5B...file%5D', '/content/%FF']) {
    await (await get(badPath, null, 404)).arrayBuffer();
  }
  const missing = ['/tags/__missing__', '/blog/__missing__', '/share/__missing__',
    '/blog/%5B...slug%5D', '/share/%5B...slug%5D', '/tags/%5Btag%5D',
    '/blog/%', '/tags/%FF', '/share/%ED%A0%80', '/blog/path%2Fpart'];
  for (const missingPath of missing) {
    checkMissingPage(await (await get(missingPath, 'text/html', 404)).text(), missingPath);
    if (!missingPath.startsWith('/tags/')) await (await get('/og' + missingPath, null, 404)).arrayBuffer();
  }
  for (const badOg of ['/og/unknown/invalid', '/og/%5Bsection%5D/%5B...slug%5D', '/og/blog/%5B...slug%5D', '/og/share/%5B...slug%5D']) {
    await (await get(badOg, null, 404)).arrayBuffer();
  }
  const summary = [...pages].map(([route, page]) => [route, page.summary] as const);
  console.log(`已验证 ${pages.size} 页、${defaults.length} 条索引、${cloud.length} 个标签、${images.size} 个图片请求、${Object.keys(og).length} 张分享图、${resources.size} 个静态链接`);
  return {
    pages: Object.fromEntries(summary),
    files,
    og,
    search: {
      bytes: pagefindStats.bytes,
      gzip: pagefindStats.gzip,
      entries: defaults.map(item => ({
        route: item.href,
        href: digest(item.href),
        title: digest(item.title),
        tags: item.tags,
      })),
    },
  };
}
