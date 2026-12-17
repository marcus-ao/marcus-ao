import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { themeColors, themeScript, themeSettings } from '@/lib/config/theme';

test('同步主题初始化只依赖浏览器接口，系统、显式选择、坏值和存储拒绝均能执行', () => {
  const source = themeScript();
  assert.doesNotMatch(source, /<\/script|eval\s*\(|new Function/i);
  for (const dark of [false, true]) {
    for (const value of [null, 'dark', 'light', 'broken', '', 'denied']) {
      const root = { dataset: { theme: '' }, style: { colorScheme: '' } };
      const meta: { name?: string; content?: string }[] = [];
      let removed = false;
      const document = {
        documentElement: root,
        querySelector: () => meta[0],
        createElement: () => ({}),
        head: { appendChild: (node: object) => meta.push(node) },
      };
      const window = {
        matchMedia: (query: string) => ({ matches: dark && query === themeSettings.query }),
        get localStorage() {
          if (value === 'denied') throw new Error('存储不可用');
          return {
            getItem: (key: string) => key === themeSettings.key ? value : null,
            removeItem: (key: string) => { removed = key === themeSettings.key; },
          };
        },
      };
      runInNewContext(source, { document, window });
      const expected = value === 'light' || value === 'dark' ? value : dark ? 'dark' : 'light';
      assert.equal(root.dataset.theme, expected);
      assert.equal(root.style.colorScheme, expected);
      assert.equal(removed, value === 'broken' || value === '');
      assert.deepEqual(meta, [{ name: 'theme-color', content: themeColors[expected] }]);
    }
  }
});

test('静态清单、首屏色与两种主题的页面背景同步', async () => {
  const manifest = JSON.parse(await readFile('public/site.webmanifest', 'utf8'));
  assert.equal(manifest.theme_color, themeColors.light);
  assert.equal(manifest.background_color, themeColors.light);
  const css = await readFile('src/styles/globals.css', 'utf8');
  const color = (selector: string) => css.split(selector + ' {')[1]?.split('}')[0]?.match(/--background:\s*([^;]+);/)?.[1];
  assert.equal(color(':root'), themeColors.light);
  assert.equal(color("[data-theme='dark']"), themeColors.dark);
});
