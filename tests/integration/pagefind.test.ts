import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import { extractPublicLinkSearchTerms } from '@/lib/utils/content-link';
import { writePagefindIndex } from '@/lib/search/pagefind-index';
import { fixture } from '../fixtures/site';

const MIME_MAP: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
};

test('真实 Pagefind 构建生成单一 zh-cn 单库索引，中英文混检精准命中且零草稿/撤稿泄漏', async t => {
  const { root, put, text, build } = await fixture(t);

  // 在隔离沙盒中补充中英文双语文章、草稿与撤稿词条验证。
  await put(
    'content/blog/bilingual-en.md',
    [
      '---',
      'status: published',
      'title: Deep Learning Optimizers',
      'description: Notes on Adam and RMSprop.',
      'date: 2024-03-04',
      'locale: en-US',
      'tags: [AI, Optimizer]',
      '---',
      '',
      'Adam combines momentum with adaptive learning rates and bias correction.',
    ].join('\n'),
  );
  await put(
    'content/share/bilingual-zh.md',
    [
      '---',
      'status: published',
      'title: 专家混合模型笔记',
      'description: 关于偏差校正与猫粮选购的中文记录。',
      'date: 2024-03-05',
      'locale: zh-CN',
      'tags: [模型, 生活]',
      '---',
      '',
      '这里讨论专家混合模型、偏差校正，以及五人委员会的历史背景。',
    ].join('\n'),
  );
  await put(
    'content/blog/ref-search-sample.md',
    [
      '---',
      'status: published',
      'title: Attention & Optimization References',
      'description: Offline reference search test fixture.',
      'date: 2024-03-06',
      'locale: zh-CN',
      'tags: [AI]',
      '---',
      '',
      '正文介绍注意力机制与优化方法。',
      '',
      '## Reference',
      '',
      '[The Illustrated Transformer](https://jalammar.example.org/illustrated-transformer/)',
      '',
      '[Attention Paper](https://arxiv.example.org/pdf/1706.03762?token=SIGNED_SECRET_TOKEN#private-frag)',
      '',
      '[DataCamp Guide](https://www.datacamp.example/tutorial/transformer)',
      '',
      '[Optimization Survey](https://arxiv.example.org/abs/1906.06821)',
      '',
      '[https://openmlsys.github.io/appendix/gradient_descent.html](https://openmlsys.github.io/appendix/gradient_descent.html)',
    ].join('\n'),
  );
  await put(
    'content/blog/secret-draft.md',
    [
      '---',
      'status: draft',
      'title: Secret Draft Only',
      'description: Never publish',
      'date: 2024-03-06',
      'tags: [Private]',
      '---',
      '',
      'SECRET_DRAFT_TOKEN_9981',
    ].join('\n'),
  );

  // 调用默认真实 writePagefindIndex（Rust 索引构建器）。
  await build(true, false, writePagefindIndex);

  const entry = JSON.parse(await text('public/pagefind/pagefind-entry.json')) as {
    languages: Record<string, { page_count: number }>;
  };
  assert.deepEqual(Object.keys(entry.languages), ['zh-cn']);
  assert.equal(entry.languages['zh-cn']?.page_count, 6);

  const defaults = JSON.parse(await text('build/content/search-defaults.json')) as Array<{ href: string }>;
  assert.equal(defaults.length, 6);
  assert.ok(!JSON.stringify(defaults).includes('SECRET_DRAFT_TOKEN_9981'));

  // 启动极简本地静态 HTTP 服务并通过真实浏览器加载 /pagefind/pagefind.js 执行中英文混检。
  const pagefindDir = join(root, 'public/pagefind');
  const files = await readdir(pagefindDir, { recursive: true });
  assert.ok(files.includes('pagefind.js'));

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html lang="en"><body><h1>Pagefind Test</h1></body></html>');
      return;
    }
    if (!reqUrl.pathname.startsWith('/pagefind/')) {
      res.writeHead(404).end();
      return;
    }
    const rel = reqUrl.pathname.slice('/pagefind/'.length);
    if (rel.includes('..') || rel.includes('\\')) {
      res.writeHead(400).end();
      return;
    }
    try {
      const data = await readFile(join(pagefindDir, rel));
      const ext = rel.slice(rel.lastIndexOf('.'));
      res.writeHead(200, { 'content-type': MIME_MAP[ext] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/`);

  const searchResults = await page.evaluate(async () => {
    const modulePath = '/pagefind/pagefind.js';
    const pf = await import(modulePath) as {
      options: (opts: { basePath: string }) => Promise<void>;
      init: () => Promise<void>;
      search: (term: string) => Promise<{ results: Array<{ data: () => Promise<{ url: string; excerpt: string }> }> }>;
      destroy?: () => Promise<void>;
    };
    await pf.options({ basePath: '/pagefind/' });
    await pf.init();
    const out: Record<string, Array<{ url: string; excerpt: string }>> = {};
    const terms: Array<[string, string]> = [
      ['adam', 'Adam'],
      ['bias', '偏差校正'],
      ['moe', '专家混合模型'],
      ['committee', '五人委员会'],
      ['draft', 'SECRET_DRAFT_TOKEN_9981'],
      ['retracted', 'DRAFT_ONLY'],
      ['arxiv1706', '1706.03762'],
      ['datacamp', 'datacamp'],
      ['arxiv1906', '1906.06821'],
      ['illustrated', 'Illustrated Transformer'],
      ['openmlsys', 'openmlsys'],
      ['signedToken', 'SIGNED_SECRET_TOKEN'],
      ['privateFrag', 'private-frag'],
    ];
    for (const [key, term] of terms) {
      const res = await pf.search(term);
      const data = await Promise.all(res.results.map(r => r.data()));
      out[key] = data.map(d => ({ url: d.url, excerpt: d.excerpt }));
    }
    await pf.destroy?.();
    return out;
  });

  assert.ok(searchResults.adam?.some(hit => hit.url === '/blog/bilingual-en' && hit.excerpt.includes('<mark>')));
  assert.ok(searchResults.bias?.some(hit => hit.url === '/share/bilingual-zh' && hit.excerpt.includes('<mark>')));
  assert.ok(searchResults.moe?.some(hit => hit.url === '/share/bilingual-zh'));
  assert.ok(searchResults.committee?.some(hit => hit.url === '/share/bilingual-zh' && hit.excerpt.includes('<mark>')));
  assert.equal(searchResults.draft?.length, 0);
  assert.equal(searchResults.retracted?.length, 0);
  for (const key of ['arxiv1706', 'datacamp', 'arxiv1906', 'illustrated', 'openmlsys'] as const) {
    assert.ok(
      searchResults[key]?.some(hit => hit.url === '/blog/ref-search-sample' && hit.excerpt.includes('<mark>')),
      `真实 Pagefind 检索 ${key} 未命中目标文献或摘要缺少高亮`,
    );
  }
  for (const forbidden of ['signedToken', 'privateFrag'] as const) {
    assert.equal(searchResults[forbidden]?.length, 0, `不得索引敏感查询参数或片段: ${forbidden}`);
  }
  assert.deepEqual(
    extractPublicLinkSearchTerms([
      'https://secretuser:secretpass@private.example.invalid/pdf/1706.03762',
      'https://localhost:3000/secret',
    ]),
    [],
    '带凭据或本机地址必须被检索词提取器彻底丢弃',
  );
});
