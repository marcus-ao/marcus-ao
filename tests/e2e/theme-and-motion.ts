import assert from 'node:assert/strict';
import type { Page } from 'playwright';

type ThemeTestWindow = Window & {
  firstBackground?: string;
};

const MATH_ARTICLE = '/blog/optimization-learning-methods-in-deep-learning';

/** 验证首屏 localStorage 暗色零闪屏、prefers-color-scheme 跟随、跨标签页同步与隐私模式降级。 */
export async function themePreferences(page: Page) {
  const peer = await page.context().newPage();
  await peer.goto('/robots.txt');
  await peer.evaluate(() => localStorage.setItem('theme', 'dark'));
  await page.addInitScript(`(() => {
    const sample = () => {
      if (!document.querySelector('main h1')) return requestAnimationFrame(sample);
      window.firstBackground = getComputedStyle(document.body).backgroundColor;
    };
    requestAnimationFrame(sample);
  })();`);
  await page.goto('/');
  const button = page.getByRole('button', { name: 'Dark mode', exact: true });
  const expectTheme = async (theme: 'dark' | 'light') => {
    await page.waitForFunction(expected => {
      const root = document.documentElement;
      const meta = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
      const dark = expected === 'dark';
      return root.dataset.theme === expected && getComputedStyle(root).colorScheme === expected
        && meta.length === 1 && meta[0]?.content === (dark ? '#121212' : '#ffffff')
        && document.querySelector('[data-slot="theme-toggle"]')?.getAttribute('aria-pressed') === String(dark);
    }, theme);
  };
  await expectTheme('dark');
  await page.waitForFunction(() => Boolean((window as ThemeTestWindow).firstBackground));
  assert.equal(await page.evaluate(() => (window as ThemeTestWindow).firstBackground), 'rgb(18, 18, 18)');
  await peer.evaluate(() => localStorage.removeItem('theme'));
  await expectTheme('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectTheme('dark');
  await button.click();
  await expectTheme('light');
  // 主题已切换时，首页仍可能在预取文章脚本。刷新前等请求结束，避免 Firefox 中断加载。
  await page.waitForLoadState('networkidle');
  await page.reload();
  await expectTheme('light');
  await peer.evaluate(() => localStorage.clear());
  await expectTheme('dark');
  await peer.close();
  await page.addInitScript(`(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('拒绝存储', 'SecurityError'); },
    });
  })();`);
  await page.waitForLoadState('networkidle');
  await page.reload();
  await expectTheme('dark');
  await button.click();
  await expectTheme('light');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  await expectTheme('light');
}

/** 验证减弱动效偏好下卡片悬停与聚焦保持静止，且主题切换直接生效不残留过渡属性。 */
export async function reducedMotionAssertions(page: Page) {
  await page.goto('/blog');
  await page.locator('[data-slot="theme-toggle"]').waitFor();
  const link = page.locator('main a[data-slot="post-card"][href="' + MATH_ARTICLE + '"]');
  await link.focus();
  await link.hover();
  assert.deepEqual(await link.evaluate(el => {
    const img = el.querySelector('img');
    return [getComputedStyle(el).translate, img ? getComputedStyle(img).scale : ''];
  }), ['none', 'none'], '减弱动效时卡片仍在移动');
  const toggle = page.locator('[data-slot="theme-toggle"]');
  await toggle.click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark'
    && !document.documentElement.hasAttribute('data-theme-transition'));
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
}

/** 验证默认动效下主题切换 View Transitions 圆形揭幕结束后的属性清理。 */
export async function themeViewTransition(page: Page) {
  await page.goto('/');
  const toggle = page.locator('[data-slot="theme-toggle"]');
  await toggle.waitFor();
  await toggle.click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark'
    && !document.documentElement.hasAttribute('data-theme-transition'));
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
}
