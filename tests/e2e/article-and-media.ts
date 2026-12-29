import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import sharp from 'sharp';
import { getPublicEnv } from '@/lib/config/env';

type ArticleTestWindow = Window & {
  allowCopy?: boolean;
  allowImageCopy?: boolean;
  lastCopy?: string;
  lastImageCopyCount?: number;
  __blobDownloads?: Array<{ download: string; href: string }>;
};

const MATH_ARTICLE = '/blog/optimization-learning-methods-in-deep-learning';
const TUTORIAL_ARTICLE = '/blog/docker-pyspider-web-crawlers';
const GRAPH_ARTICLE = '/blog/computational-graphs-backpropagation';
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

// 渐变背景无法直接从 background-color 读出。隐藏文字后在实际字框中心采样。
async function checkTextContrast(label: Locator) {
  const color = await label.evaluate(el => getComputedStyle(el).color);
  const rgb = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
  assert.ok(rgb, '需要不透明的文字颜色');
  const image = await label.screenshot({ style: '.markdown-body * { -webkit-text-fill-color: transparent !important; }' });
  const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const center = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
  function luminance(channels: number[]) {
    const [r = 0, g = 0, b = 0] = channels.map(channel => channel / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const fg = luminance(rgb.slice(1).map(Number));
  const bg = luminance([...data.subarray(center, center + 3)]);
  const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  assert.ok(ratio >= 4.5, '正文控件文字对比度不足 ' + ratio.toFixed(2));
}

/** 验证代码块复制与展开、对比度像素采样、本地与 R2 跨域灯箱、移动目录与宽公式键盘滚动。 */
export async function readArticle(page: Page) {
  const { assetCdnOrigin } = getPublicEnv();
  await page.goto(TUTORIAL_ARTICLE);
  const block = page.locator('.is-long.is-ready').first();
  const expand = block.locator('.code-block-expand-button');
  const pre = block.locator('pre');
  await expand.waitFor();
  await checkTextContrast(expand.locator('.cb-label'));
  await page.evaluate(() => { (window as ArticleTestWindow).allowCopy = true; });
  await block.locator('.code-block-copy-button').click();
  await block.locator('.is-copied').waitFor();
  assert.ok(await pre.evaluate(el => (window as ArticleTestWindow).lastCopy === el.textContent), '代码复制丢失字符');
  assert.ok(await pre.evaluate(el => el.scrollHeight > el.clientHeight));
  await expand.focus();
  await page.keyboard.press('Enter');
  await expectFocused(pre);
  assert.equal(await expand.getAttribute('aria-expanded'), 'true');
  assert.ok(await pre.evaluate(el => el.scrollHeight <= el.clientHeight + 1));
  await expand.click();
  assert.equal(await expand.getAttribute('aria-expanded'), 'false');

  // 本地图灯箱：双指平移、旋转还原、复制图失败隔离、复制链接、断图降级与焦点归还。
  const link = page.locator('.zoomable-image').first();
  await link.focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('dialog.image-lightbox[open]');
  await dialog.locator('img').evaluate(img => (img as HTMLImageElement).decode());
  await expectFocused(dialog.getByRole('button', { name: '关闭' }));
  // 两指保持间距向右移动。先送第一指会暂时触及最小倍率，第二指到达后必须回到原比例。
  await dialog.locator('.image-lightbox-stage').evaluate(stage => {
    const events: [string, number, number][] = [
      ['down', 1, 100], ['down', 2, 180], ['move', 1, 120], ['move', 2, 200], ['up', 1, 120], ['up', 2, 200],
    ];
    for (const [type, pointerId, clientX] of events) {
      stage.dispatchEvent(new PointerEvent('pointer' + type, { pointerType: 'touch', pointerId, clientX, clientY: 120 }));
    }
  });
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 0°');
  await dialog.getByRole('button', { name: '旋转', exact: true }).click();
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 90°');
  await dialog.getByRole('button', { name: '还原', exact: true }).click();
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 0°');
  await dialog.getByRole('button', { name: '复制图片', exact: true }).click();
  await dialog.getByText('复制失败', { exact: true }).waitFor();
  assert.ok(await pre.evaluate(el => (window as ArticleTestWindow).lastCopy === el.textContent), '不支持写图时不应改写链接');
  await dialog.getByRole('button', { name: '复制图片链接' }).click();
  await dialog.getByText('已复制链接', { exact: true }).waitFor();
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
  await dialog.getByRole('button', { name: '旋转', exact: true }).click();
  assert.equal(await dialog.getByRole('status').textContent(), '100% · 90°');
  await dialog.getByRole('button', { name: '还原', exact: true }).click();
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
  await page.goto('/share');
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
  await page.goto('/tags/NLP');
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

/** 验证禁用脚本（javaScriptEnabled: false）时代码完整展开、目录可见与公式字体生效。 */
export async function noScript(page: Page) {
  await page.goto(TUTORIAL_ARTICLE);
  assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), '#ffffff');
  const pre = page.locator('.is-long pre').first();
  assert.ok(await pre.evaluate(el => (el.textContent?.length ?? 0) > 0 && el.clientHeight + 1 >= el.scrollHeight),
    '停用脚本后长代码不完整');
  assert.equal(await page.locator('.code-block button:visible').count(), 0);
  assert.ok(await page.locator('[data-slot="toc-mobile"] a').count() > 0);
  await page.goto(MATH_ARTICLE);
  assert.match(await page.locator('.katex').first().evaluate(el => getComputedStyle(el).fontFamily), /KaTeX/);
}
