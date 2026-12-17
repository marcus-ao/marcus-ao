import assert from 'node:assert/strict';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { stageCollection } from '@/lib/content/transaction';
import { fixture } from '../fixtures/site';

async function generate(stage: string) {
  await mkdir(join(stage, 'public/content'), { recursive: true });
  await mkdir(join(stage, 'public/pagefind'), { recursive: true });
  await mkdir(join(stage, 'build/content'), { recursive: true });
  await writeFile(join(stage, 'public/content/new.txt'), 'new');
  await writeFile(join(stage, 'public/pagefind/pagefind-entry.json'), '{"version":"new"}');
  await writeFile(join(stage, 'build/content/manifest.json'), 'new');
  return true;
}

test('模拟每个切换步骤失败，正文清单、下载和 Pagefind 索引目录都恢复为同一代', async t => {
  const { root, build, data, text, list } = await fixture(t);
  await build();
  const before = await Promise.all([
    'build/content/manifest.json',
    'public/pagefind/pagefind-entry.json',
    'build/content/downloads/' + data,
  ].map(text));
  for (let fail = 1; fail <= 6; fail++) {
    let step = 0;
    await assert.rejects(stageCollection(root, generate, true, { move: async (from, to) => {
      if (++step === fail) throw new Error('模拟重命名失败');
      await rename(from, to);
    } }), /模拟重命名失败/);
    assert.deepEqual(await Promise.all([
      'build/content/manifest.json',
      'public/pagefind/pagefind-entry.json',
      'build/content/downloads/' + data,
    ].map(text)), before);
    assert.ok(!(await list('build')).includes('content-stage'));
  }
  assert.equal((await build()).compiled, 0);
});

test('回滚也失败时保护唯一备份并阻止另一次发布', async t => {
  const { root, build, data, text } = await fixture(t);
  await build();
  const oldFile = await text('build/content/downloads/' + data);
  let calls = 0;
  await assert.rejects(stageCollection(root, generate, true, { move: async (from, to) => {
    if (++calls > 5) throw new Error('模拟回滚失败');
    await rename(from, to);
  } }), /切换原因：模拟回滚失败；回滚原因：模拟回滚失败.*已保留/);
  await assert.rejects(build(), { code: 'EEXIST' });
  assert.equal(await text('build/content-stage/previous-2/downloads/' + data), oldFile);
  // 只读检查使用独立临时目录，即使发布锁存在也不应被阻塞或修改备份。
  await stageCollection(root, generate, false);
  assert.equal(await text('build/content-stage/previous-2/downloads/' + data), oldFile);
});

test('只读检查不创建公开产物，损坏的批准清单和写入中断都导致失败', async t => {
  const { root, put, build, list } = await fixture(t);
  const before = await list('public');
  await build(false);
  assert.deepEqual(await list('public'), before);
  await put('manifests/asset-approvals.json', 'PRIVATE');
  await assert.rejects(build(), /清单不是合法 JSON/);
  await assert.rejects(stageCollection(root, async stage => {
    await generate(stage);
    throw new Error('模拟写入失败');
  }, true), /模拟写入失败/);
  assert.deepEqual(await list('public'), before);
});

test('下载、正文清单和 Pagefind 目录一起切换，只读检查保持上一代的文件', async t => {
  const { root, build, data, text } = await fixture(t);
  await build();
  const state = () => Promise.all([
    'build/content/manifest.json',
    'public/pagefind/pagefind-entry.json',
    'build/content/downloads/' + data,
  ].map(text));
  const previous = await state();
  await stageCollection(root, generate, false);
  assert.deepEqual(await state(), previous);
  await stageCollection(root, generate, true);
  assert.equal(await text('public/content/new.txt'), 'new');
  assert.equal(await text('public/pagefind/pagefind-entry.json'), '{"version":"new"}');
  assert.equal(await text('build/content/manifest.json'), 'new');
  await assert.rejects(text('build/content/downloads/' + data), { code: 'ENOENT' });
});

test('路由刷新通知失败时还原整批，再次刷新仍能通知，检查模式不通知', async t => {
  const { root, build, data, text } = await fixture(t);
  await build();
  const state = () => Promise.all([
    'build/content/manifest.json',
    'public/pagefind/pagefind-entry.json',
    'build/content/downloads/' + data,
  ].map(text));
  const previous = await state();
  let calls = 0;
  const afterSwitch = async () => {
    calls++;
    assert.equal(await text('public/content/new.txt'), 'new');
    if (calls === 1) throw new Error('模拟配置通知失败');
  };
  await stageCollection(root, generate, false, { afterSwitch });
  assert.equal(calls, 0);
  await assert.rejects(stageCollection(root, generate, true, { afterSwitch }), /模拟配置通知失败/);
  assert.deepEqual(await state(), previous);
  await stageCollection(root, generate, true, { afterSwitch });
  assert.equal(calls, 2);
  assert.equal(await text('public/content/new.txt'), 'new');
});
