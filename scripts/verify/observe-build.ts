// 仅由 measure-build 的 --import 加载。一个事件一行，进程和工作线程共享同一计数文件。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = process.env.BLOG_PROBE_ROOT;
const log = process.env.BLOG_PROBE_LOG;
if (!root || !log) throw new Error('请从 measure-build 启动计数器');
const probeRoot = root;
const probeLog = log;

if (/\/(?:next\/dist\/|(?:\.bin\/)?next$)/.test((process.argv[1] ?? '').replaceAll('\\', '/'))) {
  process.env.BLOG_PROBE_PHASE = 'next';
}
const phase = process.env.BLOG_PROBE_PHASE || 'prepare';
const prefix = path.join(probeRoot, 'content') + path.sep;

function record(kind: string, key = '') {
  const hash = key ? createHash('sha256').update(key).digest('hex') : '';
  fs.appendFileSync(probeLog, [phase, kind, hash].join(' ') + '\n');
}

record('process');
channel('blog:compile').subscribe((message: unknown) => {
  if (message === null) record('probe');
  else if (typeof message === 'string') record('compile', message);
});

function inspectRead(file: unknown, kind: string) {
  const raw = file instanceof URL ? fileURLToPath(file) : Buffer.isBuffer(file) ? file.toString() : file;
  if (typeof raw !== 'string') return;
  const relative = path.relative(probeRoot, path.resolve(raw)).split(path.sep).join('/');
  if (relative.startsWith('content/') && relative.endsWith('.md')) {
    record(kind, relative);
    // 与历史计数的口径保持一致，仅统计绝对字符串路径的同步读取。
    if (kind === 'sync' && typeof file === 'string' && file.startsWith(prefix)) record('legacy');
  } else if (relative.startsWith('build/content/')) {
    record('generated-' + kind, relative);
  }
}

function patchMethod<T extends object, K extends keyof T>(
  api: T,
  method: K,
  kind: string,
) {
  const original = api[method] as (...args: unknown[]) => unknown;
  const wrapped = function (this: unknown, file: unknown, ...args: unknown[]) {
    inspectRead(file, kind);
    return original.call(this, file, ...args);
  };
  api[method] = wrapped as T[K];
}

patchMethod(fs, 'readFileSync', 'sync');
patchMethod(fs, 'readFile', 'callback');
patchMethod(fs.promises, 'readFile', 'promise');
patchMethod(fs, 'createReadStream', 'stream');
syncBuiltinESMExports();
