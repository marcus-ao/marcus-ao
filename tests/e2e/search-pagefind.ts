import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';

const MATH_ARTICLE = '/blog/optimization-learning-methods-in-deep-learning';

type DebounceProbeWindow = Window & {
  __searchProbe?: {
    retryAppeared: boolean;
    minResultCount: number;
    observer: MutationObserver;
  };
};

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

async function waitForSearchHit(page: Page, expectedHref: string) {
  await page.waitForFunction(
    href => {
      const list = document.querySelector<HTMLElement>('[data-slot="command-list"]');
      if (list?.getAttribute('aria-busy') === 'true') return false;
      const items = [...document.querySelectorAll<HTMLElement>('[data-slot="search-result"]')];
      const hit = items.find(el => el.dataset.href === href);
      return Boolean(hit && hit.querySelector('mark'));
    },
    expectedHref,
  );
}

/** 验证 Email/Search 弹窗互斥、Pagefind 中英文检索与高亮、IME 组合态保护及键盘导航。 */
export async function searchAndEmail(page: Page) {
  await page.goto('/');
  await page.locator('[data-slot="theme-toggle"]').waitFor();
  const email = page.getByRole('button', { name: 'Email', exact: true });
  const copy = page.locator('[data-slot="email-copy-button"]');
  await email.click();
  await expectFocused(copy);
  // Email 弹窗已打开时按 Cmd/Ctrl+K 不得叠开搜索弹窗。
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  assert.equal(await page.locator('[role="dialog"]').count(), 1);
  assert.equal(await page.locator('[data-slot="search-field"]').count(), 0);
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="email-copy-button"][data-state="failed"]').waitFor();
  assert.ok(await page.locator('[data-slot="email-address-input"]').evaluate(el => {
    const input = el as HTMLInputElement;
    return input.readOnly && Boolean(input.value);
  }));
  await page.keyboard.press('Escape');
  await expectFocused(email);
  assert.equal(await page.locator('dialog[open], [role="dialog"]').count(), 0);

  const trigger = page.locator('[data-slot="search-trigger"]');
  const field = page.locator('[data-slot="search-field"]');
  const results = page.locator('[data-slot="search-result"]');
  await trigger.click();
  await expectFocused(field);
  assert.equal(await field.evaluate(el => getComputedStyle(el).outlineStyle), 'none', '搜索输入框聚焦时不应出现外置焦点框');
  await results.first().waitFor();
  assert.ok(await results.count() >= 9, '空查询默认全站列表数量不足');

  const queries: Array<[string, string]> = [
    ['Adam', MATH_ARTICLE],
    ['Adadelta', MATH_ARTICLE],
    ['RMSprop', MATH_ARTICLE],
    ['偏差校正', MATH_ARTICLE],
    ['专家混合模型', '/blog/nlp-series-introduction-basic-core-concepts'],
    ['五人委员会', '/share/250504/america_independence'],
    ['猫粮', '/share/260628/three-common-cat-foods'],
    // 核验可读标题替换后，原公开来源域名、论文编号、标题与 404 原始地址均仍可精准检索到对应文章。
    ['1706.03762', '/blog/what-is-transformer-and-how-it-works'],
    ['datacamp', '/blog/what-is-transformer-and-how-it-works'],
    ['1906.06821', MATH_ARTICLE],
    ['Illustrated Transformer', '/blog/what-is-transformer-and-how-it-works'],
    ['openmlsys', '/blog/computational-graphs-backpropagation'],
  ];
  for (const [query, expectedHref] of queries) {
    await field.fill(query);
    await waitForSearchHit(page, expectedHref);
  }

  // 验证 Safari / macOS 中文 IME 组合态及 compositionend 同帧同步派发 Enter 既不误跳转也不误关闭弹层。
  const urlBeforeIme = page.url();
  await field.dispatchEvent('compositionstart');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  const enterSuppressed = await field.evaluate(el => {
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, cancelable: true }));
    const keyEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    return !el.dispatchEvent(keyEvent);
  });
  assert.equal(enterSuppressed, true, 'compositionend 同帧同步派发 Enter 必须被 justComposedRef 拦截');
  await expectFocused(field);
  assert.equal(await page.locator('[role="dialog"]').count(), 1);
  assert.equal(page.url(), urlBeforeIme);

  // 验证 cmdk combobox ArrowDown 切换选中项 + Enter 导航并自动关闭弹窗。
  await field.fill('deep');
  await page.waitForFunction(() => {
    const list = document.querySelector<HTMLElement>('[data-slot="command-list"]');
    if (list?.getAttribute('aria-busy') === 'true') return false;
    const items = [...document.querySelectorAll<HTMLElement>('[data-slot="search-result"]')];
    return items.length >= 2 && items.some(el => el.querySelector('mark'));
  });
  const firstSelected = await page.locator('[data-slot="search-result"][aria-selected="true"]').getAttribute('data-href');
  assert.ok(firstSelected?.startsWith('/'), '请复核 deep 对应的站内回归样例');
  await page.keyboard.press('ArrowDown');
  const nextSelected = await page.locator('[data-slot="search-result"][aria-selected="true"]').getAttribute('data-href');
  assert.ok(nextSelected?.startsWith('/') && nextSelected !== firstSelected, 'ArrowDown 未切换到下一条候选');
  await page.keyboard.press('Enter');
  await page.waitForURL(url => url.pathname === nextSelected);
  await page.locator('[data-slot="markdown-body"]').waitFor();
  assert.equal(await page.locator('dialog[open], [role="dialog"]').count(), 0);
}

/** 验证全局 Cmd/Ctrl+K 快捷键打开、重复触发不覆盖归还目标及 Escape 焦点归还。 */
export async function searchShortcutAndFocusReturn(page: Page) {
  await page.goto('/');
  const toggle = page.locator('[data-slot="theme-toggle"]');
  await toggle.waitFor();
  await toggle.focus();
  await expectFocused(toggle);

  const shortcut = process.platform === 'darwin' ? 'Meta+k' : 'Control+k';
  await page.keyboard.press(shortcut);
  const field = page.locator('[data-slot="search-field"]');
  await expectFocused(field);

  // 弹窗已打开且焦点移至关闭按钮后，再次按 Cmd/Ctrl+K 不应叠开新弹窗或污染焦点归还目标。
  const closeButton = page.getByRole('button', { name: 'Close search', exact: true });
  await closeButton.focus();
  await page.keyboard.press(shortcut);
  assert.equal(await page.locator('[role="dialog"]').count(), 1);

  await page.keyboard.press('Escape');
  await expectFocused(toggle);
  assert.equal(await page.locator('dialog[open], [role="dialog"]').count(), 0);
}

/** 验证真实 HTTP 503 失败 + Retry 恢复，以及预热 503 失败后不点 Retry 自动恢复与防抖无闪错/无闪空。 */
export async function searchOfflineRecovery(page: Page) {
  // 场景 1：真实 HTTP 503 -> 显示错误与 Retry 按钮 -> 恢复网络并点击 Retry -> 经 &retry=N 绕过模块负缓存成功检索。
  let failAll = true;
  const retryPhaseUrls: string[] = [];
  await page.route('**/pagefind/pagefind.js*', route => {
    retryPhaseUrls.push(route.request().url());
    if (failAll) {
      return route.fulfill({
        status: 503,
        contentType: 'application/javascript; charset=utf-8',
        body: '/* 503 service unavailable */',
      });
    }
    return route.continue();
  });

  const trigger = page.locator('[data-slot="search-trigger"]');
  const field = page.locator('[data-slot="search-field"]');
  const retry = page.locator('[data-slot="search-retry"]');
  try {
    await page.goto('/');
    const initial503 = page.waitForResponse(res =>
      new URL(res.url()).pathname === '/pagefind/pagefind.js' && res.status() === 503);
    await trigger.click();
    await expectFocused(field);
    await initial503;
    await field.fill('Adam');
    await retry.waitFor();

    failAll = false;
    await retry.click();
    await expectFocused(field);
    await waitForSearchHit(page, MATH_ARTICLE);
    assert.equal(await retry.count(), 0);
    assert.ok(retryPhaseUrls.some(url => new URL(url).searchParams.has('retry')), '503 重试恢复必须附带 retry 查询参数');
    await page.keyboard.press('Escape');
    await expectFocused(trigger);
    assert.equal(await page.locator('dialog[open], [role="dialog"]').count(), 0);
  } finally {
    await page.unroute('**/pagefind/pagefind.js*');
  }

  // 场景 2：打开瞬间首次预热遭遇 HTTP 503 -> 确定性观测 preloadFailed 提交 -> 不点 Retry 直接自动恢复 -> 切词防抖零闪错零闪空。
  let phase: 'fail-preload' | 'hold-recovery' | 'live' = 'fail-preload';
  let releaseRecovery!: () => void;
  const recoveryGate = new Promise<void>(resolve => {
    releaseRecovery = resolve;
  });

  await page.route('**/pagefind/pagefind.js*', async route => {
    if (phase === 'fail-preload') {
      phase = 'hold-recovery';
      return route.fulfill({
        status: 503,
        contentType: 'application/javascript; charset=utf-8',
        body: '/* 503 transient preload */',
      });
    }
    if (phase === 'hold-recovery') {
      await recoveryGate;
      phase = 'live';
    }
    return route.continue();
  });

  try {
    await page.goto('/blog');
    const preload503 = page.waitForResponse(res =>
      new URL(res.url()).pathname === '/pagefind/pagefind.js' && res.status() === 503);
    await trigger.click();
    await expectFocused(field);
    await preload503;

    // 输入关键词后，预热失败状态会在恢复请求放行前确定性呈现 Retry 提示；此时不点 Retry，放行网络自动恢复。
    await field.fill('Adam');
    await retry.waitFor();
    releaseRecovery();

    await waitForSearchHit(page, MATH_ARTICLE);
    assert.equal(await retry.count(), 0);

    // 监听下一次防抖查询窗口内的 DOM 变更，验证绝不闪现 Retry 按钮且结果列表不闪空。
    await page.evaluate(() => {
      const list = document.querySelector('[data-slot="command-list"]');
      if (!list) throw new Error('缺少搜索结果列表容器');
      const state = {
        retryAppeared: Boolean(document.querySelector('[data-slot="search-retry"]')),
        minResultCount: document.querySelectorAll('[data-slot="search-result"]').length,
        observer: null as unknown as MutationObserver,
      };
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-slot="search-retry"]')) state.retryAppeared = true;
        const count = document.querySelectorAll('[data-slot="search-result"]').length;
        if (count < state.minResultCount) state.minResultCount = count;
      });
      state.observer = observer;
      observer.observe(list, { childList: true, subtree: true });
      (window as DebounceProbeWindow).__searchProbe = state;
    });

    await field.fill('RMSprop');
    await waitForSearchHit(page, MATH_ARTICLE);

    const probe = await page.evaluate(() => {
      const state = (window as DebounceProbeWindow).__searchProbe;
      state?.observer.disconnect();
      return state ? { retryAppeared: state.retryAppeared, minResultCount: state.minResultCount } : null;
    });
    assert.ok(probe, '防抖探针未就绪');
    assert.equal(probe.retryAppeared, false, '防抖期间不应再次闪现预热失败错误');
    assert.ok(probe.minResultCount > 0, '防抖期间搜索列表不应闪空');

    await page.keyboard.press('Escape');
    await expectFocused(trigger);
    assert.equal(await page.locator('dialog[open], [role="dialog"]').count(), 0);
  } finally {
    releaseRecovery();
    await page.unroute('**/pagefind/pagefind.js*');
  }
}
