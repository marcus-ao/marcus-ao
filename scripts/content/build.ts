import { existsSync } from 'node:fs';
import { lstat, readFile, utimes } from 'node:fs/promises';
import { buildContent } from '@/lib/content/build';
import { verifyFonts } from '../media/verify-fonts';
import type { Manifest } from '@/lib/content/catalog';
import type { Resource } from '@/lib/content/assets';

async function staticPaths() {
  const dir = 'build/content/';
  if (!existsSync(dir + 'manifest.json') || !existsSync(dir + 'resources.json')) return '';
  try {
    const manifest: Manifest = JSON.parse(await readFile(dir + 'manifest.json', 'utf8'));
    const resources: Resource[] = JSON.parse(await readFile(dir + 'resources.json', 'utf8'));
    return JSON.stringify([
      manifest.posts.map(post => post.href).sort(),
      manifest.topics.map(topic => topic.tag).sort(),
      resources.filter(item => item.origin === 'local' && item.uses.includes('download')).map(item => item.href),
    ]);
  } catch {
    // 已有清单或资源文件损坏时返回空值，允许刷新流程正常重建并触发重载。
    return '';
  }
}

async function main() {
  // 兼容 pnpm 12 透传的单个前导 `--`（以及 `optimize-images -- --apply` 场景）。
  const rawArgs = process.argv.slice(2);
  const args = rawArgs[0] === '--'
    ? rawArgs.slice(1)
    : rawArgs[0] === '--images' && rawArgs[1] === '--'
      ? ['--images', ...rawArgs.slice(2)]
      : rawArgs;
  const images = args[0] === '--images';
  const publish = images ? args[1] === '--apply' : args[0] === '--write';
  if (args.length !== Number(images) + Number(publish)) {
    throw new Error(images ? '图片预览只接受 --apply，原地覆盖模式已停用' : '只接受 --write 选项');
  }
  const previous = publish && existsSync('.next/dev/lock') ? await staticPaths() : undefined;
  async function reloadRoutes() {
    if (previous === undefined || previous === await staticPaths()) return;
    // Next 开发服务器先用缓存的静态参数响应，再后台刷新。集合改变时通知重读，避免首次访问误报 404。
    const config = 'next.config.ts';
    const stat = await lstat(config);
    if (!stat.isFile()) throw new Error('配置不是常规文件，无法通知开发服务重读路由');
    await utimes(config, stat.atime, new Date());
    console.log('静态路径已变化，请等待开发服务重新就绪后再访问');
  }
  const { manifest, assets, compiled, previews } = await buildContent(process.cwd(), publish, images, verifyFonts, reloadRoutes);
  if (images) {
    if (!previews.length) console.log('没有获准引用的 PNG 或 JPEG，已有 WebP 和固定公共资源保持不变。');
    for (const item of previews) {
      const action = item.webpBytes >= item.originalBytes ? '保留原图'
        : !item.enabled ? '未启用' : publish ? '已发布至本地' : '已启用，仅预览';
      console.log(item.source + ' → ' + item.candidate + '，' + item.originalBytes + ' → ' + item.webpBytes + ' B，' + action);
    }
  }
  const action = publish ? '已刷新' : '已检查';
  console.log(`${action} ${manifest.posts.length} 条公开内容、${assets} 个资源，本次编译 ${compiled} 篇。版本 ${manifest.revision.slice(0, 12)}`);
}

main().catch((error: NodeJS.ErrnoException) => {
  // 文件系统异常会附带本机绝对路径。只显示错误码和相对路径诊断。
  if (error.code === 'EEXIST' && existsSync('build/content-stage')) {
    console.error('生成目录冲突，请检查是否有其他构建或未处理的 build/content-stage 备份');
  } else if (error.code) {
    console.error('内容生成失败，文件系统错误 ' + error.code);
  } else {
    console.error(error.message);
  }
  process.exitCode = 1;
});
