import assert from 'node:assert/strict';
import test from 'node:test';
import {
  armListScrollRestore,
  armListScrollTop,
  canRestoreSectionReturn,
  clearListScrollSnapshot,
  clearNavReturnSection,
  computeRestoredScrollY,
  consumePendingListScrollRestore,
  getListScrollSnapshot,
  getNavReturnSection,
  isListPath,
  isPlainPrimaryClick,
  isSafeCardHref,
  parentSectionForArticle,
  resetListScrollStateForTests,
  saveListScrollSnapshot,
  syncNavigationPath,
} from '@/lib/utils/list-scroll';

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
    raw: data,
  };
}

function createBrokenStorage() {
  return {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
}

test('路径白名单与修饰键点击判断严格拦截非法值', () => {
  assert.equal(isListPath('/blog'), true);
  assert.equal(isListPath('/share'), true);
  assert.equal(isListPath('/tags/NLP'), true);
  assert.equal(isListPath('/'), false);
  assert.equal(isListPath('/tags'), false);
  assert.equal(isListPath('/blog/post'), false);
  assert.equal(isListPath('/blog?x=1'), false);
  assert.equal(isListPath('/blog#top'), false);
  assert.equal(isListPath('/tags/../blog'), false);

  assert.equal(parentSectionForArticle('/blog/demo'), '/blog');
  assert.equal(parentSectionForArticle('/share/260628/cat'), '/share');
  assert.equal(parentSectionForArticle('/blog'), null);
  assert.equal(parentSectionForArticle('/tags/NLP'), null);

  assert.equal(isSafeCardHref('/blog/demo'), true);
  assert.equal(isSafeCardHref('/share/a/b'), true);
  assert.equal(isSafeCardHref('https://evil.example/blog/demo'), false);
  assert.equal(isSafeCardHref('/blog/../etc'), false);

  const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  assert.equal(isPlainPrimaryClick(plain), true);
  assert.equal(isPlainPrimaryClick({ ...plain, button: 1 }), false);
  assert.equal(isPlainPrimaryClick({ ...plain, metaKey: true }), false);
  assert.equal(isPlainPrimaryClick({ ...plain, ctrlKey: true }), false);
  assert.equal(isPlainPrimaryClick({ ...plain, shiftKey: true }), false);
  assert.equal(isPlainPrimaryClick({ ...plain, altKey: true }), false);
  assert.equal(isPlainPrimaryClick({ ...plain, defaultPrevented: true }), false);
});

test('连续翻篇保持最初离开栏目记录，跨栏/首页/搜索则清除顶栏返回态', () => {
  resetListScrollStateForTests();
  const storage = createMemoryStorage();
  saveListScrollSnapshot('/blog', {
    scrollY: 920,
    cardHref: '/blog/article-a',
    cardTopOffset: 180,
    viewportWidth: 1280,
  }, storage);

  assert.equal(getNavReturnSection(), '/blog');
  assert.equal(canRestoreSectionReturn('/blog/article-a', '/blog', storage), true);

  // 通过上一篇/下一篇跳至同栏目另一篇文章，保留最初的 /blog 返回资格。
  syncNavigationPath('/blog/article-b');
  assert.equal(canRestoreSectionReturn('/blog/article-b', '/blog', storage), true);
  assert.equal(canRestoreSectionReturn('/blog/article-b', '/share', storage), false);

  // 跨栏目跳转到 /share/c，自动清除 /blog 返回资格。
  syncNavigationPath('/share/c');
  assert.equal(getNavReturnSection(), null);
  assert.equal(canRestoreSectionReturn('/blog/article-b', '/blog', storage), false);

  // 从 /tags/NLP 点击文章不激活顶栏 /blog 返回资格，但保留 /tags/NLP 快照供浏览器后退使用。
  saveListScrollSnapshot('/tags/NLP', {
    scrollY: 420,
    cardHref: '/blog/article-a',
    cardTopOffset: 120,
    viewportWidth: 1280,
  }, storage);
  assert.equal(getNavReturnSection(), null);
  assert.equal(canRestoreSectionReturn('/blog/article-a', '/blog', storage), false);
  assert.deepEqual(getListScrollSnapshot('/tags/NLP', storage)?.scrollY, 420);

  // 全局搜索显式清空返回态。
  saveListScrollSnapshot('/blog', {
    scrollY: 600,
    cardHref: '/blog/article-a',
    cardTopOffset: 150,
    viewportWidth: 1280,
  }, storage);
  clearNavReturnSection();
  assert.equal(canRestoreSectionReturn('/blog/article-a', '/blog', storage), false);
});

test('一次性恢复意图消费即清，损坏存储与隐私模式安全降级', () => {
  resetListScrollStateForTests();
  const broken = createBrokenStorage();
  saveListScrollSnapshot('/blog', {
    scrollY: 750,
    cardHref: '/blog/demo',
    cardTopOffset: 100,
    viewportWidth: 1280,
  }, broken);

  armListScrollRestore('/blog');
  const first = consumePendingListScrollRestore('/blog', broken);
  assert.equal(first?.mode, 'snapshot');
  if (first?.mode === 'snapshot') {
    assert.equal(first.snapshot.scrollY, 750);
  }
  assert.equal(consumePendingListScrollRestore('/blog', broken), null);

  armListScrollTop('/blog');
  assert.deepEqual(consumePendingListScrollRestore('/blog', broken), { mode: 'top' });
  assert.equal(consumePendingListScrollRestore('/blog', broken), null);

  clearListScrollSnapshot('/blog', broken);
  assert.equal(getListScrollSnapshot('/blog', broken), null);

  // 注入脏 JSON 与非法字段时应过滤不抛出。
  const tampered = createMemoryStorage();
  tampered.setItem('marcus-list-scroll:v1', JSON.stringify({
    '/blog': { scrollY: -50, cardHref: 'javascript:alert(1)', cardTopOffset: 0, viewportWidth: 1280 },
    '/evil': { scrollY: 100, cardHref: '/blog/a', cardTopOffset: 0, viewportWidth: 1280 },
    '/share': { scrollY: 320.4, cardHref: '/share/ok', cardTopOffset: 40.6, viewportWidth: 1280 },
  }));
  assert.equal(getListScrollSnapshot('/blog', tampered), null);
  assert.equal(getListScrollSnapshot('/evil', tampered), null);
  assert.deepEqual(getListScrollSnapshot('/share', tampered), {
    scrollY: 320,
    cardHref: '/share/ok',
    cardTopOffset: 41,
    viewportWidth: 1280,
  });
});

test('同宽按像素还原，跨断点按原卡片视口偏移锚定并夹紧边界', () => {
  const snapshot = {
    scrollY: 900,
    cardHref: '/blog/scrapy',
    cardTopOffset: 200,
    viewportWidth: 1280,
  };
  // 视口宽度变化 <= 16px：按原 scrollY 精确还原。
  assert.equal(computeRestoredScrollY({
    snapshot,
    currentViewportWidth: 1272,
    maxScroll: 1800,
    cardDocumentTop: 1400,
  }), 900);

  // 视口宽度明显变化（如桌面切手机）：按原卡片文档位置减去离开前视口偏移还原。
  assert.equal(computeRestoredScrollY({
    snapshot,
    currentViewportWidth: 390,
    maxScroll: 3000,
    cardDocumentTop: 1650,
  }), 1450);

  // 超出最大可滚动高度或负值时严格夹紧。
  assert.equal(computeRestoredScrollY({
    snapshot,
    currentViewportWidth: 1280,
    maxScroll: 500,
    cardDocumentTop: 1100,
  }), 500);
  assert.equal(computeRestoredScrollY({
    snapshot: { ...snapshot, cardTopOffset: 500 },
    currentViewportWidth: 390,
    maxScroll: 2000,
    cardDocumentTop: 200,
  }), 0);
});
