import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PageError from '@/app/error';
import GlobalError from '@/app/global-error';
import NotFound from '@/app/not-found';

function checkNavigation(markup: string) {
  assert.match(markup, /<main[^>]+id="main-content"/);
  assert.equal((markup.match(/<h1\b/g) ?? []).length, 1);
  for (const href of ['/', '/blog', '/share']) {
    assert.ok(markup.includes(`href="${href}"`));
  }
}

test('缺页无需脚本也能跳至正文并打开首页与栏目', () => {
  const html = renderToStaticMarkup(createElement(NotFound));
  checkNavigation(html);
  assert.match(html, /404/);
  assert.doesNotMatch(html, /<button/);
});

for (const Boundary of [PageError, GlobalError]) {
  test(`${Boundary.name} 提供重试且不会把异常详情写入页面`, () => {
    const error = Object.assign(new Error('/private/example.md'), { digest: 'demo-digest' });
    const html = renderToStaticMarkup(createElement(Boundary, { error, reset: assert.fail }));
    checkNavigation(html);
    assert.match(html, /<button[^>]*>Try again<\/button>/);
    assert.match(html, /name="robots" content="noindex"/);
    assert.doesNotMatch(html, /example\.md|demo-digest/);
    if (Boundary === GlobalError) assert.match(html, /<html lang="en".*<body/);
  });
}
