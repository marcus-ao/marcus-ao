import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { digest } from '@/lib/content/catalog';
import { buildContent } from '@/lib/content/build';
import type { PagefindRecordInput } from '@/lib/search/pagefind-index';
import { publicationSources } from './publication';

export async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'publish-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const at = (file: string) => join(root, file);
  async function put(file: string, data: string | Buffer) {
    await mkdir(dirname(at(file)), { recursive: true });
    await writeFile(at(file), data);
  }
  const text = (file: string) => readFile(at(file), 'utf8');
  const list = async (file: string) => (await readdir(at(file), { recursive: true })).sort();
  const cover = publicationSources['blog/shared/cover.webp'];
  const data = 'blog/笔记/files/示例 数据.csv' as const;
  const approvals: Record<string, { sha256: string; uses: string[]; webp?: boolean }> = {
    'blog/shared/cover.webp': { sha256: digest(cover), uses: ['cover', 'image'] },
    [data]: { sha256: digest(publicationSources[data]), uses: ['download'] },
    '/pics/nighthawks.webp': { sha256: digest(cover), uses: ['cover'] },
  };
  const approve = () => put('manifests/asset-approvals.json', JSON.stringify(approvals));
  for (const [file, value] of Object.entries(publicationSources)) await put('content/' + file, value);
  await put('public/pics/nighthawks.webp', cover);
  await approve();

  let lastSearchRecords: PagefindRecordInput[] = [];
  async function stubWriteSearchIndex(stage: string, records: PagefindRecordInput[]) {
    lastSearchRecords = records;
    const outDir = join(stage, 'public/pagefind');
    await mkdir(outDir, { recursive: true });
    const entry = {
      version: 'stub',
      languages: {
        'zh-cn': {
          hash: digest(JSON.stringify(records)).slice(0, 12),
          wasm: 'zh-cn',
          page_count: records.length,
        },
      },
    };
    await writeFile(join(outDir, 'pagefind-entry.json'), JSON.stringify(entry), { flag: 'wx' });
    await writeFile(join(outDir, 'pagefind.js'), '// stub pagefind bundle\n', { flag: 'wx' });
  }

  return {
    root,
    at,
    put,
    text,
    list,
    data,
    approvals,
    approve,
    getSearchRecords: () => lastSearchRecords,
    build: (
      publish = true,
      previewImages = false,
      writeSearchIndex?: (stage: string, records: PagefindRecordInput[]) => Promise<void>,
    ) => buildContent(
      root,
      publish,
      previewImages,
      async () => {},
      undefined,
      writeSearchIndex ?? stubWriteSearchIndex,
    ),
  };
}
