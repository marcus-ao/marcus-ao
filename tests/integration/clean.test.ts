import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('清理前验证所有目标的类型与恢复标记，异常时不删除任何文件', async t => {
  const root = await mkdtemp(join(tmpdir(), 'blog-clean-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const file = (name: string) => join(root, name);
  await mkdir(file('scripts/content'), { recursive: true });
  await copyFile('scripts/content/clean.ts', file('scripts/content/clean.ts'));
  const clean = () => spawnSync(process.execPath, ['scripts/content/clean.ts'], { cwd: root, encoding: 'utf8' });
  await mkdir(file('.next'));
  await writeFile(file('.next/marker'), 'previous');
  const pagefindDir = 'public/pagefind';
  await mkdir(file('public'), { recursive: true });
  await writeFile(file(pagefindDir), 'not-a-directory');
  assert.match(clean().stderr, /类型不符/);
  assert.equal(await readFile(file(pagefindDir), 'utf8'), 'not-a-directory');
  await rm(file(pagefindDir));
  await symlink(file('.next'), file(pagefindDir));
  assert.match(clean().stderr, /符号链接/);
  await rm(file(pagefindDir));
  await mkdir(file(pagefindDir), { recursive: true });
  await writeFile(file(pagefindDir + '/pagefind-entry.json'), '{}');
  await mkdir(file('build/content-stage'), { recursive: true });
  assert.match(clean().stderr, /恢复备份/);
  assert.equal(await readFile(file('.next/marker'), 'utf8'), 'previous');
  await rm(file('build/content-stage'), { recursive: true });
  await mkdir(file('build/publish-stage'), { recursive: true });
  assert.match(clean().stderr, /build\/publish-stage/);
  assert.equal(await readFile(file('.next/marker'), 'utf8'), 'previous');
  await rm(file('build/publish-stage'), { recursive: true });
  assert.equal(clean().status, 0);
  for (const name of [pagefindDir + '/pagefind-entry.json', '.next/marker']) {
    await assert.rejects(readFile(file(name)), { code: 'ENOENT' });
  }
});
