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

/** 验证默认动效下主题切换 View Transitions 圆形揭幕的单段缓动曲线、首尾关键帧、双向切换与快速连点零未处理异常。 */
export async function themeViewTransition(page: Page) {
  const pageErrors: string[] = [];
  const onPageError = (err: Error) => { pageErrors.push(`${err.name}: ${err.message}`); };
  page.on('pageerror', onPageError);
  try {
    await page.addInitScript(() => {
      const win = window as Window & { __unhandledRejections?: string[] };
      win.__unhandledRejections = [];
      window.addEventListener('unhandledrejection', event => {
        const reason = event.reason;
        const msg = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason);
        win.__unhandledRejections?.push(msg);
      });
    });

    await page.goto('/');
    const toggle = page.locator('[data-slot="theme-toggle"]');
    await toggle.waitFor();

    // 确认全局样式表采用单段连续 0.76s cubic-bezier(0.44, 0.06, 0.22, 1) 圆形揭幕，且关键帧仅含首尾两帧。
    const animationAudit = await page.evaluate(() => {
      let revealAnimationCss = '';
      let keyframeOffsets: string[] = [];
      for (const sheet of [...document.styleSheets]) {
        let rules: CSSRuleList;
        try {
          rules = sheet.cssRules;
        } catch {
          continue;
        }
        for (const rule of [...rules]) {
          if (rule instanceof CSSKeyframesRule && rule.name === 'theme-reveal') {
            keyframeOffsets = [...rule.cssRules].map(kf => (kf as CSSKeyframeRule).keyText);
          } else if (rule.cssText.includes('view-transition-new(root)') && rule.cssText.includes('theme-reveal')) {
            revealAnimationCss = rule.cssText;
          }
        }
      }
      return { revealAnimationCss, keyframeOffsets };
    });
    assert.match(animationAudit.revealAnimationCss, /(?:0?\.76s|760ms)/, '未检测到 0.76s 时长: ' + animationAudit.revealAnimationCss);
    assert.match(
      animationAudit.revealAnimationCss,
      /cubic-bezier\(\s*0?\.44\s*,\s*0?\.06\s*,\s*0?\.22\s*,\s*1\s*\)/,
      '未检测到单段 cubic-bezier(0.44, 0.06, 0.22, 1) 曲线: ' + animationAudit.revealAnimationCss,
    );
    assert.equal(animationAudit.keyframeOffsets.length, 2, 'theme-reveal 应仅保留首尾两帧: ' + JSON.stringify(animationAudit.keyframeOffsets));

    // 1) 亮 -> 暗切换后自动清理过渡标记。
    await toggle.click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark'
      && !document.documentElement.hasAttribute('data-theme-transition'));
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');

    // 2) 暗 -> 亮切换后同样自动清理过渡标记。
    await toggle.click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light'
      && !document.documentElement.hasAttribute('data-theme-transition'));
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');

    // 3) 在首次过渡 ready 之前快速连续触发 2 次（light -> dark -> light）：零 AbortError，最终状态与标记干净。
    await toggle.click();
    await page.waitForTimeout(15);
    await toggle.click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light'
      && !document.documentElement.hasAttribute('data-theme-transition'));
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');

    // 4) 快速连续触发 3 次（light -> dark -> light -> dark）：零 AbortError，落定暗色并清理过渡标记。
    await toggle.click();
    await page.waitForTimeout(12);
    await toggle.click();
    await page.waitForTimeout(12);
    await toggle.click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark'
      && !document.documentElement.hasAttribute('data-theme-transition'));
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');

    // 等待一个宏任务以确保任何异步 unhandledrejection 有机会派发。
    await page.waitForTimeout(50);
    const rejections = await page.evaluate(() => (window as Window & { __unhandledRejections?: string[] }).__unhandledRejections ?? []);
    assert.deepEqual(rejections, [], '主题快速连续切换出现未处理的 Promise 拒绝');
    assert.deepEqual(pageErrors, [], '主题快速连续切换触发页面未捕获异常');
  } finally {
    page.off('pageerror', onPageError);
  }
}
