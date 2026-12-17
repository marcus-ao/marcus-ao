import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { R2MediaEntry, R2MediaKind } from '@/lib/content/assets';
import { PROJECT_ROOT } from '@/lib/config/paths';
import { compareKeys } from '@/lib/content/paths';

export type LocalAssetUse = 'image' | 'cover' | 'download' | 'static';
export type LocalAssetApproval = {
  sha256: string;
  sourceSha256?: string;
  uses: LocalAssetUse[];
  width?: number;
  height?: number;
  bytes?: number;
  webp?: boolean;
};

export type ObsidianManagedEntry = {
  postKey: string;
  vaultRelativeHash: string;
  publishedAt: string;
};

export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif']);

export type NonImageMediaSpec = {
  kind: Exclude<R2MediaKind, 'image' | 'animated-image'>;
  mime: string;
  origin: 'asset' | 'sandbox';
  forceR2: boolean;
};

const NON_IMAGE_SPECS = new Map<string, NonImageMediaSpec>([
  ['.mp4', { kind: 'video', mime: 'video/mp4', origin: 'asset', forceR2: true }],
  ['.webm', { kind: 'video', mime: 'video/webm', origin: 'asset', forceR2: true }],
  ['.html', { kind: 'html-sandbox', mime: 'text/html', origin: 'sandbox', forceR2: true }],
  ['.pdf', { kind: 'pdf', mime: 'application/pdf', origin: 'asset', forceR2: false }],
  ['.csv', { kind: 'download', mime: 'text/csv', origin: 'asset', forceR2: false }],
  ['.json', { kind: 'download', mime: 'application/json', origin: 'asset', forceR2: false }],
  ['.xml', { kind: 'download', mime: 'application/xml', origin: 'asset', forceR2: false }],
]);

export function inferNonImageMediaSpec(ext: string): NonImageMediaSpec | undefined {
  return NON_IMAGE_SPECS.get(ext.toLowerCase());
}

/** 校验 .pdf / .mp4 / .webm 非图片附件的文件头魔数，拒绝后缀伪装文件（纯 TS 零外部二进制依赖）。 */
export function assertNonImageMagicBytes(ext: string, bytes: Uint8Array, label: string): void {
  const normalizedExt = ext.toLowerCase();
  if (normalizedExt === '.pdf') {
    const isPdf = bytes.length >= 5
      && bytes[0] === 0x25
      && bytes[1] === 0x50
      && bytes[2] === 0x44
      && bytes[3] === 0x46
      && bytes[4] === 0x2d;
    if (!isPdf) {
      throw new Error(`[media] PDF 文件头魔数校验失败（缺少 %PDF- 签名）：${label}`);
    }
    return;
  }
  if (normalizedExt === '.mp4') {
    if (bytes.length < 12) {
      throw new Error(`[media] MP4 文件头长度不足，拒绝伪装文件：${label}`);
    }
    const isFtyp = bytes[4] === 0x66
      && bytes[5] === 0x74
      && bytes[6] === 0x79
      && bytes[7] === 0x70;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const boxSize = view.getUint32(0, false);
    let validBoxSize = boxSize >= 12 && boxSize <= bytes.length;
    if (boxSize === 1 && bytes.length >= 20) {
      const largeSize = view.getUint32(8, false) * 0x1_0000_0000 + view.getUint32(12, false);
      validBoxSize = Number.isSafeInteger(largeSize) && largeSize >= 20 && largeSize <= bytes.length;
    }
    if (!isFtyp || !validBoxSize) {
      throw new Error(`[media] MP4 文件头魔数校验失败（缺少有效 ftyp 容器盒）：${label}`);
    }
    return;
  }
  if (normalizedExt === '.webm') {
    const isEbml = bytes.length >= 4
      && bytes[0] === 0x1a
      && bytes[1] === 0x45
      && bytes[2] === 0xdf
      && bytes[3] === 0xa3;
    if (!isEbml) {
      throw new Error(`[media] WebM 文件头魔数校验失败（缺少 EBML 魔数 1A 45 DF A3）：${label}`);
    }
  }
}

export const NON_IMAGE_PRIVACY_WARNING =
  '⚠️ 隐私提示：自动元数据脱敏仅覆盖图片，视频（.mp4/.webm）与 PDF 不会自动剥离 GPS/设备/作者等元数据；发布前请使用 `ffmpeg -map_metadata -1 -c copy` 或 `exiftool` 自行清理。';

/** 构造不可变 R2 对象 Key：`media/<dir>/<stem>.<sha8>.<ext>` 或 `sandbox/<dir>/<stem>.<sha8>.<ext>`。 */
export function buildMediaR2Key(logicalKey: string, sha256: string, origin: 'asset' | 'sandbox' = 'asset'): string {
  const normalized = logicalKey.normalize('NFC');
  const dir = path.posix.dirname(normalized);
  const ext = path.posix.extname(normalized);
  const stem = path.posix.basename(normalized, ext);
  const prefix = origin === 'sandbox' ? 'sandbox' : 'media';
  const hashedName = `${stem}.${sha256.slice(0, 8)}${ext}`;
  return dir === '.' ? `${prefix}/${hashedName}` : `${prefix}/${dir}/${hashedName}`;
}

/** 仅加载仓库根目录的 `.env.local`（若存在），不覆盖已由命令行或外部环境注入的变量。 */
export function loadLocalEnvIfPresent(root = PROJECT_ROOT) {
  const envFile = path.join(root, '.env.local');
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** 兼容 pnpm 12 `pnpm run <script> -- --flag` 透传的单个前导 `--`，保留后续 `--` 作为位置参数分隔符。 */
export function normalizeCliArgs(argv: readonly string[] = process.argv.slice(2)): string[] {
  return argv[0] === '--' ? argv.slice(1) : [...argv];
}

/** 通过同目录临时文件 + rename 原子落盘文本，杜绝中途损坏目标文件。 */
export async function writeAtomicText(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tempFile = path.join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  try {
    await writeFile(tempFile, content, { encoding: 'utf8', flag: 'wx' });
    await rename(tempFile, filePath);
  } catch (error) {
    await unlink(tempFile).catch(() => {});
    throw error;
  }
}

/** 通过同目录临时文件 + rename 原子落盘二进制文件。 */
export async function writeAtomicBytes(filePath: string, bytes: Uint8Array): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tempFile = path.join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  try {
    await writeFile(tempFile, bytes, { flag: 'wx' });
    await rename(tempFile, filePath);
  } catch (error) {
    await unlink(tempFile).catch(() => {});
    throw error;
  }
}

/** 按键名字典序确定性序列化 JSON 对象，消除无意义的 diff 抖动。 */
export function serializeSortedRecord<T>(record: Record<string, T>): string {
  const sorted: Record<string, T> = {};
  for (const key of Object.keys(record).sort(compareKeys)) {
    const value = record[key];
    if (value !== undefined) sorted[key] = value;
  }
  return JSON.stringify(sorted, null, 2) + '\n';
}

export async function readJsonFileOrDefault<T>(filePath: string, fallback: T): Promise<T> {
  let stat;
  try {
    stat = await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw error;
  }
  if (!stat.isFile()) throw new Error(`${filePath} 必须为普通文件，拒绝符号链接`);
  return JSON.parse(await readFile(filePath, 'utf8')) as T;
}

export async function readApprovalsRecord(root: string): Promise<Record<string, LocalAssetApproval>> {
  return readJsonFileOrDefault<Record<string, LocalAssetApproval>>(
    path.join(root, 'manifests/asset-approvals.json'),
    {},
  );
}

export async function readMediaR2Record(root: string): Promise<Record<string, R2MediaEntry>> {
  return readJsonFileOrDefault<Record<string, R2MediaEntry>>(
    path.join(root, 'manifests/media-r2.json'),
    {},
  );
}

export async function readObsidianManaged(root: string): Promise<ObsidianManagedEntry[]> {
  const entries = await readJsonFileOrDefault<ObsidianManagedEntry[]>(
    path.join(root, 'manifests/obsidian-managed.json'),
    [],
  );
  if (!Array.isArray(entries)) {
    throw new Error('manifests/obsidian-managed.json 格式错误，应为 JSON 数组');
  }
  return entries;
}

export async function assertSafeRegularOrMissingDir(dirPath: string, label: string): Promise<boolean> {
  try {
    const stat = await lstat(dirPath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`${label} 类型异常或为符号链接，拒绝操作`);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export type ContentReferenceMatch = {
  file: string;
  line: number;
  snippet: string;
};

// 扫描 content 目录下全部 Markdown 文件中残留引用某逻辑路径或 R2 Key 的行，供紧急撤回与核查使用。
export async function scanContentReferences(
  root: string,
  needles: string[],
): Promise<ContentReferenceMatch[]> {
  const contentDir = path.join(root, 'content');
  const loweredNeedles = [...new Set(needles.map(item => item.trim().toLowerCase()).filter(Boolean))];
  if (!loweredNeedles.length) return [];
  const matches: ContentReferenceMatch[] = [];

  async function walk(relDir: string) {
    const fullDir = path.join(contentDir, relDir);
    let entries;
    try {
      entries = await readdir(fullDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => compareKeys(a.name, b.name))) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(rel);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const text = await readFile(path.join(contentDir, rel), 'utf8');
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const lineText = lines[i] ?? '';
          const lowered = lineText.toLowerCase();
          if (loweredNeedles.some(needle => lowered.includes(needle))) {
            matches.push({ file: `content/${rel}`, line: i + 1, snippet: lineText.trim() });
          }
        }
      }
    }
  }

  await walk('');
  return matches;
}

export const SANDBOX_CSP_RECOMMENDATION =
  "Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors https://www.marcusao.stream";
