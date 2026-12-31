import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, firefox, webkit, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import sharp from 'sharp';
import { getPublicEnv } from '@/lib/config/env';
import { PROJECT_ROOT } from '@/lib/config/paths';
import { mediaR2At, type R2MediaEntry } from '@/lib/content/assets';
import { A11Y_NOT_FOUND_PATH, runA11yAudit } from '../../tests/e2e/a11y-audit';
import {
  codeBlockExperience,
  codeBlockScriptFailure,
  E2E_R2_MOCK_IMAGE_KEY,
  feedbackTransitions,
  noScript,
  readArticle,
  responsiveCards,
  shortSections,
  standardMotionArticle,
} from '../../tests/e2e/article-and-media';
import {
  searchAndEmail,
  searchOfflineRecovery,
  searchShortcutAndFocusReturn,
} from '../../tests/e2e/search-pagefind';
import {
  reducedMotionAssertions,
  themePreferences,
  themeViewTransition,
} from '../../tests/e2e/theme-and-motion';
import { withServer } from './checks/server';

// 兼容 `pnpm run verify:browser -- --browser all`（pnpm 12 会原样透传前导 `--`）与 `--browser all`。
const rawArgs = process.argv.slice(2);
const cliArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
const { values } = parseArgs({
  args: cliArgs,
  options: { browser: { type: 'string', default: 'chromium' } },
});
const engines = { chromium, firefox, webkit };
type EngineName = keyof typeof engines;
const isEngineName = (name: string): name is EngineName => Object.hasOwn(engines, name);
const selectedNames = values.browser === 'all' ? Object.keys(engines) : [values.browser ?? 'chromium'];
if (!selectedNames.every(isEngineName)) throw new Error('浏览器可选 chromium、firefox、webkit 或 all');
const selected: EngineName[] = selectedNames;

type R2MockFixtures = {
  assetCdnOrigin: string;
  mockFontWoff2: Buffer;
  mockLightboxPng: Buffer;
  r2ByKey: Map<string, R2MediaEntry>;
  imageCache: Map<string, Buffer>;
};

async function createR2MockFixtures(): Promise<R2MockFixtures> {
  const { assetCdnOrigin } = getPublicEnv();
  // 必须返回真实 WOFF2 字节桩（严禁复用 WOFF1 .woff），防止浏览器 OTS 解析报错触发 console.error。
  const mockFontWoff2 = await readFile(join(PROJECT_ROOT, 'public/fonts/public-sans-latin.woff2'));
  const mockLightboxPng = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 109, g: 74, b: 255 } },
  }).png().toBuffer();
  const entries = await mediaR2At(join(PROJECT_ROOT, 'manifests/media-r2.json'));
  const r2ByKey = new Map<string, R2MediaEntry>();
  for (const entry of entries.values()) {
    if (entry.status === 'active') r2ByKey.set(entry.r2Key.normalize('NFC'), entry);
  }
  return { assetCdnOrigin, mockFontWoff2, mockLightboxPng, r2ByKey, imageCache: new Map() };
}

async function mockR2ImageBytes(fixtures: R2MockFixtures, entry: R2MediaEntry): Promise<Buffer> {
  const width = entry.width ?? 16;
  const height = entry.height ?? 16;
  const cacheKey = `${width}x${height}`;
  const cached = fixtures.imageCache.get(cacheKey);
  if (cached) return cached;
  const png = await sharp({
    create: { width, height, channels: 3, background: { r: 109, g: 74, b: 255 } },
  }).png().toBuffer();
  fixtures.imageCache.set(cacheKey, png);
  return png;
}

type VerifyOptions = BrowserContextOptions & {
  allowedNotFoundPaths?: string[];
  allowedPagefind503?: boolean;
  allowedFailedUrls?: Set<string>;
};

async function verify(
  browser: Browser,
  origin: URL,
  fixtures: R2MockFixtures,
  run: (page: Page) => Promise<void>,
  options: VerifyOptions,
) {
  const { allowedNotFoundPaths = [], allowedPagefind503 = false, allowedFailedUrls, ...contextOptions } = options;
  const allowedNotFound = new Set(allowedNotFoundPaths);
  const context = await browser.newContext({
    baseURL: origin.origin, serviceWorkers: 'block', reducedMotion: 'reduce', ...contextOptions,
  });
  const diagnostics: string[] = [];
  try {
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin.origin) return route.continue();
      if (url.origin === fixtures.assetCdnOrigin && url.pathname.startsWith('/fonts/')) {
        return route.fulfill({
          status: 200,
          contentType: 'font/woff2',
          headers: { 'access-control-allow-origin': '*' },
          body: fixtures.mockFontWoff2,
        });
      }
      if (url.origin === fixtures.assetCdnOrigin && url.pathname.startsWith('/media/')) {
        let r2Key: string | undefined;
        try {
          r2Key = decodeURIComponent(url.pathname.slice(1)).normalize('NFC');
        } catch {
          r2Key = undefined;
        }
        if (r2Key === E2E_R2_MOCK_IMAGE_KEY) {
          return route.fulfill({
            status: 200,
            contentType: 'image/png',
            headers: { 'access-control-allow-origin': '*' },
            body: fixtures.mockLightboxPng,
          });
        }
        const entry = r2Key ? fixtures.r2ByKey.get(r2Key) : undefined;
        if (entry) {
          const body = await mockR2ImageBytes(fixtures, entry);
          return route.fulfill({
            status: 200,
            contentType: 'image/png',
            headers: { 'access-control-allow-origin': '*' },
            body,
          });
        }
      }
      diagnostics.push('已拦截非本站请求');
      return route.abort();
    });
    // 断言触发的内容及失败分支，绝不触碰测试机的真实剪贴板。
    await context.addInitScript(`(() => {
      const baseClipboard = {
        async writeText(text) {
          if (!window.allowCopy) throw new DOMException('拒绝测试写入', 'NotAllowedError');
          window.lastCopy = text;
        },
      };
      const imageClipboard = {
        ...baseClipboard,
        async write(items) {
          if (!window.allowImageCopy) throw new DOMException('拒绝测试写图', 'NotAllowedError');
          window.lastImageCopyCount = items.length;
        },
      };
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        get() {
          return window.allowImageCopy ? imageClipboard : baseClipboard;
        },
      });
      document.execCommand = function () { throw new Error('禁止回退到系统写入'); };
    })();`);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => diagnostics.push(error.message));
    page.on('console', message => {
      if (!['error', 'warning'].includes(message.type())) return;
      const text = message.text();
      const locUrl = message.location().url;
      let locPath = '';
      if (locUrl) {
        try {
          locPath = new URL(locUrl).pathname;
        } catch {
          locPath = '';
        }
      }
      if (allowedNotFound.size > 0 && locPath && allowedNotFound.has(locPath) && /status of 404|404 \(Not Found\)/i.test(text)) {
        return;
      }
      if (
        allowedPagefind503
        && (locPath === '/pagefind/pagefind.js' || text.includes('/pagefind/pagefind.js'))
        && /503|Service Unavailable|Loading failed for the module with source/i.test(text)
      ) {
        return;
      }
      if (
        allowedFailedUrls
        && allowedFailedUrls.size > 0
        && (
          (locPath && allowedFailedUrls.has(locPath))
          || [...allowedFailedUrls].some(p => text.includes(p))
        )
        && /500|Internal Server Error|Loading failed for the <script>|Failed to load resource/i.test(text)
      ) {
        return;
      }
      diagnostics.push(text);
    });
    page.on('response', response => {
      const pathname = new URL(response.url()).pathname;
      if (response.status() === 404 && allowedNotFound.has(pathname)) return;
      if (allowedPagefind503 && response.status() === 503 && pathname === '/pagefind/pagefind.js') return;
      if (allowedFailedUrls && response.status() === 500 && allowedFailedUrls.has(pathname)) return;
      if (response.status() >= 400) diagnostics.push('HTTP ' + response.status() + ' ' + pathname);
    });
    await run(page);
    assert.deepEqual(diagnostics, []);
  } finally {
    await context.close();
  }
}

async function main() {
  const fixtures = await createR2MockFixtures();
  await withServer(async origin => {
    for (const name of selected) {
      // macOS 上 Firefox 除了 Playwright 的临时配置，还会通过系统框架定位用户目录。
      const home = name === 'firefox' && process.platform === 'darwin'
        ? await mkdtemp(join(tmpdir(), 'blog-firefox-')) : null;
      let browser: Browser | undefined;
      try {
        if (home) {
          // 系统代建的用户目录可能带有禁止删除的 ACL。先在空沙盒中准备普通子目录。
          for (const folder of ['Documents', 'Downloads', 'Library/Application Support', 'Library/Caches']) {
            await mkdir(join(home, folder), { mode: 0o700, recursive: true });
          }
        }
        browser = await engines[name].launch(home ? { env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home } } : {});
        const mobile: BrowserContextOptions = { viewport: { width: 320, height: 680 }, colorScheme: 'dark' };
        await verify(browser, origin, fixtures, searchAndEmail, { colorScheme: 'light' });
        await verify(browser, origin, fixtures, searchOfflineRecovery, { colorScheme: 'light', allowedPagefind503: true });
        await verify(browser, origin, fixtures, themePreferences, { colorScheme: 'light' });
        await verify(browser, origin, fixtures, reducedMotionAssertions, { colorScheme: 'light' });
        await verify(browser, origin, fixtures, readArticle, mobile);
        await verify(browser, origin, fixtures, page => codeBlockExperience(page, 'light'), { colorScheme: 'light' });
        await verify(browser, origin, fixtures, page => codeBlockExperience(page, 'dark'), { colorScheme: 'dark' });
        const interceptedScriptUrls = new Set<string>();
        await verify(
          browser,
          origin,
          fixtures,
          page => codeBlockScriptFailure(page, interceptedScriptUrls),
          { colorScheme: 'light', allowedFailedUrls: interceptedScriptUrls },
        );
        await verify(browser, origin, fixtures, responsiveCards, { colorScheme: 'light' });
        await verify(browser, origin, fixtures, shortSections, { viewport: { width: 1280, height: 1820 } });
        await verify(browser, origin, fixtures, async page => {
          await themeViewTransition(page);
          await searchShortcutAndFocusReturn(page);
          await feedbackTransitions(page);
          await standardMotionArticle(page);
        }, { colorScheme: 'light', reducedMotion: 'no-preference', viewport: { width: 1280, height: 1820 } });
        await verify(browser, origin, fixtures, noScript, { ...mobile, javaScriptEnabled: false });
        await verify(browser, origin, fixtures, page => runA11yAudit(page, 'light'), {
          colorScheme: 'light',
          allowedNotFoundPaths: [A11Y_NOT_FOUND_PATH],
        });
        await verify(browser, origin, fixtures, page => runA11yAudit(page, 'dark'), {
          colorScheme: 'dark',
          allowedNotFoundPaths: [A11Y_NOT_FOUND_PATH],
        });
        console.log(name, browser.version(), '主题、搜索、断网恢复、邮箱、断点、代码、R2灯箱、目录、公式、无脚本及亮暗双模无障碍全通过');
      } finally {
        await browser?.close();
        if (home) await rm(home, { recursive: true, force: true });
      }
    }
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
