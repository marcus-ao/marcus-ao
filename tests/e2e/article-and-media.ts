import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from 'playwright';
import sharp from 'sharp';
import { getPublicEnv } from '@/lib/config/env';
import { markdownToHtml } from '../fixtures/compiler';

type ArticleTestWindow = Window & {
  allowCopy?: boolean;
  allowImageCopy?: boolean;
  lastCopy?: string;
  lastImageCopyCount?: number;
  __blobDownloads?: Array<{ download: string; href: string }>;
};

const MATH_ARTICLE = '/blog/optimization-learning-methods-in-deep-learning';
const TUTORIAL_ARTICLE = '/blog/docker-pyspider-web-crawlers';
const KERAS_ARTICLE = '/blog/keras-classical-neural-network-projects';
const SCRAPY_ARTICLE = '/blog/scrapy-primary-information-crawling';
const GRAPH_ARTICLE = '/blog/computational-graphs-backpropagation';
const TRANSFORMER_ARTICLE = '/blog/what-is-transformer-and-how-it-works';
export const E2E_R2_MOCK_IMAGE_KEY = 'media/__e2e__/r2-lightbox.png';

async function expectFocused(locator: Locator) {
  await locator.waitFor();
  const handle = await locator.elementHandle();
  assert.ok(handle, '键盘焦点目标不存在');
  try {
    await locator.page().waitForFunction(el => el === document.activeElement, handle, { timeout: 2000 });
  } catch {
    assert.fail('键盘焦点离开预期位置');
  }
}

function relativeLuminance(channels: number[]) {
  const [r = 0, g = 0, b = 0] = channels.map(channel => channel / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgChannels: number[], bgChannels: number[]) {
  const fg = relativeLuminance(fgChannels);
  const bg = relativeLuminance(bgChannels);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

function parseRgbaChannels(val: string): [number, number, number, number] {
  const m = val.match(/rgba?\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)(?:,\s*(\d+(?:\.\d+)?))?\)/);
  assert.ok(m, '无法解析颜色值: ' + val);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function compositeOver(fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] {
  const a = fg[3];
  return [
    Math.round(fg[0] * a + bg[0] * (1 - a)),
    Math.round(fg[1] * a + bg[1] * (1 - a)),
    Math.round(fg[2] * a + bg[2] * (1 - a)),
  ];
}

/**
 * 同步替换文章 SSR HTML 与 Next.js RSC Flight 文本块中的正文 HTML，
 * 让隔离测试夹具 100% 经过真实生产 React EnhancedMarkdown 水合与事件增强，同时不改动任何公开文章。
 */
function spliceArticleHtmlPayload(rawPageHtml: string, replacementHtml: string): string {
  const propMatch = /\\"htmlContent\\":\\"\$([0-9a-z]+)\\"/.exec(rawPageHtml);
  assert.ok(propMatch?.[1], '未能定位 Next.js htmlContent Flight 引用');
  const chunkId = propMatch[1];

  const flightMarkerRe = new RegExp(
    `(${chunkId}:T)([0-9a-f]+)(,"\\]\\)<\\/script><script>self\\.__next_f\\.push\\(\\[1,")([\\s\\S]*?)("\\]\\)<\\/script>)`,
  );
  const flightMatch = flightMarkerRe.exec(rawPageHtml);
  assert.ok(flightMatch, '未能定位 Next.js htmlContent Flight 文本载荷');

  const encodedNext = JSON.stringify(replacementHtml)
    .slice(1, -1)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e');
  const nextHexLen = Buffer.byteLength(replacementHtml, 'utf8').toString(16);

  // 1) 同步替换 SSR DOM 中的 markdown-body 内容（精确匹配 ArticlePageShell 中紧随其后的相邻文章导航或 </article> 边界）。
  const bodyOpen = '<div data-slot="markdown-body" class="markdown-body">';
  const bodyStart = rawPageHtml.indexOf(bodyOpen);
  assert.ok(bodyStart >= 0, '未能定位 SSR markdown-body 容器');
  const contentStart = bodyStart + bodyOpen.length;
  const navEnd = rawPageHtml.indexOf('</div><nav class="mt-12', contentStart);
  const articleEnd = rawPageHtml.indexOf('</div></article>', contentStart);
  const closePos = navEnd >= 0 ? navEnd : articleEnd;
  assert.ok(closePos > contentStart, '未能定位 SSR markdown-body 结束边界');

  const withSsrReplaced =
    rawPageHtml.slice(0, contentStart)
    + replacementHtml
    + rawPageHtml.slice(closePos);

  return withSsrReplaced.replace(
    flightMarkerRe,
    (_m, p1: string, _oldHex: string, p3: string, _oldBody: string, p5: string) =>
      `${p1}${nextHexLen}${p3}${encodedNext}${p5}`,
  );
}

// 渐变背景无法直接从 background-color 读出。隐藏文字后在实际字框中心采样。
async function checkTextContrast(label: Locator, note = '正文控件文字') {
  const color = await label.evaluate(el => getComputedStyle(el).color);
  const rgb = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
  assert.ok(rgb, `${note}需要不透明的文字颜色`);
  const image = await label.screenshot({ style: '.markdown-body * { -webkit-text-fill-color: transparent !important; }' });
  const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const center = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
  const ratio = contrastRatio(rgb.slice(1).map(Number), [...data.subarray(center, center + 3)]);
  assert.ok(ratio >= 4.5, `${note}对比度不足 ${ratio.toFixed(2)}`);
  return ratio;
}

/** 验证代码块基础交互、本地与 R2 跨域灯箱、移动目录与宽公式键盘滚动。 */
export async function readArticle(page: Page) {
  const { assetCdnOrigin } = getPublicEnv();
  await page.goto(TUTORIAL_ARTICLE);
  // Docker 文章的 22 行代码在窄屏软换行后超出 30 视觉行会自动折叠，先验证基础复制/高亮并保留剪贴板基准供后续灯箱隔离断言复用。
  const block = page.locator('.code-block.is-ready:not(.is-compact)').first();
  const wrap = block.locator('.code-block-wrap-button');
  const pre = block.locator('pre');
  await block.waitFor();
  assert.ok(await block.evaluate(el => el.classList.contains('has-line-numbers')), '4 行及以上教学代码应启用 CSS 行号');
  const tokenColors = await pre.evaluate(el => new Set(
    [...el.querySelectorAll<HTMLElement>('code span[style*="--shiki-light"]')].map(span => getComputedStyle(span).color),
  ).size);
  assert.ok(tokenColors >= 3, 'Shiki 语法高亮颜色层级不足: ' + tokenColors);
  // 窄屏教学代码默认开启软换行，可手动切回横滚再切回。
  assert.equal(await wrap.getAttribute('aria-pressed'), 'true');
  await wrap.click();
  assert.equal(await wrap.getAttribute('aria-pressed'), 'false');
  assert.ok(!await block.evaluate(el => el.classList.contains('is-wrapped')));
  await wrap.click();
  assert.equal(await wrap.getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = true; });
  await block.locator('.code-block-copy-button').click();
  await block.locator('.is-copied').waitFor();
  assert.ok(await pre.evaluate(el => (window as ArticleTestWindow).lastCopy === el.textContent), '代码复制丢失字符');

  // 本地图灯箱：双指平移、旋转还原、复制图失败隔离、复制链接、断图降级与焦点归还。
  const link = page.locator('.zoomable-image').first();
  await link.focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('dialog.image-lightbox[open]');
  await dialog.locator('img').evaluate(img => (img as HTMLImageElement).decode());
  await expectFocused(dialog.getByRole('button', { name: '关闭' }));
  // 两指保持间距向右移动。双指平移不改变原始比例。
  await dialog.locator('.image-lightbox-stage').evaluate(stage => {
    const events: [string, number, number][] = [
      ['down', 1, 100], ['down', 2, 180], ['move', 1, 120], ['move', 2, 200], ['up', 1, 120], ['up', 2, 200],
    ];
    for (const [type, pointerId, clientX] of events) {
      stage.dispatchEvent(new PointerEvent('pointer' + type, { pointerType: 'touch', pointerId, clientX, clientY: 120 }));
    }
  });
  const zoomOutBtn = dialog.getByRole('button', { name: '缩小', exact: true });
  const zoomInBtn = dialog.getByRole('button', { name: '放大', exact: true });
  const rotateBtn = dialog.getByRole('button', { name: '顺时针旋转 90°', exact: true });
  const resetBtn = dialog.getByRole('button', { name: '还原视图', exact: true });

  assert.equal(await zoomOutBtn.getAttribute('title'), 'Zoom out');
  assert.equal(await zoomInBtn.getAttribute('title'), 'Zoom in');
  assert.equal(await rotateBtn.getAttribute('title'), 'Rotate 90° clockwise');
  assert.equal(await resetBtn.getAttribute('title'), 'Reset view');
  assert.equal(await page.locator('[data-slot="scroll-to-top"]').getAttribute('title'), 'Back to top');

  assert.equal(await dialog.getByRole('status').textContent(), '100% · 0°');
  assert.ok(await resetBtn.isDisabled(), '初始适配视图下应禁用还原视图按钮');
  assert.ok(!await zoomOutBtn.isDisabled(), '100% 状态下应允许继续缩小');

  // 验证 100% -> 75% -> 50% -> 25% 下限禁用，再逐步回升至 100% 并自动禁用还原视图。
  await zoomOutBtn.click();
  assert.equal(await dialog.getByRole('status').textContent(), '75% · 0°');
  assert.ok(!await resetBtn.isDisabled(), '缩放偏离初始视图后应启用还原视图按钮');
  await zoomOutBtn.click();
  assert.equal(await dialog.getByRole('status').textContent(), '50% · 0°');
  await zoomOutBtn.click();
  assert.equal(await dialog.getByRole('status').textContent(), '25% · 0°');
  assert.ok(await zoomOutBtn.isDisabled(), '到达 25% 下限后应禁用缩小按钮');
  await zoomInBtn.click();
  assert.equal(await dialog.getByRole('status').textContent(), '50% · 0°');
  await resetBtn.click();
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 0°');
  assert.ok(await resetBtn.isDisabled(), '点击还原视图后应重新禁用还原按钮');

  // 验证旋转 90° + 放大 + 单击图片回到 100% 但保留 90°，再点还原视图同时复原角度与比例。
  await rotateBtn.click();
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 90°');
  await zoomInBtn.click();
  assert.equal(await dialog.getByRole('status').textContent(), '150% · 90°');
  await dialog.locator('.image-lightbox-img').click();
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 90°');
  await resetBtn.click();
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 0°');
  await dialog.getByRole('button', { name: '复制图片', exact: true }).click();
  await dialog.getByText('复制失败', { exact: true }).waitFor();
  assert.equal(
    await dialog.getByRole('button', { name: '复制图片', exact: true }).getAttribute('data-feedback-state'),
    'failed',
  );
  assert.ok(await pre.evaluate(el => (window as ArticleTestWindow).lastCopy === el.textContent), '不支持写图时不应改写链接');
  await dialog.getByRole('button', { name: '复制图片链接' }).click();
  await dialog.getByText('已复制链接', { exact: true }).waitFor();
  assert.equal(
    await dialog.getByRole('button', { name: '复制图片链接' }).getAttribute('data-feedback-state'),
    'success',
  );
  assert.ok(await link.evaluate(el => (window as ArticleTestWindow).lastCopy === (el as HTMLAnchorElement).href));
  await dialog.locator('img').dispatchEvent('error');
  await page.setViewportSize({ width: 360, height: 680 });
  await dialog.getByText('图片无法加载', { exact: true }).waitFor();
  assert.ok(await dialog.getByRole('button', { name: '复制图片', exact: true }).isDisabled());
  await page.keyboard.press('Escape');
  await expectFocused(link);

  // R2 Mock 跨域图灯箱：验证 crossOrigin=anonymous、Canvas 复制图片、复制链接与 CORS Blob 下载。
  const mockR2Url = `${assetCdnOrigin}/${E2E_R2_MOCK_IMAGE_KEY}`;
  const originalHref = await link.evaluate((el, r2Url) => {
    const anchor = el as HTMLAnchorElement;
    const prev = anchor.href;
    anchor.href = r2Url;
    const win = window as ArticleTestWindow;
    win.allowImageCopy = true;
    win.lastImageCopyCount = 0;
    win.__blobDownloads = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.href.startsWith('blob:')) {
        win.__blobDownloads?.push({ download: this.download, href: this.href });
        return;
      }
      return origClick.call(this);
    };
    return prev;
  }, mockR2Url);

  await link.click();
  await dialog.locator('img').evaluate(img => (img as HTMLImageElement).decode());
  assert.equal(await dialog.locator('img').getAttribute('crossorigin'), 'anonymous');
  assert.ok(await dialog.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth === 64));
  await dialog.getByRole('button', { name: '顺时针旋转 90°', exact: true }).click();
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 90°');
  await dialog.getByRole('button', { name: '还原视图', exact: true }).click();
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 0°');
  await dialog.getByRole('button', { name: '复制图片', exact: true }).click();
  await dialog.getByText('已复制图片', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => (window as ArticleTestWindow).lastImageCopyCount), 1);
  await dialog.getByRole('button', { name: '复制图片链接', exact: true }).click();
  await dialog.getByText('已复制链接', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => (window as ArticleTestWindow).lastCopy), mockR2Url);
  // 跨域下载走 button -> fetch(mode: cors) -> Blob ObjectURL，避免触发无视 download 属性的跳转。
  await dialog.getByRole('button', { name: '下载图片', exact: true }).click();
  await page.waitForFunction(() => ((window as ArticleTestWindow).__blobDownloads?.length ?? 0) === 1);
  const downloads = await page.evaluate(() => (window as ArticleTestWindow).__blobDownloads ?? []);
  assert.equal(downloads[0]?.download, 'r2-lightbox.png');
  assert.ok(downloads[0]?.href.startsWith('blob:'));
  await page.keyboard.press('Escape');
  await expectFocused(link);
  await link.evaluate((el, prev) => {
    (el as HTMLAnchorElement).href = prev;
    (window as ArticleTestWindow).allowImageCopy = false;
  }, originalHref);
  await page.setViewportSize({ width: 320, height: 680 });

  const toc = page.locator('[data-slot="toc-mobile"]');
  // 验证移动端目录位于文章标题/元信息/标签之后、正文之前。
  const mobileOrderOk = await page.evaluate(() => {
    const header = document.querySelector('[data-slot="article-header"]')?.getBoundingClientRect();
    const mobileToc = document.querySelector('[data-slot="toc-mobile"]')?.getBoundingClientRect();
    const body = document.querySelector('[data-slot="markdown-body"]')?.getBoundingClientRect();
    return Boolean(header && mobileToc && body && mobileToc.top >= header.bottom - 1 && body.top >= mobileToc.bottom - 1);
  });
  assert.ok(mobileOrderOk, '移动端目录应位于文章页头下方、正文上方');
  await toc.locator('summary').click();
  const destination = toc.locator('a').nth(2);
  const id = await destination.evaluate(a => decodeURIComponent((a as HTMLAnchorElement).hash.slice(1)));
  await destination.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    targetId => document.activeElement?.id === targetId && decodeURIComponent(location.hash.slice(1)) === targetId,
    id,
  );
  assert.ok(!await toc.evaluate(el => (el as HTMLDetailsElement).open));
  const progressBar = page.locator('[data-slot="reading-progress"] > div');
  await page.waitForFunction(() => {
    const bar = document.querySelector<HTMLElement>('[data-slot="reading-progress"] > div');
    return Boolean(bar && bar.getBoundingClientRect().width > 10);
  });
  assert.equal(await progressBar.evaluate(el => getComputedStyle(el).scale), 'none');
  const backToTop = page.locator('[data-slot="scroll-to-top"]');
  await page.waitForFunction(() => document.querySelector('[data-slot="scroll-to-top"]')?.getAttribute('data-visible') === 'false');
  await page.evaluate(() => window.scrollBy({ top: -80, behavior: 'instant' }));
  await page.waitForFunction(() => document.querySelector('[data-slot="scroll-to-top"]')?.getAttribute('data-visible') === 'true');
  await page.evaluate(() => window.scrollBy({ top: 80, behavior: 'instant' }));
  await page.waitForFunction(() => document.querySelector('[data-slot="scroll-to-top"]')?.getAttribute('data-visible') === 'false');
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  await page.waitForFunction(() => document.querySelector('[data-slot="scroll-to-top"]')?.getAttribute('data-visible') === 'true');
  await page.waitForFunction(() => {
    const bar = document.querySelector<HTMLElement>('[data-slot="reading-progress"] > div');
    return Boolean(bar && Math.abs(bar.getBoundingClientRect().width - window.innerWidth) < 2);
  });
  const bottomOverlap = await page.evaluate(() => {
    const article = document.querySelector('[data-slot="article-content"]')?.getBoundingClientRect();
    const button = document.querySelector('[data-slot="scroll-to-top"]')?.getBoundingClientRect();
    if (!article || !button) return Number.POSITIVE_INFINITY;
    return article.bottom - button.top;
  });
  assert.ok(bottomOverlap <= 0, '页底返回顶部按钮与正文重叠 ' + bottomOverlap.toFixed(1) + 'px');
  await backToTop.click();
  await expectFocused(page.locator('main'));
  await page.waitForFunction(() => !location.hash && scrollY === 0);
  await page.waitForFunction(() => document.querySelector('[data-slot="scroll-to-top"]')?.getAttribute('data-visible') === 'false');

  await page.goto(MATH_ARTICLE);
  await page.locator('.zoomable-image').first().waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForFunction(() => {
    const blocks = [...document.querySelectorAll<HTMLElement>('.katex-display')];
    return blocks.some(el => el.scrollWidth > el.clientWidth)
      && blocks.every(el => (el.tabIndex === 0) === (el.scrollWidth > el.clientWidth));
  });
  const wide = page.locator('.katex-display[tabindex="0"]').first();
  assert.equal(await wide.getAttribute('role'), 'region');
  assert.ok(await wide.getAttribute('aria-label'));
  await wide.focus();
  await expectFocused(wide);
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => (document.activeElement?.scrollLeft ?? 0) > 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

/** 验证列表卡片全断点宽度契约、导航进入公式页、桌面 sticky 目录与后退恢复。 */
export async function responsiveCards(page: Page) {
  await page.goto('/blog');
  await page.locator('[data-slot="theme-toggle"]').waitFor();
  const link = page.locator('main a[data-slot="post-card"][href="' + MATH_ARTICLE + '"]');
  const image = link.locator('[data-slot="post-image-frame"]');
  for (const width of [320, 479, 480, 481, 767, 768, 769, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const expected = width <= 480 ? 200 : width <= 768 ? 140 : 180;
    assert.equal(await image.evaluate(el => el.getBoundingClientRect().width), expected, '卡片断点 ' + width);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await link.focus();
  await link.hover();
  assert.deepEqual(await link.evaluate(el => {
    const img = el.querySelector('img');
    return [getComputedStyle(el).translate, img ? getComputedStyle(img).scale : ''];
  }), ['none', 'none'], '减弱动效时卡片仍在移动');
  await page.keyboard.press('Enter');
  await page.waitForURL(url => url.pathname === MATH_ARTICLE);
  const formula = page.locator('.katex').first();
  await formula.waitFor();
  assert.match(await formula.evaluate(el => getComputedStyle(el).fontFamily), /KaTeX/);
  await page.evaluate(() => scrollTo({ top: 1500, behavior: 'instant' }));
  await page.waitForFunction(() => {
    const menu = document.querySelector('[data-slot="toc-desktop"]');
    return Boolean(menu && Math.abs(menu.getBoundingClientRect().top - parseFloat(getComputedStyle(menu).top)) < 2);
  });
  await page.waitForFunction(() => document.querySelector('[data-slot="scroll-to-top"]')?.getAttribute('data-visible') === 'true');
  await page.waitForFunction(() => {
    const bar = document.querySelector<HTMLElement>('[data-slot="reading-progress"] > div');
    return Boolean(bar && bar.getBoundingClientRect().width > 10);
  });
  await page.goBack();
  await image.waitFor();
  assert.equal(await image.evaluate(el => el.getBoundingClientRect().width), 180);

  // Share 列表仅有少量条目时，常见笔记本桌面视口应一屏完整呈现页脚文案，无需额外滚动。
  await page.setViewportSize({ width: 1280, height: 772 });
  await page.goto('/share', { waitUntil: 'networkidle' });
  await page.locator('footer p').waitFor();
  const shareFitsOneScreen = await page.evaluate(() => {
    const footerP = document.querySelector('footer p')?.getBoundingClientRect();
    return Boolean(
      footerP
      && document.documentElement.scrollHeight <= window.innerHeight
      && footerP.bottom <= window.innerHeight,
    );
  });
  assert.ok(shareFitsOneScreen, 'Share 页面在 1280×772 视口中未能一屏完整展示页脚文案');

  // 标签详情页外壳文案与语言应与 Blog/Share/Tags 保持统一英文。
  await page.goto('/tags/NLP', { waitUntil: 'networkidle' });
  await page.locator('footer p').waitFor();
  assert.equal(await page.locator('main a[href="/tags"]').textContent(), 'All tags');
  assert.equal(await page.locator('footer p').textContent(), 'Filtered notes, same thread of curiosity.');
  assert.equal(await page.locator('[data-slot="scroll-to-top"]').getAttribute('aria-label'), 'Back to the top');
  assert.equal(await page.locator('main').getAttribute('lang'), 'en-US');

  // 验证列表滚动位记忆与顶栏智能返回（含连续翻篇保留初位、重复点当前栏目回顶、跨栏切入回顶、搜索直达回顶与浏览器后退恢复）。
  await page.setViewportSize({ width: 1280, height: 772 });
  await page.goto('/blog');
  await page.locator('main a[data-slot="post-card"]').first().waitFor();
  const targetCard = page.locator('main a[data-slot="post-card"][href="/blog/scrapy-primary-information-crawling"]');
  await page.evaluate(() => window.scrollTo({ top: 820, behavior: 'instant' }));
  await page.waitForFunction(() => Math.abs(window.scrollY - 820) <= 2);
  const leftBlogY = await page.evaluate(() => Math.round(window.scrollY));
  await targetCard.click();
  await page.waitForURL(url => url.pathname === '/blog/scrapy-primary-information-crawling');
  await page.locator('[data-slot="markdown-body"]').waitFor();

  // 1) 标准返回：文章页点顶栏 Blog，精确回到离开时的滚动位且不退回顶部。
  const navBlog = page.locator('header nav a[href="/blog"]');
  const navHome = page.locator('header nav a[href="/"]');
  await navBlog.click();
  await page.waitForURL(url => url.pathname === '/blog');
  await page.waitForFunction(expected => Math.abs(window.scrollY - expected) <= 4, leftBlogY);

  // 2) 连续翻篇：从原位置进文章 A -> 点下一篇进文章 B -> 点顶栏 Blog，仍回最初离开列表的位置。
  await targetCard.click();
  await page.waitForURL(url => url.pathname === '/blog/scrapy-primary-information-crawling');
  const nextArticle = page.locator('nav[aria-label="相邻文章"] a').last();
  const nextHref = await nextArticle.getAttribute('href');
  assert.ok(nextHref && nextHref.startsWith('/blog/'));
  await nextArticle.click();
  await page.waitForURL(url => url.pathname === nextHref);
  await page.locator('[data-slot="markdown-body"]').waitFor();
  await navBlog.click();
  await page.waitForURL(url => url.pathname === '/blog');
  await page.waitForFunction(expected => Math.abs(window.scrollY - expected) <= 4, leftBlogY);

  // 3) 已在当前列表页再次点顶栏 Blog：回到顶部。
  await navBlog.click();
  await page.waitForFunction(() => window.scrollY === 0);

  // 4) 跨栏/首页切入与搜索直达文章：回到顶部而非串用旧位置。
  await page.evaluate(() => window.scrollTo({ top: 760, behavior: 'instant' }));
  await targetCard.click();
  await page.waitForURL(url => url.pathname === '/blog/scrapy-primary-information-crawling');
  await navHome.click();
  await page.waitForURL(url => url.pathname === '/');
  await navBlog.click();
  await page.waitForURL(url => url.pathname === '/blog');
  await page.waitForFunction(() => window.scrollY === 0);

  // 5) 浏览器原生后退（popstate）恢复滚动位。
  await page.evaluate(() => window.scrollTo({ top: 780, behavior: 'instant' }));
  const beforeBackY = await page.evaluate(() => Math.round(window.scrollY));
  await targetCard.click();
  await page.waitForURL(url => url.pathname === '/blog/scrapy-primary-information-crawling');
  await page.goBack();
  await page.waitForURL(url => url.pathname === '/blog');
  await page.waitForFunction(expected => Math.abs(window.scrollY - expected) <= 4, beforeBackY);
}

/** 验证文章短小节深链接、hashchange 与桌面目录高亮状态机。 */
export async function shortSections(page: Page) {
  // 先完成取样页的预取，再用同一路径和查询参数发起全页导航。
  await page.goto(GRAPH_ARTICLE, { waitUntil: 'networkidle' });
  await page.locator('[data-slot="toc-desktop"] a[aria-current="location"]').waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const headings = await page.locator('[data-slot="toc-desktop"] a').evaluateAll(links =>
    links.slice(-2).map(link => decodeURIComponent((link as HTMLAnchorElement).hash.slice(1))));
  const [previous = '', last = ''] = headings;
  assert.ok(previous && last, '目录至少需要两个小节');
  const expectActive = async (id: string) => {
    await page.waitForFunction(targetId => {
      const active = document.querySelector<HTMLAnchorElement>('[data-slot="toc-desktop"] a[aria-current="location"]');
      return decodeURIComponent(active?.hash.slice(1) ?? '') === targetId;
    }, id);
  };
  await page.goto(GRAPH_ARTICLE + '?from=test#' + encodeURIComponent(previous));
  await page.waitForFunction(targetId => document.activeElement?.id === targetId, previous);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForFunction(() => innerHeight + scrollY >= document.documentElement.scrollHeight - 2);
  // 让滚动通知和尺寸观察器均有机会更新，避免只验证跳转的第一帧。
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  await expectActive(previous);
  await page.locator('[data-slot="toc-desktop"] a').last().click();
  await expectActive(last);
  await page.goBack();
  await expectActive(previous);
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(targetId => document.activeElement?.id === targetId && scrollY === 0, previous);
  await page.waitForFunction(() => document.querySelector('[data-slot="toc-desktop"] a')?.hasAttribute('aria-current'));
  // 纯 hashchange（非 popstate）仍应正常触发定位与目录高亮。
  await page.evaluate(id => { location.hash = '#' + encodeURIComponent(id); }, last);
  await expectActive(last);
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(() => scrollY === 0 && document.querySelector('[data-slot="toc-desktop"] a')?.hasAttribute('aria-current'));
  await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  await expectActive(last);
  await page.locator('[data-slot="markdown-body"] :is(h2, h3, h4, h5, h6)').evaluateAll(list =>
    list.forEach(heading => { (heading as HTMLElement).hidden = true; }));
  await expectActive('');
}

/** 验证默认动效下平滑目录跳转稳定高亮与灯箱触控板滚轮/ctrlKey 捏合平滑缩放。 */
export async function standardMotionArticle(page: Page) {
  await page.goto(GRAPH_ARTICLE, { waitUntil: 'networkidle' });
  await page.locator('[data-slot="toc-desktop"] a[aria-current="location"]').waitFor();
  const links = page.locator('[data-slot="toc-desktop"] a');
  const previous = links.nth((await links.count()) - 2);
  const previousId = await previous.evaluate(a => decodeURIComponent((a as HTMLAnchorElement).hash.slice(1)));
  await previous.click();
  await page.waitForFunction(() => innerHeight + Math.ceil(scrollY) >= document.documentElement.scrollHeight - 2);
  await page.waitForTimeout(300);
  assert.equal(
    await page.locator('[data-slot="toc-desktop"] a[aria-current="location"]').evaluate(a => decodeURIComponent((a as HTMLAnchorElement).hash.slice(1))),
    previousId,
  );

  // 验证灯箱触控板小幅滚轮和 ctrlKey 捏合按幅度平滑缩放。
  const zoomLink = page.locator('.zoomable-image').first();
  await zoomLink.click();
  const dialog = page.locator('dialog.image-lightbox[open]');
  await dialog.locator('img').evaluate(img => (img as HTMLImageElement).decode());
  const stage = dialog.locator('.image-lightbox-stage');
  await stage.evaluate(el => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, ctrlKey: true, cancelable: true, bubbles: true }));
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -8, cancelable: true, bubbles: true }));
  });
  const status = await dialog.getByRole('status').textContent();
  assert.equal(status, '112% · 0°');
  await page.keyboard.press('Escape');
  await expectFocused(zoomLink);
  assert.equal(await page.locator('dialog[open], [role="dialog"]').count(), 0);
}

/** 验证禁用脚本（javaScriptEnabled: false）时代码完整展开、不留空操作栏、目录可见与公式字体生效。 */
export async function noScript(page: Page) {
  await page.goto(GRAPH_ARTICLE);
  const longPre = page.locator('.is-long pre').first();
  assert.ok(await longPre.evaluate(el => (el.textContent?.length ?? 0) > 0 && el.clientHeight + 1 >= el.scrollHeight),
    '停用脚本后长代码不完整');
  assert.equal(await page.locator('.code-block button:visible').count(), 0);
  assert.equal(await page.locator('.code-block-footer:visible').count(), 0);

  await page.goto(TUTORIAL_ARTICLE);
  assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), '#ffffff');
  assert.equal(await page.locator('.code-block button:visible').count(), 0);
  // 窄屏紧凑条在禁用脚本时连语言标签也隐藏，不应保留空操作列。
  assert.equal(await page.locator('.code-block.is-compact .code-block-header.is-compact-bar:visible').count(), 0);
  assert.ok(await page.locator('[data-slot="toc-mobile"] a').count() > 0);
  await page.goto(MATH_ARTICLE);
  assert.match(await page.locator('.katex').first().evaluate(el => getComputedStyle(el).fontFamily), /KaTeX/);
}

/** 独立验证亮/暗双模下的代码块桌面与移动阅读体验、几何悬挂缩进、紧凑命令横滚、对比度及隔离特殊语法。 */
export async function codeBlockExperience(page: Page, theme: 'light' | 'dark') {
  const waitTheme = () => page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme);

  // 1) 桌面 1280px：Keras 与 Docker 均 <= 30 行，全部完整展开不折叠；紧凑条双列不遮挡且复制与独立预期一致。
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(KERAS_ARTICLE);
  await waitTheme();
  await page.locator('.code-block.is-ready').first().waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  assert.equal(await page.locator('.code-block.is-collapsible').count(), 0, `${theme} 桌面端 Keras 不应触发默认折叠`);
  assert.equal(await page.locator('.code-block-line-count').count(), 0, '顶栏不应再显示重复行数');

  await page.goto(TUTORIAL_ARTICLE);
  await waitTheme();
  await page.locator('.code-block.is-ready').first().waitFor();
  assert.equal(await page.locator('.code-block.is-collapsible').count(), 0, `${theme} 桌面端 Docker 22 行块不应折叠`);
  const dockerCompact = page.locator('.code-block.is-compact').nth(2);
  const dockerCopyBtn = dockerCompact.locator('.code-block-copy-button');
  const expectedDockerCmd = 'docker run -it -p 5000:5000 --name pyspider binux/pyspider\n# 创建的容器名可自定义，符合规范即可\n';
  const expectedPalette = theme === 'light'
    ? {
        tintBg: 'rgb(239, 237, 251)',
        tintFg: 'rgb(70, 56, 148)',
        okBg: 'rgb(230, 244, 236)',
        okFg: 'rgb(20, 92, 64)',
        okBd: 'rgb(190, 223, 204)',
        errBg: 'rgb(252, 235, 236)',
        errFg: 'rgb(166, 30, 40)',
        errBd: 'rgb(243, 193, 197)',
      }
    : {
        tintBg: 'rgb(38, 35, 58)',
        tintFg: 'rgb(209, 201, 250)',
        okBg: 'rgb(22, 49, 38)',
        okFg: 'rgb(140, 224, 188)',
        okBd: 'rgb(40, 86, 67)',
        errBg: 'rgb(57, 28, 32)',
        errFg: 'rgb(247, 166, 172)',
        errBd: 'rgb(95, 45, 52)',
      };
  assert.equal((await dockerCopyBtn.textContent() ?? '').trim(), '', '复制按钮应为纯图标，不渲染可见文本');
  assert.equal(await dockerCopyBtn.getAttribute('title'), 'Copy', '全站小组件悬浮提示应统一为英文 Copy');
  await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = false; });
  await dockerCopyBtn.click();
  await dockerCompact.locator('.code-block-copy-button.is-failed').waitFor();
  assert.equal(await dockerCopyBtn.getAttribute('title'), 'Copy failed');
  assert.equal(await dockerCopyBtn.getAttribute('data-feedback-state'), 'failed');
  await page.waitForFunction(pal => {
    const btn = document.querySelectorAll<HTMLElement>('.code-block.is-compact')[2]?.querySelector<HTMLElement>('.code-block-copy-button');
    if (!btn) return false;
    const cs = getComputedStyle(btn);
    return cs.backgroundColor === pal.errBg && cs.color === pal.errFg && cs.borderTopColor === pal.errBd;
  }, expectedPalette);
  assert.ok((await dockerCompact.locator('[role="status"]').textContent() ?? '').length > 0, '复制失败应触发 live status');
  await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = true; });
  await dockerCopyBtn.click();
  await dockerCompact.locator('.code-block-copy-button.is-copied').waitFor();
  assert.equal((await dockerCopyBtn.textContent() ?? '').trim(), '', '复制成功后仍只展示勾图标，不渲染文本');
  assert.equal(await dockerCopyBtn.getAttribute('title'), 'Copied');
  assert.equal(await dockerCopyBtn.getAttribute('data-feedback-state'), 'success');
  await page.waitForFunction(pal => {
    const btn = document.querySelectorAll<HTMLElement>('.code-block.is-compact')[2]?.querySelector<HTMLElement>('.code-block-copy-button');
    if (!btn) return false;
    const cs = getComputedStyle(btn);
    return cs.backgroundColor === pal.okBg && cs.color === pal.okFg && cs.borderTopColor === pal.okBd;
  }, expectedPalette);
  assert.equal(await page.evaluate(() => (window as ArticleTestWindow).lastCopy), expectedDockerCmd, '紧凑命令复制与独立预期源码不一致');

  // 同步校验主页 EmailButton（FeedbackButton 柔雾浅紫主态 + 柔雾松绿成功态 + 扎实字重 >= 600）与亮/暗主题完全联动。
  await page.goto('/');
  await waitTheme();
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  const emailCopy = page.locator('[data-slot="email-copy-button"]');
  await emailCopy.waitFor();
  await page.waitForFunction(pal => {
    const btn = document.querySelector<HTMLElement>('[data-slot="email-copy-button"]');
    if (!btn) return false;
    const cs = getComputedStyle(btn);
    return cs.backgroundColor === pal.tintBg && cs.color === pal.tintFg && Number(cs.fontWeight) >= 600;
  }, expectedPalette);
  await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = true; });
  await emailCopy.click();
  await page.locator('[data-slot="email-copy-button"][data-feedback-state="success"]').waitFor();
  await page.waitForFunction(pal => {
    const btn = document.querySelector<HTMLElement>('[data-slot="email-copy-button"]');
    if (!btn) return false;
    const cs = getComputedStyle(btn);
    const idleIcon = btn.querySelector<SVGElement>('[data-icon="idle"]');
    const okIcon = btn.querySelector<SVGElement>('[data-icon="success"]');
    const track = btn.querySelector<HTMLElement>('.feedback-content-track');
    return cs.backgroundColor === pal.okBg
      && cs.color === pal.okFg
      && cs.borderTopColor === pal.okBd
      && Number(cs.fontWeight) >= 600
      && Boolean(idleIcon && okIcon && track)
      && track!.getAnimations().length === 0
      && getComputedStyle(idleIcon!).opacity === '0'
      && getComputedStyle(okIcon!).opacity === '1';
  }, expectedPalette);
  await page.keyboard.press('Escape');

  // 2) 桌面 1280px 长代码（Transformer 211 行）：折叠无嵌套纵滚、键盘上下键交给页面而非内滚 pre、亮暗悬停对比度、宽行号对齐与展开收起。
  await page.goto(TRANSFORMER_ARTICLE);
  await waitTheme();
  // 验证加粗链接保留下划线、正确继承链接色、悬停荧光笔生效；开篇导语 Callout 上下留白对称；参考文献彻底无下划线。
  const boldLink = page.locator('[data-slot="markdown-body"] a[href*="arxiv.org/abs/1706.03762"]').first();
  const boldLinkColorCheck = await boldLink.evaluate(link => {
    const strong = link.querySelector<HTMLElement>('strong');
    const body = document.querySelector<HTMLElement>('[data-slot="markdown-body"]');
    if (!strong || !body) return null;
    const linkCs = getComputedStyle(link);
    return {
      linkColor: linkCs.color,
      strongColor: getComputedStyle(strong).color,
      bodyColor: getComputedStyle(body).color,
      decorationLine: linkCs.textDecorationLine,
      restBgSize: linkCs.backgroundSize,
      strongWeight: getComputedStyle(strong).fontWeight,
    };
  });
  assert.ok(boldLinkColorCheck, '未找到 Transformer 中的加粗论文链接');
  assert.equal(boldLinkColorCheck.decorationLine, 'underline', '正文行内链接应保留细下划线');
  assert.equal(boldLinkColorCheck.strongColor, boldLinkColorCheck.linkColor, '加粗链接内的 strong 应继承链接色');
  assert.notEqual(boldLinkColorCheck.strongColor, boldLinkColorCheck.bodyColor, '加粗链接色不应与普通正文黑色一致');
  assert.match(boldLinkColorCheck.restBgSize, /(?:^|\s)0(?:%|px)(?:$|\s)/, '常态行内链接底部荧光笔高度应为 0: ' + boldLinkColorCheck.restBgSize);
  await boldLink.hover();
  const hoverLinkAudit = await boldLink.evaluate(link => {
    const strong = link.querySelector<HTMLElement>('strong');
    return {
      bgSize: getComputedStyle(link).backgroundSize,
      strongWeight: strong ? getComputedStyle(strong).fontWeight : '',
    };
  });
  assert.notEqual(hoverLinkAudit.bgSize, boldLinkColorCheck.restBgSize, '悬停行内链接应展开底部荧光笔底色');
  assert.equal(hoverLinkAudit.strongWeight, boldLinkColorCheck.strongWeight, '悬停行内链接不应引起字重变化');

  // 验证 Transformer 开篇导语 Callout 末段下边距归零、上下视觉留白对称。
  const calloutSymmetry = await page.evaluate(() => {
    const box = document.querySelector<HTMLElement>('.callout[data-callout-lead="true"]');
    const lastP = box?.querySelector<HTMLElement>('.callout-content p:last-child');
    if (!box || !lastP) return null;
    const boxRect = box.getBoundingClientRect();
    const pRect = lastP.getBoundingClientRect();
    return {
      lastPMarginBottom: parseFloat(getComputedStyle(lastP).marginBottom),
      topGap: pRect.top - boxRect.top,
      bottomGap: boxRect.bottom - pRect.bottom,
    };
  });
  assert.ok(calloutSymmetry, '未找到 Transformer 开篇导语 Callout');
  assert.equal(calloutSymmetry.lastPMarginBottom, 0, 'Callout 末段 margin-bottom 应为 0，不能被通用段落规则覆盖');
  assert.ok(
    Math.abs(calloutSymmetry.topGap - calloutSymmetry.bottomGap) <= 2,
    `Callout 上下留白不对称: top=${calloutSymmetry.topGap.toFixed(1)}px, bottom=${calloutSymmetry.bottomGap.toFixed(1)}px`,
  );

  // 验证文末参考文献列表真实计算样式（常态/悬停/键盘聚焦均彻底无下划线，保留行分隔线）与几何尺寸。
  const firstRefLink = page.locator('a.content-link--reference').first();
  const refAudit = await page.evaluate(() => {
    const list = document.querySelector<HTMLUListElement>('ul.content-reference-list');
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a.content-link--reference')];
    const attachment = document.querySelector<HTMLAnchorElement>('a.content-link--attachment');
    if (!list || !links.length) return null;
    const listCs = getComputedStyle(list);
    const first = links[0]!;
    const last = links[links.length - 1]!;
    const title = first.querySelector<HTMLElement>('.content-link-title')!;
    const source = first.querySelector<HTMLElement>('.content-link-source')!;
    return {
      count: links.length,
      listStyleType: listCs.listStyleType,
      listPaddingLeft: parseFloat(listCs.paddingLeft),
      firstItemMarginBottom: parseFloat(getComputedStyle(first.parentElement!).marginBottom),
      firstItemDividerWidth: parseFloat(getComputedStyle(first.parentElement!).borderBottomWidth),
      rowMinHeight: parseFloat(getComputedStyle(first).minHeight),
      rowHeight: first.getBoundingClientRect().height,
      totalSpan: last.getBoundingClientRect().bottom - first.getBoundingClientRect().top,
      restLinkDecoration: getComputedStyle(first).textDecorationLine,
      restTitleDecoration: getComputedStyle(title).textDecorationLine,
      titleFontSize: parseFloat(getComputedStyle(title).fontSize),
      sourceFontSize: parseFloat(getComputedStyle(source).fontSize),
      sources: links.map(a => a.querySelector('.content-link-source')?.textContent ?? ''),
      attachmentHref: attachment?.getAttribute('href') ?? '',
      attachmentFileType: attachment?.getAttribute('data-file-type') ?? null,
    };
  });
  assert.ok(refAudit, '未找到 Transformer 参考文献列表');
  assert.equal(refAudit.count, 5);
  assert.equal(refAudit.listStyleType, 'none', '参考文献列表不应显示圆点项目符号');
  assert.equal(refAudit.listPaddingLeft, 0, '参考文献列表左内边距被 .markdown-body ul 覆盖');
  assert.equal(refAudit.firstItemMarginBottom, 0, '参考文献条目底部不应被 .markdown-body li 附加多余间距');
  assert.ok(refAudit.firstItemDividerWidth >= 1, '参考文献行间淡分隔线应保留');
  assert.equal(refAudit.restLinkDecoration, 'none', '参考文献链接常态不应有下划线');
  assert.equal(refAudit.restTitleDecoration, 'none', '参考文献标题常态不应有下划线');
  assert.ok(refAudit.rowMinHeight >= 46 && refAudit.rowHeight >= 46, `参考文献单行高度不足 46px: ${refAudit.rowHeight}`);
  assert.ok(Math.abs(refAudit.titleFontSize - 16) <= 1, `参考文献标题字号偏离 16px: ${refAudit.titleFontSize}`);
  assert.ok(Math.abs(refAudit.sourceFontSize - 13) <= 1, `参考文献来源字号偏离 13px: ${refAudit.sourceFontSize}`);
  assert.deepEqual(refAudit.sources, ['arxiv.org', 'datacamp.com', 'jalammar.github.io', 'datacamp.com', 'openai.com']);
  assert.match(refAudit.attachmentHref, /transformer-colab\.pdf/);
  assert.equal(refAudit.attachmentFileType, null, 'Colab.pdf 已含 .pdf 后缀不应重复展示 PDF 标记');

  // 悬停与键盘聚焦下参考文献 a 与 .content-link-title 均不得重新出现下划线。
  await firstRefLink.hover();
  const refHoverDec = await firstRefLink.evaluate(el => ({
    linkDec: getComputedStyle(el).textDecorationLine,
    titleDec: getComputedStyle(el.querySelector('.content-link-title')!).textDecorationLine,
  }));
  assert.equal(refHoverDec.linkDec, 'none', '悬停态参考文献链接不得出现下划线');
  assert.equal(refHoverDec.titleDec, 'none', '悬停态参考文献标题不得出现下划线');
  await firstRefLink.focus();
  const refFocusDec = await firstRefLink.evaluate(el => ({
    linkDec: getComputedStyle(el).textDecorationLine,
    titleDec: getComputedStyle(el.querySelector('.content-link-title')!).textDecorationLine,
  }));
  assert.equal(refFocusDec.linkDec, 'none', '聚焦态参考文献链接不得出现下划线');
  assert.equal(refFocusDec.titleDec, 'none', '聚焦态参考文献标题不得出现下划线');

  // 验证 <= 480px 窄屏有来源文献统一为标题左上、来源另起一行靠右下角，481px 恢复同排左右且折行来源仍靠右。
  const checkReferenceSourceRightAligned = async (expectAllStacked: boolean, label: string) => {
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const result = await page.evaluate(allStacked => {
      const links = [...document.querySelectorAll<HTMLAnchorElement>('a.content-link--reference')];
      const failures: string[] = [];
      for (const link of links) {
        const title = link.querySelector<HTMLElement>('.content-link-title');
        const source = link.querySelector<HTMLElement>('.content-link-source');
        if (!title) continue;
        const linkRect = link.getBoundingClientRect();
        const linkCs = getComputedStyle(link);
        const contentLeft = linkRect.left + parseFloat(linkCs.paddingLeft);
        const contentRight = linkRect.right - parseFloat(linkCs.paddingRight);

        const titleRange = document.createRange();
        titleRange.selectNodeContents(title);
        const titleRects = [...titleRange.getClientRects()].filter(r => r.width > 0 && r.height > 0);
        const firstTitleRect = titleRects[0];
        if (!firstTitleRect || Math.abs(firstTitleRect.left - contentLeft) > 2) {
          failures.push(`title-not-left:${title.textContent?.slice(0, 20)}`);
        }

        if (!source) continue;
        const sourceRange = document.createRange();
        sourceRange.selectNodeContents(source);
        const sourceRects = [...sourceRange.getClientRects()].filter(r => r.width > 0 && r.height > 0);
        const firstSourceRect = sourceRects[0];
        const lastSourceRect = sourceRects.at(-1);
        if (!firstSourceRect || !lastSourceRect) {
          failures.push(`missing-source-rects:${source.textContent}`);
          continue;
        }
        const titleBottom = titleRects.at(-1)!.bottom;
        if (allStacked && firstSourceRect.top < titleBottom - 1) {
          failures.push(`source-not-below-title:${source.textContent}`);
        }
        if (Math.abs(lastSourceRect.right - contentRight) > 2) {
          failures.push(
            `source-last-line-not-right:${source.textContent}(lastRight=${lastSourceRect.right.toFixed(1)},contentRight=${contentRight.toFixed(1)})`,
          );
        }
      }
      return failures;
    }, expectAllStacked);
    assert.deepEqual(result, [], `${label} 参考文献标题左对齐或来源域名右对齐校验失败`);
  };

  for (const vpWidth of [320, 390, 428, 480] as const) {
    await page.setViewportSize({ width: vpWidth, height: 800 });
    await checkReferenceSourceRightAligned(true, `${vpWidth}px`);
  }
  await page.setViewportSize({ width: 481, height: 800 });
  await checkReferenceSourceRightAligned(false, '481px');
  const wide481Check = await page.evaluate(() => {
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a.content-link--reference')];
    const first = links[0];
    const firstTitle = first?.querySelector<HTMLElement>('.content-link-title');
    const firstSource = first?.querySelector<HTMLElement>('.content-link-source');
    const wrappedSources = links.filter(link => {
      const t = link.querySelector<HTMLElement>('.content-link-title');
      const s = link.querySelector<HTMLElement>('.content-link-source');
      return Boolean(t && s && s.getBoundingClientRect().top >= t.getBoundingClientRect().bottom - 1);
    });
    return {
      shortRowInline: Boolean(firstTitle && firstSource && firstSource.getBoundingClientRect().left > firstTitle.getBoundingClientRect().left + 40),
      wrappedCount: wrappedSources.length,
    };
  });
  assert.ok(wide481Check.shortRowInline, '481px 宽于窄屏断点后，短标题文献应恢复标题居左、来源居右排布');
  assert.ok(wide481Check.wrappedCount >= 1, '481px 下应存在因空间不足自然换行的来源并由上方 Range 校验其靠右');
  await page.setViewportSize({ width: 1280, height: 800 });
  await checkReferenceSourceRightAligned(false, '1280px');

  // 验证计算图长域名（simple-english-machine-learning.readthedocs.io）在 320px 且根字号放大至 16/18/20px 时均零溢出且末行靠右。
  await page.goto(GRAPH_ARTICLE);
  await waitTheme();
  await page.setViewportSize({ width: 320, height: 800 });
  for (const rootPx of [16, 18, 20] as const) {
    await page.evaluate(px => { document.documentElement.style.fontSize = `${px}px`; }, rootPx);
    await checkReferenceSourceRightAligned(true, `计算图 320px/${rootPx}px`);
    const overflowAudit = await page.evaluate(() => {
      const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
      const sources = [...document.querySelectorAll<HTMLElement>('a.content-link--reference .content-link-source')];
      const maxSourceRight = Math.max(0, ...sources.map(el => el.getBoundingClientRect().right));
      const anySourceInternalOverflow = sources.some(el => el.scrollWidth > el.clientWidth + 1);
      const rawLink = document.querySelector<HTMLAnchorElement>('a.content-link--reference.content-link--raw');
      const rawTitle = rawLink?.querySelector<HTMLElement>('.content-link-title') ?? null;
      const rawHasSource = Boolean(rawLink?.querySelector('.content-link-source'));
      const rawTitleLeftAligned = Boolean(rawLink && rawTitle && Math.abs(
        rawTitle.getBoundingClientRect().left - (rawLink.getBoundingClientRect().left + parseFloat(getComputedStyle(rawLink).paddingLeft)),
      ) <= 1.5);
      return {
        docOverflow,
        maxSourceRight,
        innerWidth: window.innerWidth,
        anySourceInternalOverflow,
        rawTitleRight: rawTitle ? rawTitle.getBoundingClientRect().right : 0,
        rawHasSource,
        rawTitleLeftAligned,
      };
    });
    assert.ok(overflowAudit.docOverflow <= 0, `320px 根字号 ${rootPx}px 出现整页横向溢出: ${overflowAudit.docOverflow}px`);
    assert.ok(
      overflowAudit.maxSourceRight <= overflowAudit.innerWidth + 1 && !overflowAudit.anySourceInternalOverflow,
      `320px 根字号 ${rootPx}px 长来源域名溢出容器`,
    );
    assert.ok(
      overflowAudit.rawTitleRight <= overflowAudit.innerWidth + 1 && !overflowAudit.rawHasSource && overflowAudit.rawTitleLeftAligned,
      '原始地址兜底应保持左对齐、不溢出且不预留空来源',
    );
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(TRANSFORMER_ARTICLE);
  await waitTheme();

  for (const [vpWidth, expectDesktopToc] of [[1024, false], [1025, true], [1280, true]] as const) {
    await page.setViewportSize({ width: vpWidth, height: 800 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth);
    const desktopVisible = await page.locator('[data-slot="toc-desktop"]').isVisible();
    const mobileVisible = await page.locator('[data-slot="toc-mobile"]').isVisible();
    assert.equal(desktopVisible, expectDesktopToc, `${vpWidth}px 下桌面目录可见性不符合预期`);
    assert.equal(mobileVisible, !expectDesktopToc, `${vpWidth}px 下折叠目录可见性不符合预期`);
    // 验证顶栏 Home 导航与文章主标题左边界严格对齐。
    const alignDelta = await page.evaluate(() => {
      const homeLink = document.querySelector<HTMLElement>('header nav a[href="/"]');
      const title = document.querySelector<HTMLElement>('[data-slot="article-header"] h1');
      if (!homeLink || !title) return Number.POSITIVE_INFINITY;
      return Math.abs(homeLink.getBoundingClientRect().left - title.getBoundingClientRect().left);
    });
    assert.ok(alignDelta <= 1, `${vpWidth}px 下顶栏导航与文章标题未左对齐，偏差 ${alignDelta.toFixed(1)}px`);
  }
  const longBlock = page.locator('.code-block.is-long.is-ready.is-collapsible').first();
  const expandBtn = longBlock.locator('.code-block-expand-button');
  const longPre = longBlock.locator('pre');
  await expandBtn.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  assert.ok(await longBlock.evaluate(el => el.classList.contains('has-wide-gutter')), '211 行块应启用三位宽行号槽');
  assert.equal(await longPre.evaluate(el => getComputedStyle(el).overflowY), 'hidden', '折叠预览态禁止嵌套纵向滚动');
  assert.ok(await longPre.evaluate(el => el.scrollHeight > el.clientHeight + 40), '211 行折叠态应产生内容裁切');
  assert.notEqual(
    await longBlock.locator('.code-body').evaluate(el => getComputedStyle(el, '::after').content),
    'none',
    '折叠预览末端应呈现渐隐遮罩',
  );

  // P1.2 键盘验证：聚焦折叠预览态 pre 后按 ↓ 与 ↑，页面应按方向滚动，pre.scrollTop 始终保持 0，展开状态不变。
  await longBlock.scrollIntoViewIfNeeded();
  await longPre.focus();
  await expectFocused(longPre);
  const yBeforeDown = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(prev => window.scrollY > prev, yBeforeDown);
  assert.equal(await longPre.evaluate(el => el.scrollTop), 0, '折叠预览态按 ↓ 不应内部滚动 pre');
  assert.equal(await expandBtn.getAttribute('aria-expanded'), 'false');
  const yBeforeUp = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('ArrowUp');
  await page.waitForFunction(prev => window.scrollY < prev, yBeforeUp);
  assert.equal(await longPre.evaluate(el => el.scrollTop), 0, '折叠预览态按 ↑ 不应内部滚动 pre');
  assert.equal(await expandBtn.getAttribute('aria-expanded'), 'false');

  // 像素采样：展开按钮静态与悬停态（验证亮色悬停已达 >= 4.5:1）以及行号对比度。
  await checkTextContrast(expandBtn.locator('.cb-label'), `${theme} 展开按钮静态`);
  await expandBtn.hover();
  await checkTextContrast(expandBtn.locator('.cb-label'), `${theme} 展开按钮悬停态`);
  const [lineNumColor, canvasBgColor] = await longBlock.evaluate(el => {
    const win = el.querySelector<HTMLElement>('.code-window')!;
    const line = el.querySelector<HTMLElement>('.code-line')!;
    return [getComputedStyle(line, '::before').color, getComputedStyle(win).backgroundColor] as const;
  });
  const parseRgbChannels = (val: string) => {
    const m = val.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    assert.ok(m, '无法解析颜色值: ' + val);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const lineNumberRatio = contrastRatio(parseRgbChannels(lineNumColor), parseRgbChannels(canvasBgColor));
  assert.ok(lineNumberRatio >= 4.5, `${theme} 行号对比度不足: ${lineNumberRatio.toFixed(2)}`);

  // 折叠态复制必须覆盖完整 211 行，且不含行号或界面文本。
  await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = true; });
  await longBlock.locator('.code-block-copy-button').click();
  await longBlock.locator('.code-block-copy-button.is-copied').waitFor();
  const copiedLong = await page.evaluate(() => (window as ArticleTestWindow).lastCopy ?? '');
  const copiedLines = copiedLong.replace(/\n$/, '').split('\n');
  assert.equal(copiedLines.length, 211, '折叠态复制总行数不等于 211');
  assert.equal(copiedLines[0], '# 安装所需环境和依赖并导入相关库');
  assert.equal(copiedLines[210], '    print(f"Validation Loss: {val_loss.item()}")');

  // 键盘 Enter 展开：焦点进 pre，渐隐完全消失，第 99/100/211 行行号不压正文且第 211 行完整清晰。
  await expandBtn.focus();
  await page.keyboard.press('Enter');
  await expectFocused(longPre);
  assert.equal(await expandBtn.getAttribute('aria-expanded'), 'true');
  assert.ok(await longPre.evaluate(el => el.scrollHeight <= el.clientHeight + 1), '展开后应完整展示全部代码');
  assert.equal(
    await longBlock.locator('.code-body').evaluate(el => getComputedStyle(el, '::after').content),
    'none',
    '展开后必须彻底移除底部渐隐遮罩',
  );
  const lastLineClear = await longBlock.evaluate(el => {
    const pre = el.querySelector<HTMLElement>('pre')!;
    const lines = el.querySelectorAll<HTMLElement>('.code-line');
    const l99 = lines[98]!;
    const l100 = lines[99]!;
    const l211 = lines[210]!;
    const preRect = pre.getBoundingClientRect();
    const r211 = l211.getBoundingClientRect();
    const pad99 = parseFloat(getComputedStyle(l99).paddingLeft);
    const pad100 = parseFloat(getComputedStyle(l100).paddingLeft);
    const gutterWidth = parseFloat(getComputedStyle(l100, '::before').width);
    return {
      aligned: Math.abs(pad99 - pad100) < 0.5 && pad100 > gutterWidth + 8,
      lastVisible: r211.bottom <= preRect.bottom + 1 && r211.height > 12,
    };
  });
  assert.ok(lastLineClear.aligned, '99/100 行号对齐或槽位间距异常');
  assert.ok(lastLineClear.lastVisible, '展开后末行不可见或被裁切');

  // 桌面横向溢出提示：有超宽行时显示 data-overflow-right，滑到最右端后消失。
  const hasDeskOverflow = await longPre.evaluate(el => el.scrollWidth > el.clientWidth + 2);
  if (hasDeskOverflow) {
    assert.equal(await longBlock.locator('.code-body').getAttribute('data-overflow-right'), 'true');
    await longPre.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await page.waitForFunction(() => !document.querySelector('.code-block.is-long .code-body')?.hasAttribute('data-overflow-right'));
  }

  // 收起长块：按钮必须仍在视口内，防止读者丢失位置。
  await expandBtn.click();
  assert.equal(await expandBtn.getAttribute('aria-expanded'), 'false');
  const btnInView = await expandBtn.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top >= -1 && r.bottom <= window.innerHeight + 1;
  });
  assert.ok(btnInView, '收起长代码块后按钮离开视口');

  // 3) 窄屏 390px 与多断点：Keras 第 59 行自动软换行 + 真实悬挂缩进 + 窄屏动态折叠 + 手动选择跨断点保留。
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(KERAS_ARTICLE);
  await waitTheme();
  const kerasBlock0 = page.locator('.code-block.is-ready').nth(0);
  const kerasBlock1 = page.locator('.code-block.is-ready').nth(1);
  await kerasBlock1.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '390px Keras 页面发生横向溢出');

  assert.equal(await kerasBlock1.locator('.code-block-wrap-button').getAttribute('aria-pressed'), 'true', '窄屏 Python 块应默认软换行');
  const wrapGeometry = await kerasBlock1.evaluate(el => {
    const pre = el.querySelector<HTMLElement>('pre')!;
    const preRect = pre.getBoundingClientRect();
    const lines = [...el.querySelectorAll<HTMLElement>('.code-line')];
    const line59 = lines.find(l => (l.textContent ?? '').includes('imdb.load_data(num_words=10000)'))!;
    const indented = lines.find(l => (l.textContent ?? '').includes('[(value, key) for (key, value)'))!;

    const measure = [line59, indented].map(lineEl => {
      const range = document.createRange();
      range.selectNodeContents(lineEl);
      const rects = [...range.getClientRects()].filter(r => r.width > 0.5 && r.height > 0.5);
      const rows: Array<{ top: number; left: number; right: number }> = [];
      for (const r of rects) {
        const existing = rows.find(row => Math.abs(row.top - r.top) < 6);
        if (existing) {
          existing.left = Math.min(existing.left, r.left);
          existing.right = Math.max(existing.right, r.right);
        } else {
          rows.push({ top: r.top, left: r.left, right: r.right });
        }
      }
      rows.sort((a, b) => a.top - b.top);
      return rows;
    });

    let indentFirstCharX = -1;
    const walker = document.createTreeWalker(indented, NodeFilter.SHOW_TEXT);
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) {
      const idx = node.data.indexOf('[');
      if (idx >= 0) {
        const r = document.createRange();
        r.setStart(node, idx);
        r.setEnd(node, idx + 1);
        indentFirstCharX = r.getBoundingClientRect().left;
        break;
      }
    }

    const rows59 = measure[0]!;
    const rowsIndented = measure[1]!;
    const lineLeftEdge = indented.getBoundingClientRect().left;
    return {
      preScrollOverflow: pre.scrollWidth - pre.clientWidth,
      rows59,
      rows59WithinPre: rows59.every(r => r.left >= preRect.left - 1 && r.right <= preRect.right + 1),
      rowsIndented,
      indentFirstCharOffset: indentFirstCharX - lineLeftEdge,
      indentHangingDelta: rowsIndented.length >= 2 ? rowsIndented[1]!.left - indentFirstCharX : 0,
    };
  });
  assert.ok(wrapGeometry.preScrollOverflow <= 1, `390px 软换行后代码区仍溢出 ${wrapGeometry.preScrollOverflow}px`);
  assert.ok(wrapGeometry.rows59.length >= 2, 'Keras 第 59 行在 390px 下应软换行展示');
  assert.ok(wrapGeometry.rows59WithinPre, 'Keras 第 59 行部分字符超出代码区可视范围');
  assert.ok(
    wrapGeometry.rows59[1]!.left - wrapGeometry.rows59[0]!.left >= 10,
    `第 59 行续行未产生约 2ch 悬挂缩进: ${(wrapGeometry.rows59[1]!.left - wrapGeometry.rows59[0]!.left).toFixed(1)}px`,
  );
  assert.ok(wrapGeometry.rowsIndented.length >= 2, '4 空格缩进行在 390px 下应折行');
  assert.ok(wrapGeometry.indentFirstCharOffset > 30, `首行原始 4 空格缩进丢失: ${wrapGeometry.indentFirstCharOffset.toFixed(1)}px`);
  assert.ok(
    wrapGeometry.indentHangingDelta >= 10,
    `缩进行续行未在原缩进基础上再向右约 2ch: ${wrapGeometry.indentHangingDelta.toFixed(1)}px`,
  );

  // 窄屏动态折叠：Keras 的 25 行块（#20）源码 <= 30 行但软换行后超 30 视觉行，应动态折叠并保留源码行数文案。
  const keras25 = page.locator('.code-block.is-ready').nth(20);
  await keras25.scrollIntoViewIfNeeded();
  assert.ok(await keras25.evaluate(el => el.classList.contains('is-collapsible')), '窄屏折行后超 30 视觉行的 25 行块应动态折叠');
  const keras25BtnText = (await keras25.locator('.code-block-expand-button .cb-label').textContent() ?? '').trim();
  assert.match(keras25BtnText, /25/, `窄屏动态折叠计数文案应使用源码行数 25，实际为: ${keras25BtnText}`);

  // 手动切换持久化：在 390px 手动关闭 #1 软换行 -> 跨 320 / 480 / 481 / 640 / 768 / 769 / 1280 切回 390 -> #1 保持未换行，#0 自动随可用宽度自适应。
  await kerasBlock1.locator('.code-block-wrap-button').click();
  assert.equal(await kerasBlock1.locator('.code-block-wrap-button').getAttribute('aria-pressed'), 'false');
  for (const width of [320, 480, 481, 640, 768, 769, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth);
    if (width === 481 || width === 768) {
      // 未被手动锁定的所有教学代码（排除手动关闭的 #1）在 481–768px 按真实可用宽度自动换行，无横向溢出。
      await page.waitForFunction(() => {
        const blocks = [...document.querySelectorAll<HTMLElement>('.code-block[data-code-kind="code"]:not(.is-compact)')];
        return blocks.every((b, idx) => idx === 1 || b.querySelector('pre')!.scrollWidth <= b.querySelector('pre')!.clientWidth + 1);
      });
    }
  }
  assert.equal(await kerasBlock1.locator('.code-block-wrap-button').getAttribute('aria-pressed'), 'false', '断点切换覆盖了用户手动换行选择');
  assert.equal(await kerasBlock0.locator('.code-block-wrap-button').getAttribute('aria-pressed'), 'true', '未手动切换的块回到窄屏应自动恢复软换行');

  // 4) 窄屏 390px 紧凑长命令横滚到底不遮挡：Docker 第 46 行 & Scrapy 第 53 行。
  for (const [articleUrl, blockIdx, tailToken] of [
    [TUTORIAL_ARTICLE, 2, 'binux/pyspider'],
    [SCRAPY_ARTICLE, 1, 'https://quotes.toscrape.com/'],
  ] as const) {
    await page.goto(articleUrl);
    await waitTheme();
    const compact = page.locator('.code-block.is-compact.is-ready').nth(blockIdx);
    await compact.waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${articleUrl} 390px 页面溢出`);
    assert.equal(await compact.locator('.code-body').getAttribute('data-overflow-right'), 'true', `${articleUrl} 长命令初始应显示右侧溢出提示`);
    const scrollResult = await compact.evaluate((el, token) => {
      const pre = el.querySelector<HTMLElement>('pre')!;
      const bar = el.querySelector<HTMLElement>('.code-block-header.is-compact-bar')!;
      pre.scrollLeft = pre.scrollWidth;
      pre.dispatchEvent(new Event('scroll'));
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
      let node: Text | null;
      let lastCharRect: DOMRect | null = null;
      while ((node = walker.nextNode() as Text | null)) {
        const idx = node.data.indexOf(token);
        if (idx >= 0) {
          const endIdx = idx + token.length;
          const r = document.createRange();
          r.setStart(node, endIdx - 1);
          r.setEnd(node, endIdx);
          lastCharRect = r.getBoundingClientRect();
          break;
        }
      }
      const preRect = pre.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      return {
        hasLastChar: Boolean(lastCharRect),
        visibleInPre: Boolean(lastCharRect && lastCharRect.left >= preRect.left - 1 && lastCharRect.right <= preRect.right + 1),
        unobscuredByBar: Boolean(lastCharRect && lastCharRect.right <= barRect.left + 1),
        overflowAttrAfter: el.querySelector('.code-body')?.getAttribute('data-overflow-right'),
      };
    }, tailToken);
    assert.ok(scrollResult.hasLastChar, `${articleUrl} 未定位到长命令末尾字符`);
    assert.ok(scrollResult.visibleInPre, `${articleUrl} 横滚到底后末尾字符仍超出代码视口`);
    assert.ok(scrollResult.unobscuredByBar, `${articleUrl} 末尾字符被右侧复制操作区遮挡`);
    assert.equal(scrollResult.overflowAttrAfter, null, `${articleUrl} 横滚到底后右侧溢出提示未消失`);
  }

  // 5) 真实客户端水合的隔离夹具验收（通过 page.route 同步注入 SSR + RSC，100% 走生产 EnhancedMarkdown 增强与真实点击复制）：
  // 覆盖：特殊语法与真实点击复制、跨行 JS 块注释与外层 md 示例复制、特殊行号真实合成对比度、单行教学代码 390px 换行、29/30/31 源码行与动态视觉行临界值。
  const longWrapLine = 'compute_signal_value(alpha_a, beta_b)'; // 总长 43 列：390px 折为精确 2 视觉行
  const dyn29Lines = [...Array.from({ length: 14 }, (_, i) => `v${String(i).padStart(2, '0')} = ${longWrapLine}`), 'done = 1'];
  const dyn30Lines = Array.from({ length: 15 }, (_, i) => `v${String(i).padStart(2, '0')} = ${longWrapLine}`);
  const dyn31Lines = [...Array.from({ length: 15 }, (_, i) => `v${String(i).padStart(2, '0')} = ${longWrapLine}`), 'done = 1'];

  const fixtureMd = [
    '```python title="trainer.py" {1} showLineNumbers',
    'def train_epoch(model, loader):',
    '    old_loss = compute_old_loss(model, loader) # [!code --]',
    '    new_loss = compute_stable_loss(model, loader) # [!code ++]',
    '    if new_loss is not None: # [!code focus]',
    '                deep_nested_summary = format_training_metrics_report(epoch=1, loss=new_loss, accuracy=0.985)',
    '    return new_loss',
    '```',
    '',
    '```js',
    'const x = 1; /* [!code focus]',
    ' still commented */',
    '```',
    '',
    '~~~~md',
    '```js',
    '// [!code focus]',
    'let x = 1;',
    '```',
    '~~~~',
    '',
    '```python',
    'model = train_model(x_train, y_train, epochs=100)',
    '```',
    '',
    '```python\n' + Array.from({ length: 29 }, (_, i) => `s${i} = ${i}`).join('\n') + '\n```',
    '',
    '```python\n' + Array.from({ length: 30 }, (_, i) => `s${i} = ${i}`).join('\n') + '\n```',
    '',
    '```python\n' + Array.from({ length: 31 }, (_, i) => `s${i} = ${i}`).join('\n') + '\n```',
    '',
    '```python\n' + dyn29Lines.join('\n') + '\n```',
    '',
    '```python\n' + dyn30Lines.join('\n') + '\n```',
    '',
    '```python\n' + dyn31Lines.join('\n') + '\n```',
  ].join('\n');

  const expectedSpecialSource = [
    'def train_epoch(model, loader):',
    '    old_loss = compute_old_loss(model, loader)',
    '    new_loss = compute_stable_loss(model, loader)',
    '    if new_loss is not None:',
    '                deep_nested_summary = format_training_metrics_report(epoch=1, loss=new_loss, accuracy=0.985)',
    '    return new_loss',
    '',
  ].join('\n');
  const expectedJsMultiline = 'const x = 1; /*\n still commented */\n';
  const expectedOuterMd = '```js\n// [!code focus]\nlet x = 1;\n```\n';

  const { contentHtml: fixtureHtml } = await markdownToHtml(fixtureMd);
  const fixturePath = GRAPH_ARTICLE + '?e2e_fixture=codeblocks';
  await page.route('**' + GRAPH_ARTICLE + '?e2e_fixture=codeblocks', async route => {
    const response = await route.fetch();
    const rawHtml = await response.text();
    const spliced = spliceArticleHtmlPayload(rawHtml, fixtureHtml);
    return route.fulfill({ response, body: spliced });
  });

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(fixturePath);
    await waitTheme();
    await page.locator('.code-block.is-ready').nth(9).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    const blocks = page.locator('[data-slot="markdown-body"] .code-block.is-ready');
    assert.equal(await blocks.count(), 10, '隔离夹具应水合全部 10 个代码块');

    // 5a) 真实点击复制：trainer.py、跨行 JS 注释、外层 Markdown 嵌套 JS，逐一与独立期望源码比对剪贴板写入值。
    await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = true; });
    for (const [idx, expected] of [
      [0, expectedSpecialSource],
      [1, expectedJsMultiline],
      [2, expectedOuterMd],
    ] as const) {
      const target = blocks.nth(idx);
      await target.locator('.code-block-copy-button').click();
      await target.locator('.code-block-copy-button[data-feedback-state="success"]').waitFor();
      assert.equal(
        await page.evaluate(() => (window as ArticleTestWindow).lastCopy),
        expected,
        `隔离夹具 #${idx} 真实点击复制结果与独立期望源码不一致`,
      );
    }

    // 5b) 验证 trainer.py 的 Focus 无灰雾、Diff 语义与非颜色符号、显式 showLineNumbers 与深层缩进上限。
    const specialCheck = await blocks.nth(0).evaluate(block => {
      const lines = [...block.querySelectorAll<HTMLElement>('.code-line')];
      const addLine = block.querySelector<HTMLElement>('.is-diff-add')!;
      const delLine = block.querySelector<HTMLElement>('.is-diff-remove')!;
      const normalLine = lines[5]!;
      const deepLine = lines[4]!;
      return {
        normalOpacity: getComputedStyle(normalLine).opacity,
        addRole: addLine.getAttribute('role'),
        delRole: delLine.getAttribute('role'),
        addMarker: getComputedStyle(addLine, '::after').content,
        delMarker: getComputedStyle(delLine, '::after').content,
        lineNumDisplay: getComputedStyle(lines[0]!, '::before').display,
        remainingContentWidth: block.getBoundingClientRect().width - parseFloat(getComputedStyle(deepLine).paddingLeft),
      };
    });
    assert.equal(specialCheck.normalOpacity, '1', 'Focus 模式不应再对非聚焦行施加半透明灰雾');
    assert.equal(specialCheck.addRole, 'insertion');
    assert.equal(specialCheck.delRole, 'deletion');
    assert.equal(specialCheck.addMarker, '"+"');
    assert.equal(specialCheck.delMarker, '"−"');
    assert.notEqual(specialCheck.lineNumDisplay, 'none', '显式 showLineNumbers 在窄屏也应保留行号');
    assert.ok(specialCheck.remainingContentWidth > 180, `深层嵌套缩进未设上限导致正文过窄: ${specialCheck.remainingContentWidth.toFixed(1)}px`);

    // 5c) 单行长教学代码（#3: model = train_model(...)）在 390px 下具备换行按钮、默认软换行零溢出，切回横滚可见末字符 ')' 且复制钮不挡正文。
    const singleLong = blocks.nth(3);
    assert.ok(!await singleLong.evaluate(el => el.classList.contains('is-compact')), '49 列单行教学代码不应降级为无换行按钮的紧凑条');
    assert.equal(await singleLong.locator('.code-block-wrap-button').getAttribute('aria-pressed'), 'true');
    assert.ok(await singleLong.locator('pre').evaluate(el => el.scrollWidth <= el.clientWidth + 1), '390px 单行教学代码软换行后仍溢出');
    await singleLong.locator('.code-block-wrap-button').click();
    assert.equal(await singleLong.locator('.code-block-wrap-button').getAttribute('aria-pressed'), 'false');
    const singleEndVisible = await singleLong.evaluate(el => {
      const pre = el.querySelector<HTMLElement>('pre')!;
      pre.scrollLeft = pre.scrollWidth;
      pre.dispatchEvent(new Event('scroll'));
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
      let node: Text | null;
      let lastRect: DOMRect | null = null;
      while ((node = walker.nextNode() as Text | null)) {
        const idx = node.data.lastIndexOf(')');
        if (idx >= 0) {
          const r = document.createRange();
          r.setStart(node, idx);
          r.setEnd(node, idx + 1);
          lastRect = r.getBoundingClientRect();
        }
      }
      const preRect = pre.getBoundingClientRect();
      return Boolean(lastRect && lastRect.left >= preRect.left - 1 && lastRect.right <= preRect.right + 1);
    });
    assert.ok(singleEndVisible, '单行教学代码切回横滚后应能滚到底看到末字符 )');

    // 5d) P1.3 窄屏 30 行临界值三引擎一致性验证（源码 29/30/31 行 + 源码仅 15/16 行但折行产生 29/30/31 视觉行）。
    const foldStates = await blocks.evaluateAll(list =>
      list.slice(4, 10).map(el => {
        const pre = el.querySelector<HTMLElement>('pre')!;
        const code = pre.querySelector<HTMLElement>('code')!;
        const lh = parseFloat(getComputedStyle(pre).lineHeight) || 24;
        return {
          sourceLines: Number(el.dataset.lineCount),
          visualLines: Math.round(code.getBoundingClientRect().height / lh),
          collapsible: el.classList.contains('is-collapsible'),
          btnText: el.querySelector('.code-block-expand-button .cb-label')?.textContent?.trim() ?? '',
        };
      }),
    );
    assert.equal(foldStates[0]!.collapsible, false, '29 源码行不应折叠');
    assert.equal(foldStates[1]!.collapsible, false, '30 源码行不应折叠（修复 Firefox 浮点误差）');
    assert.equal(foldStates[2]!.collapsible, true, '31 源码行应折叠');
    assert.equal(foldStates[3]!.visualLines, 29, '动态临界夹具 #1 应精确折为 29 视觉行');
    assert.equal(foldStates[3]!.collapsible, false, '29 动态视觉行不应折叠');
    assert.equal(foldStates[4]!.visualLines, 30, '动态临界夹具 #2 应精确折为 30 视觉行');
    assert.equal(foldStates[4]!.collapsible, false, '30 动态视觉行不应折叠（避免 Firefox 误判）');
    assert.equal(foldStates[5]!.visualLines, 31, '动态临界夹具 #3 应精确折为 31 视觉行');
    assert.equal(foldStates[5]!.collapsible, true, '31 动态视觉行应动态折叠');
    assert.match(foldStates[5]!.btnText, /16/, '动态折叠按钮文案应保留源码行数 16');

    // 5e) P2.2 桌面下实测普通、悬停、高亮、聚焦、新增、删除六种行号的真实 alpha 合成对比度 >= 4.5:1。
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const trainer = blocks.nth(0);
    await trainer.scrollIntoViewIfNeeded();
    await trainer.locator('.code-line').nth(5).hover();
    const rowColors = await trainer.evaluate(block => {
      const canvasBg = getComputedStyle(block.querySelector<HTMLElement>('.code-window')!).backgroundColor;
      const lines = [...block.querySelectorAll<HTMLElement>('.code-line')];
      return {
        canvasBg,
        rows: [
          { name: 'highlighted', el: lines[0]! },
          { name: 'diff-remove', el: lines[1]! },
          { name: 'diff-add', el: lines[2]! },
          { name: 'focused', el: lines[3]! },
          { name: 'normal', el: lines[4]! },
          { name: 'hover', el: lines[5]! },
        ].map(({ name, el }) => ({
          name,
          numColor: getComputedStyle(el, '::before').color,
          rowBg: getComputedStyle(el).backgroundColor,
        })),
      };
    });
    const baseRgb = parseRgbaChannels(rowColors.canvasBg).slice(0, 3) as [number, number, number];
    for (const row of rowColors.rows) {
      const compositedBg = compositeOver(parseRgbaChannels(row.rowBg), baseRgb);
      const numRgb = parseRgbaChannels(row.numColor).slice(0, 3) as [number, number, number];
      const ratio = contrastRatio(numRgb, compositedBg);
      assert.ok(ratio >= 4.5, `${theme} 主题 ${row.name} 行号真实合成对比度不足: ${ratio.toFixed(2)}:1`);
    }

    const specialAxe = await new AxeBuilder({ page })
      .include('[data-slot="markdown-body"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    assert.equal(
      specialAxe.violations.length,
      0,
      `${theme} 隔离特殊语法夹具无障碍违规: ${specialAxe.violations.map(v => `${v.id}: ${v.help}`).join('; ')}`,
    );
  } finally {
    await page.unroute('**' + GRAPH_ARTICLE + '?e2e_fixture=codeblocks');
  }
}

/** 验证正常动效（reducedMotion: 'no-preference'）下邮箱、代码块与图片灯箱三处统一过渡节奏、FLIP 连续位移与 2000ms 自动复位。 */
export async function feedbackTransitions(page: Page) {
  // 1) 主页 Email 弹窗：校验 340ms/160ms 统一过渡、380ms+70ms 勾出、失败重试、FLIP 连续位移无 14.5px 瞬跳、外框稳定与 2000ms 自动复位。
  await page.goto('/');
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  const emailBtn = page.locator('[data-slot="email-copy-button"]');
  await emailBtn.waitFor();

  const emailTiming = await emailBtn.evaluate(btn => {
    const cs = getComputedStyle(btn);
    const checkPath = btn.querySelector<SVGPathElement>('.feedback-check-path')!;
    const checkCs = getComputedStyle(checkPath);
    return {
      transitionDuration: cs.transitionDuration,
      checkDuration: checkCs.transitionDuration,
      checkDelay: checkCs.transitionDelay,
    };
  });
  assert.match(emailTiming.transitionDuration, /0\.34s/, 'Email 按钮色值过渡应为 340ms: ' + emailTiming.transitionDuration);
  assert.match(emailTiming.transitionDuration, /0\.16s/, 'Email 按钮按压缩放过渡应为 160ms: ' + emailTiming.transitionDuration);
  assert.equal(emailTiming.checkDuration, '0.38s');
  assert.equal(emailTiming.checkDelay, '0.07s');

  // 先验证失败态保留手动复制入口，再允许写入剪贴板执行失败 -> 成功重试。
  await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = false; });
  await emailBtn.click();
  await page.locator('[data-slot="email-copy-button"][data-feedback-state="failed"]').waitFor();
  assert.equal(await page.locator('[data-slot="email-address-input"]').count(), 1, '邮箱复制失败后应保留手动复制输入框');

  // 关闭重开后回到干净 idle 态，测量 Copy email -> Copied 的 FLIP 连续位移。
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await emailBtn.waitFor();
  await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = true; });

  const beforeBox = await emailBtn.evaluate((el: HTMLElement) => {
    const tr = el.querySelector<HTMLElement>('.feedback-content-track')!;
    return { btnLeft: el.offsetLeft, btnWidth: el.offsetWidth, trackOffsetLeft: tr.offsetLeft };
  });

  await emailBtn.click();
  await page.locator('[data-slot="email-copy-button"][data-feedback-state="success"]').waitFor();
  const flipAudit = await emailBtn.evaluate((el: HTMLElement) => {
    const tr = el.querySelector<HTMLElement>('.feedback-content-track')!;
    const anims = tr.getAnimations();
    const firstAnim = anims[0];
    const timing = firstAnim?.effect?.getComputedTiming();
    const matrix = getComputedStyle(tr).transform;
    const tx = matrix && matrix !== 'none' ? new DOMMatrixReadOnly(matrix).m41 : 0;
    return {
      btnLeft: el.offsetLeft,
      btnWidth: el.offsetWidth,
      targetOffsetLeft: tr.offsetLeft,
      liveVisualOffsetLeft: tr.offsetLeft + tx,
      animCount: anims.length,
      animDuration: typeof timing?.duration === 'number' ? timing.duration : 0,
      textNotClipped: el.scrollWidth <= el.clientWidth + 1,
    };
  });
  assert.equal(flipAudit.btnLeft, beforeBox.btnLeft, 'Email 按钮外框左边缘在状态切换时发生布局抖动');
  assert.equal(flipAudit.btnWidth, beforeBox.btnWidth, 'Email 按钮外框宽度在状态切换时发生布局抖动');
  assert.ok(flipAudit.textNotClipped, 'Email 按钮文案发生截断');
  assert.ok(flipAudit.animCount >= 1 && flipAudit.animDuration === 320,
    `Email 按钮内容轨道应通过 320ms FLIP 平滑衔接位移，实际动画数=${flipAudit.animCount}, duration=${flipAudit.animDuration}`);
  // 动画刚启动时，视觉偏移应连续承接旧坐标，无 ~14.5px 的瞬移横跳。
  assert.ok(
    Math.abs(flipAudit.liveVisualOffsetLeft - beforeBox.trackOffsetLeft) < 8,
    `Email 图标在点击首帧发生突兀横跳: before=${beforeBox.trackOffsetLeft}, live=${flipAudit.liveVisualOffsetLeft.toFixed(1)}, target=${flipAudit.targetOffsetLeft}`,
  );

  // 等待 2000ms 自动复位回 idle，确保无残留状态。
  await page.waitForFunction(
    () => document.querySelector('[data-slot="email-copy-button"]')?.getAttribute('data-feedback-state') === 'idle',
    undefined,
    { timeout: 4000 },
  );
  await page.keyboard.press('Escape');

  // 2) 代码块复制按钮：验证统一 340ms/160ms 与图标叠层 280ms/360ms/260ms 及 2000ms 复位。
  await page.goto(TUTORIAL_ARTICLE);
  const codeCopy = page.locator('.code-block.is-ready .code-block-copy-button').first();
  await codeCopy.waitFor();
  const codeTiming = await codeCopy.evaluate(btn => {
    const cs = getComputedStyle(btn);
    const layerCs = getComputedStyle(btn.querySelector<SVGElement>('.feedback-icon-layer')!);
    const checkCs = getComputedStyle(btn.querySelector<SVGPathElement>('.feedback-check-path')!);
    return {
      btnDuration: cs.transitionDuration,
      layerDuration: layerCs.transitionDuration,
      checkDuration: checkCs.transitionDuration,
      checkDelay: checkCs.transitionDelay,
    };
  });
  assert.match(codeTiming.btnDuration, /0\.34s/, '代码块复制按钮色值过渡应统一为 340ms: ' + codeTiming.btnDuration);
  assert.match(codeTiming.btnDuration, /0\.16s/, '代码块复制按钮按压过渡应统一为 160ms: ' + codeTiming.btnDuration);
  assert.equal(codeTiming.layerDuration, '0.28s, 0.36s, 0.26s');
  assert.equal(codeTiming.checkDuration, '0.38s');
  assert.equal(codeTiming.checkDelay, '0.07s');
  await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = true; });
  await codeCopy.click();
  await page.locator('.code-block.is-ready .code-block-copy-button[data-feedback-state="success"]').first().waitFor();
  await page.waitForFunction(
    () => !document.querySelector('.code-block.is-ready .code-block-copy-button')?.hasAttribute('data-feedback-state'),
    undefined,
    { timeout: 4000 },
  );

  // 3) 图片灯箱复制链接按钮：验证统一 340ms/160ms 过渡与 2000ms 自动复位。
  await page.locator('.zoomable-image').first().click();
  const dialog = page.locator('dialog.image-lightbox[open]');
  await dialog.locator('img').evaluate(img => (img as HTMLImageElement).decode());
  const linkBtn = dialog.getByRole('button', { name: '复制图片链接' });
  const lbDuration = await linkBtn.evaluate(el => getComputedStyle(el).transitionDuration);
  assert.match(lbDuration, /0\.34s/, '灯箱反馈按钮色值过渡应统一为 340ms: ' + lbDuration);
  assert.match(lbDuration, /0\.16s/, '灯箱反馈按钮按压过渡应统一为 160ms: ' + lbDuration);
  await linkBtn.click();
  await dialog.locator('button[data-feedback-state="success"]').waitFor();
  await page.waitForFunction(
    () => !document.querySelector('dialog.image-lightbox[open] button[data-feedback-state]'),
    undefined,
    { timeout: 4000 },
  );
  await page.keyboard.press('Escape');
}

/** 模拟前端脚本资源加载失败：记录精确拦截的脚本 URL 供外层精准豁免，长代码必须仍完整展示且不留空栏。 */
export async function codeBlockScriptFailure(page: Page, interceptedUrls: Set<string>) {
  await page.route('**/_next/static/chunks/**/*.js', route => {
    const url = new URL(route.request().url());
    interceptedUrls.add(url.pathname);
    return route.fulfill({ status: 500, contentType: 'text/plain', body: 'chunk unavailable' });
  });
  await page.goto(GRAPH_ARTICLE);
  assert.ok(interceptedUrls.size > 0, '预期至少拦截 1 个前端脚本 chunk 以模拟脚本加载失败');
  const pre = page.locator('.is-long pre').first();
  await pre.waitFor();
  assert.ok(
    await pre.evaluate(el => (el.textContent?.length ?? 0) > 1000 && el.clientHeight + 1 >= el.scrollHeight),
    '脚本加载失败时长代码块被错误裁切',
  );
  assert.equal(await page.locator('.code-block .code-block-actions:visible').count(), 0, '脚本加载失败时不应显示空操作栏');
  assert.equal(await page.locator('.code-block-footer:visible').count(), 0, '脚本加载失败时不应显示空折叠栏');
}
