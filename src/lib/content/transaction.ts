import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { ensureDirectory } from './assets';

export async function exists(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return null;
  }
}

type Move = (from: string, to: string) => Promise<void>;
type SwitchOptions = { move?: Move; afterSwitch?: () => Promise<void> };

/** 发布模式以固定暂存目录作互斥锁；只读检查使用独立临时目录，不阻塞写锁或残留锁目录。 */
export async function stageCollection<T>(
  root: string, generate: (stage: string) => Promise<T>, publish: boolean,
  { move = rename, afterSwitch }: SwitchOptions = {},
): Promise<T> {
  const build = path.join(root, 'build');
  await ensureDirectory(path.join(root, 'public'));
  await mkdir(build, { recursive: true });
  await ensureDirectory(build);
  const work = publish ? path.join(build, 'content-stage') : await mkdtemp(path.join(build, 'content-check-'));
  const stage = path.join(work, 'next');
  if (publish) await mkdir(work);
  let keep = false;
  let switching = false;
  let aborted: NodeJS.Signals | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    aborted = signal;
    // 切换窗口外可直接中止，避免只读检查或生成阶段残留目录；切换期间等待本批完成或回滚。
    if (!switching) {
      rm(work, { recursive: true, force: true }).catch(() => {}).finally(() => {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        process.kill(process.pid, signal);
      });
    }
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    await mkdir(stage);
    const result = await generate(stage);
    if (!publish) return result;
    const undo: [string, string][] = [];
    const targets = [
      { path: 'public/content', kind: 'dir' },
      { path: 'public/pagefind', kind: 'dir' },
      { path: 'build/content', kind: 'dir' },
    ] as const;
    switching = true;
    try {
      for (const [index, target] of targets.entries()) {
        const src = path.join(stage, target.path);
        const dest = path.join(root, target.path);
        const backup = path.join(work, 'previous-' + index);
        const old = await exists(dest);
        if (old) {
          if (target.kind === 'dir' ? !old.isDirectory() : !old.isFile()) {
            throw new Error(target.path + ' 不是常规文件或目录');
          }
          await move(dest, backup);
          undo.push([backup, dest]);
        }
        await move(src, dest);
        undo.push([dest, src]);
      }
      // 路由集合变化时开发服务需要重读。如果通知失败，回滚后重试仍能检测到路径差异。
      await afterSwitch?.();
    } catch (error) {
      try {
        for (const [from, to] of undo.reverse()) await move(from, to);
      } catch (rollbackError) {
        keep = true;
        const primary = error instanceof Error ? error.message : String(error);
        const secondary = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        throw new Error(
          `回滚失败（切换原因：${primary}；回滚原因：${secondary}）。已保留 build/content-stage，检查 previous-* 备份后再继续`,
          { cause: { error, rollbackError } },
        );
      }
      throw error;
    } finally {
      switching = false;
    }
    return result;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (!keep) await rm(work, { recursive: true, force: true });
    if (aborted) process.kill(process.pid, aborted);
  }
}
