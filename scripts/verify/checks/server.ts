import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export async function withServer(verify: (origin: URL) => Promise<void>) {
  const child = spawn(process.execPath, [
    require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', '0',
  ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', NO_COLOR: '1' } });
  // 404 也可能伴随框架内部反复匹配或监听器警告，不能只凭状态码通过验收。
  let diagnostics = false;
  child.stderr.on('data', (chunk: Buffer) => {
    process.stderr.write(chunk);
    if (chunk.toString().trim()) diagnostics = true;
  });
  const stop = () => child.kill('SIGTERM');
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const origin = await new Promise<URL>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('本地生产服务启动超时')), 30000);
      timer.unref();
      let log = '';
      child.once('error', reject);
      child.once('exit', () => reject(new Error('本地生产服务提前退出')));
      child.stdout.on('data', (chunk: Buffer) => {
        log = (log + chunk).slice(-4096);
        const address = log.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (address && log.includes('Ready in')) {
          clearTimeout(timer);
          resolve(new URL(address[0]));
        }
      });
    });
    await verify(origin);
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      stop();
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    }
  }
  if (diagnostics) throw new Error('生产服务存在诊断输出，请先检查上方日志');
}
