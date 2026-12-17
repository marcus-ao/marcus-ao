import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const files = new Set(['tsconfig.tsbuildinfo']);
const targets = ['.next', 'out', 'public/content', 'public/pagefind', 'build/content', ...files];
const stat = (name: string) => fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });

// 先检查全部父目录和恢复标记，再删除可再生成的文件。保留用户字体源及其他构建工具的产物。
for (const name of ['public', 'build', ...targets]) {
  const info = stat(name);
  if (!info) continue;
  if (info.isSymbolicLink()) throw new Error(name + ' 是符号链接，拒绝清理');
  if (files.has(name) ? !info.isFile() : !info.isDirectory()) throw new Error(name + ' 类型不符，拒绝清理');
}
for (const name of ['build/content-stage', 'build/font-split-stage', 'build/publish-stage']) {
  if (stat(name)) throw new Error(name + ' 可能有进行中的构建或恢复备份，请先检查');
}
for (const name of targets) {
  if (!stat(name)) continue;
  fs.rmSync(path.join(root, name), { recursive: !files.has(name) });
  console.log('已清理 ' + name);
}
