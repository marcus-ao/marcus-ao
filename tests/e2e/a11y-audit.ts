import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from 'playwright';

const WCAG_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const MATH_ARTICLE = '/blog/optimization-learning-methods-in-deep-learning';
const CODE_ARTICLE = '/blog/docker-pyspider-web-crawlers';
const LONG_CODE_ARTICLE = '/blog/computational-graphs-backpropagation';
export const A11Y_NOT_FOUND_PATH = '/nonexistent-a11y-check';

function formatViolations(
  label: string,
  theme: 'light' | 'dark',
  violations: Awaited<ReturnType<AxeBuilder['analyze']>>['violations'],
): string {
  return violations
    .map(v => {
      const nodes = v.nodes.slice(0, 3).map(node => `${node.target.join(' > ')}: ${node.failureSummary ?? ''}`).join(' | ');
      return `[${theme}][${label}] ${v.id} (${v.impact ?? 'unknown'}): ${v.help} -> ${nodes}`;
    })
    .join('\n');
}

async function analyzeAndAssertZeroViolations(page: Page, label: string, theme: 'light' | 'dark') {
  const results = await new AxeBuilder({ page })
    .withTags(WCAG_AA_TAGS)
    .analyze();
  assert.equal(
    results.violations.length,
    0,
    `无障碍违规（${theme} / ${label}）:\n${formatViolations(label, theme, results.violations)}`,
  );
}

async function waitForTheme(page: Page, theme: 'light' | 'dark') {
  await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme);
}

/**
 * 在指定主题下对全站核心页面、代码与公式长文、打开态弹窗及 404 页执行 WCAG 2.1 AA 零违规扫描。
 * 注意：不关闭、不豁免任何 axe 规则；若存在真实违规需直接修复对应组件或样式。
 */
export async function runA11yAudit(page: Page, theme: 'light' | 'dark') {
  const staticRoutes: Array<{ label: string; path: string; waitFor?: string }> = [
    { label: '首页 /', path: '/' },
    { label: '博客列表 /blog', path: '/blog' },
    { label: '随笔列表 /share', path: '/share' },
    { label: '标签总览 /tags', path: '/tags' },
    { label: '公式长文', path: MATH_ARTICLE, waitFor: '.katex' },
    { label: '代码教程文', path: CODE_ARTICLE, waitFor: '.code-block.is-ready' },
    { label: '长代码折叠文', path: LONG_CODE_ARTICLE, waitFor: '.is-long.is-ready' },
  ];

  for (const route of staticRoutes) {
    await page.goto(route.path);
    await waitForTheme(page, theme);
    if (route.waitFor) {
      await page.locator(route.waitFor).first().waitFor();
    }
    await analyzeAndAssertZeroViolations(page, route.label, theme);
  }

  // 打开态 SearchCommandDialog 扫描
  await page.goto('/');
  await waitForTheme(page, theme);
  await page.locator('[data-slot="search-trigger"]').click();
  await page.locator('[data-slot="search-result"]').first().waitFor();
  await analyzeAndAssertZeroViolations(page, '打开态 SearchCommandDialog', theme);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog[open], [role="dialog"]').count(), 0);

  // 打开态 EmailButton 弹层扫描
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await page.locator('[data-slot="email-copy-button"]').waitFor();
  await analyzeAndAssertZeroViolations(page, '打开态 EmailButton 弹层', theme);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog[open], [role="dialog"]').count(), 0);

  // 404 页扫描
  const notFoundResponse = await page.goto(A11Y_NOT_FOUND_PATH);
  assert.equal(notFoundResponse?.status(), 404, '404 无障碍检测路由未返回 404 状态');
  await waitForTheme(page, theme);
  await page.locator('main h1').waitFor();
  await analyzeAndAssertZeroViolations(page, '404 页面', theme);
}
