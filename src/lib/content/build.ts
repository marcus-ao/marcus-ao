import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseFragment, serialize, type DefaultTreeAdapterMap } from 'parse5';
import { imageVersioner, siteImagePath } from '@/lib/og/og-version';
import {
  isSearchDefaultItem,
  toPagefindRecord,
  toSearchDefaultItem,
  writePagefindIndex,
  type PagefindRecordInput,
} from '@/lib/search/pagefind-index';
import { createTagHref, siteUrl } from '@/lib/config/site';
import { assetStore } from './assets';
import { compiler } from './cache';
import { digest, validateRoutes } from './catalog';
import type { Compiled } from './markdown';
import { postKey, type Post } from './model';
import { readSources } from './source';
import { writeCollection } from './store';
import { stageCollection } from './transaction';

// 目标页清洗后的 ID 要到全部正文编译完成才可知。仅在存在跨页别名时处理 HTML 节点。
function rewriteFragments(body: Compiled, replacements: Map<string, string>) {
  const root = parseFragment(body.contentHtml);
  function visit(node: DefaultTreeAdapterMap['node']) {
    if ('tagName' in node && node.tagName === 'a') {
      const href = node.attrs.find(attr => attr.name === 'href');
      if (href && replacements.has(href.value)) href.value = replacements.get(href.value)!;
    }
    if ('childNodes' in node) node.childNodes.forEach(visit);
  }
  visit(root);
  body.contentHtml = serialize(root);
  body.links = body.links.map(href => replacements.get(href) ?? href);
}

function checkTargets(posts: Post[], bodies: Map<string, Compiled>, assets: string[]) {
  const targets = new Map<string, Set<string> | null>();
  for (const asset of assets) targets.set(asset, null);
  const shell = new Set(['main-content']);
  for (const route of ['/', '/blog', '/share', '/tags']) targets.set(route, shell);
  for (const post of posts) {
    for (const tag of post.tags) targets.set(createTagHref(tag), shell);
    targets.set(post.href, new Set([...shell, ...bodies.get(postKey(post))!.ids]));
  }
  for (const post of posts) {
    const key = postKey(post);
    const body = bodies.get(key)!;
    const replacements = new Map<string, string>();
    for (const link of body.links) {
      const url = new URL(link, post.canonical);
      if (url.origin !== new URL(siteUrl).origin) continue;
      const ids = targets.get(url.pathname);
      if (ids === undefined) throw new Error(key + '.md [href] 未发布的站内目标');
      if (url.hash && ids) {
        let id: string;
        try {
          id = decodeURIComponent(url.hash.slice(1));
        } catch {
          throw new Error(key + '.md [href] 锚点编码错误');
        }
        if (ids.has(id)) continue;
        if (!ids.has('user-content-' + id)) throw new Error(key + '.md [href] 找不到锚点');
        replacements.set(link, link.slice(0, link.indexOf('#') + 1) + 'user-content-' + url.hash.slice(1));
      }
    }
    if (replacements.size) rewriteFragments(body, replacements);
  }
}

/** 检查和发布共用全流程，检查模式在私有暂存目录中结束。 */
export async function buildContent(
  root: string, publish: boolean, previewImages: boolean,
  checkFonts: (posts: Post[], bodies: Iterable<Compiled>) => Promise<void>,
  afterSwitch?: () => Promise<void>,
  writeSearchIndex: (stage: string, records: PagefindRecordInput[]) => Promise<void> = writePagefindIndex,
) {
  return stageCollection(root, async stage => {
    const { files, sources } = await readSources(path.join(root, 'content'));
    if (!sources.length) throw new Error('没有已发布内容，请确认输入目录和状态');
    validateRoutes(sources);
    const data = path.join(stage, 'build/content');
    const assets = await assetStore(root, files, sources, stage, previewImages);
    const articleImage = await imageVersioner();
    const processor = await compiler(root, data, sources);
    const posts: Post[] = [];
    const bodies = new Map<string, Compiled>();
    for (const source of sources) {
      const { post } = source;
      const { href: image } = await assets.resolve(source, { url: post.image, role: 'cover', line: 1 });
      const result = await processor.render(source, ref => assets.resolve(source, ref));
      for (const warning of result.warnings) console.warn(warning);
      bodies.set(postKey(post), result);
      posts.push({ ...post, image, readingTime: result.readingTime, og: articleImage(post) });
    }
    const inventory = assets.inventory();
    checkTargets(posts, bodies, inventory.filter(item => item.origin === 'local').map(item => item.href));
    await checkFonts(posts, bodies.values());
    const resources = JSON.stringify(inventory);
    await writeFile(path.join(data, 'resources.json'), resources, { flag: 'wx' });
    const imageQuery = assets.imageQuery();
    const siteImage = await siteImagePath();
    const manifest = await writeCollection(data, posts, bodies, digest(resources + imageQuery + siteImage));
    const version = { revision: manifest.revision, imageQuery, siteImage };
    await writeFile(path.join(data, 'version.json'), JSON.stringify(version), { flag: 'wx' });
    const searchDefaults = manifest.posts.map(toSearchDefaultItem);
    for (const item of searchDefaults) {
      const href = item.href;
      if (!isSearchDefaultItem(item)) throw new Error('搜索默认条目字段校验失败：' + href);
    }
    await writeFile(path.join(data, 'search-defaults.json'), JSON.stringify(searchDefaults), { flag: 'wx' });
    const searchRecords = manifest.posts.map(post => {
      const compiled = bodies.get(postKey(post));
      return toPagefindRecord(post, compiled?.text ?? '', compiled?.searchKeywords ?? []);
    });
    if (publish) {
      await writeSearchIndex(stage, searchRecords);
    }
    return { manifest, assets: inventory.length, compiled: processor.compiled(), previews: assets.previews };
  }, publish, { afterSwitch });
}
