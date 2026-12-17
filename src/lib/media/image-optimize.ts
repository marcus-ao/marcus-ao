import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { cacheDigest, digest } from '@/lib/content/catalog';
import { retiredBytes, retiredPath } from '@/lib/content/retired';

const options = { lossless: true, effort: 5 } as const;
const DEFAULT_MAX_LOCAL_BYTES = 1_048_576;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_ICC_PREFIX = Buffer.from('ICC_PROFILE\0', 'ascii');
const KEEP_PNG_CHUNKS = new Set([
  'IHDR', 'acTL', 'fcTL', 'IDAT', 'fdAT', 'PLTE', 'tRNS',
  'gAMA', 'cHRM', 'sRGB', 'iCCP', 'pHYs', 'IEND',
]);
const ALLOWED_EXT_FORMAT = new Map([
  ['.png', 'png'],
  ['.jpg', 'jpeg'],
  ['.jpeg', 'jpeg'],
  ['.webp', 'webp'],
  ['.avif', 'heif'],
  ['.gif', 'gif'],
]);
const FORMAT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  heif: 'image/avif',
  gif: 'image/gif',
};

// 解码器可能只读 APNG 首帧。按 PNG 块边界检查首个 IDAT 前的动画控制块。
function animatedPng(data: Buffer) {
  for (let offset = 8; offset + 12 <= data.length;) {
    const length = data.readUInt32BE(offset);
    const type = data.toString('latin1', offset + 4, offset + 8);
    if (type === 'IDAT') return false;
    if (type === 'acTL') return true;
    offset += length + 12;
  }
  throw new Error('[image] PNG 缺少有效图像数据块');
}

function apngFrameCount(data: Buffer): number {
  if (data.length < 8 || !data.subarray(0, 8).equals(PNG_SIGNATURE)) return 1;
  for (let offset = 8; offset + 12 <= data.length;) {
    const length = data.readUInt32BE(offset);
    if (offset + 12 + length > data.length) break;
    const type = data.toString('latin1', offset + 4, offset + 8);
    if (type === 'IDAT') return 1;
    if (type === 'acTL' && length >= 8) {
      return data.readUInt32BE(offset + 8);
    }
    offset += length + 12;
  }
  return 1;
}

/** 严格校界并校验原 CRC32 的 PNG / APNG 块级无损元数据剥离（剔除 eXIf/tEXt/zTXt/iTXt/tIME）。 */
export function stripPngMetadata(buf: Buffer): Buffer {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('[image] PNG 签名无效');
  }
  const chunks: Buffer[] = [PNG_SIGNATURE];
  let sawIend = false;
  for (let offset = 8; offset < buf.length;) {
    if (offset + 12 > buf.length) throw new Error('[image] PNG 块头截断');
    const length = buf.readUInt32BE(offset);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > buf.length) throw new Error('[image] PNG 块长度越界');
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const storedCrc = buf.readUInt32BE(offset + 8 + length);
    const actualCrc = crc32(buf.subarray(offset + 4, offset + 8 + length)) >>> 0;
    if (actualCrc !== storedCrc) throw new Error('[image] PNG 块 CRC32 校验失败：' + type);
    if (KEEP_PNG_CHUNKS.has(type)) {
      chunks.push(buf.subarray(offset, chunkEnd));
    }
    offset = chunkEnd;
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }
  if (!sawIend) throw new Error('[image] PNG 缺少 IEND 结束块');
  return Buffer.concat(chunks);
}

/** WebP RIFF 块级无损元数据剥离（严格遵循奇数载荷 1 字节偶数对齐，并清除 VP8X 的 EXIF/XMP 位）。 */
export function stripWebpMetadata(buf: Buffer): Buffer {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('[image] WebP RIFF 头无效');
  }
  const declaredRiffSize = buf.readUInt32LE(4);
  const riffEnd = 8 + declaredRiffSize;
  if (riffEnd > buf.length || declaredRiffSize < 4) {
    throw new Error('[image] WebP RIFF 长度越界');
  }
  const kept: Buffer[] = [];
  let payloadTotal = 4; // 'WEBP'
  for (let offset = 12; offset < riffEnd;) {
    if (offset + 8 > riffEnd) throw new Error('[image] WebP 子块头截断');
    const fourcc = buf.toString('ascii', offset, offset + 4);
    const payloadSize = buf.readUInt32LE(offset + 4);
    const chunkTotal = 8 + payloadSize + (payloadSize & 1);
    if (offset + chunkTotal > riffEnd) throw new Error('[image] WebP 子块长度越界：' + fourcc);
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      if (fourcc === 'VP8X') {
        if (payloadSize < 10) throw new Error('[image] WebP VP8X 块长度无效');
        const copy = Buffer.from(buf.subarray(offset, offset + chunkTotal));
        // 清除 EXIF (0x08) 与 XMP (0x04) 标志位，保留 ICCP (0x20)、ALPH (0x10)、ANIM (0x02)。
        copy[8] = (copy[8] ?? 0) & ~(0x08 | 0x04);
        kept.push(copy);
      } else {
        kept.push(buf.subarray(offset, offset + chunkTotal));
      }
      payloadTotal += chunkTotal;
    }
    offset += chunkTotal;
  }
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(payloadTotal, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, ...kept]);
}

/** GIF87a/89a 块级无损剥离（仅保留图像帧、GCE 与 NETSCAPE2.0/ANIMEXTS1.0 循环控制块）。 */
export function stripGifMetadata(buf: Buffer): Buffer {
  if (buf.length < 13) throw new Error('[image] GIF 头长度不足');
  const sig = buf.toString('ascii', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') throw new Error('[image] GIF 签名无效');
  const packed = buf[10] ?? 0;
  let offset = 13;
  if ((packed & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    offset += gctSize;
    if (offset > buf.length) throw new Error('[image] GIF 全局调色板越界');
  }
  const kept: Buffer[] = [buf.subarray(0, offset)];

  function skipSubBlocks(start: number): number {
    let pos = start;
    while (true) {
      if (pos >= buf.length) throw new Error('[image] GIF 子块缺少终止字节');
      const size = buf[pos++]!;
      if (size === 0) return pos;
      if (pos + size > buf.length) throw new Error('[image] GIF 子块越界');
      pos += size;
    }
  }

  let sawTrailer = false;
  while (offset < buf.length) {
    const introducer = buf[offset]!;
    if (introducer === 0x3b) {
      kept.push(Buffer.from([0x3b]));
      sawTrailer = true;
      break;
    }
    if (introducer === 0x2c) {
      if (offset + 10 > buf.length) throw new Error('[image] GIF 图像描述符截断');
      const localPacked = buf[offset + 9]!;
      let pos = offset + 10;
      if ((localPacked & 0x80) !== 0) {
        pos += 3 * (1 << ((localPacked & 0x07) + 1));
      }
      if (pos >= buf.length) throw new Error('[image] GIF 图像数据截断');
      pos += 1; // LZW minimum code size
      const end = skipSubBlocks(pos);
      kept.push(buf.subarray(offset, end));
      offset = end;
    } else if (introducer === 0x21) {
      if (offset + 2 > buf.length) throw new Error('[image] GIF 扩展块截断');
      const label = buf[offset + 1]!;
      const end = skipSubBlocks(offset + 2);
      if (label === 0xf9) {
        kept.push(buf.subarray(offset, end));
      } else if (label === 0xff) {
        const blockSize = buf[offset + 2] ?? 0;
        const appId = blockSize === 11 && offset + 14 <= end
          ? buf.toString('ascii', offset + 3, offset + 14)
          : '';
        if (appId === 'NETSCAPE2.0' || appId === 'ANIMEXTS1.0') {
          kept.push(buf.subarray(offset, end));
        }
      }
      offset = end;
    } else {
      throw new Error('[image] GIF 包含未识别的块标识');
    }
  }
  if (!sawTrailer) throw new Error('[image] GIF 缺少 0x3B 结束标记');
  return Buffer.concat(kept);
}

/** JPEG orientation === 1 时的无损段级剥离（支持基线与渐进式多 SOS，对 APP0..APP15 与 COM 执行严格白名单：仅保留 APP0/JFIF、APP2 ICC_PROFILE 与 APP14 Adobe，其余一律剥离，并严格截断 EOI 后的尾随字节）。 */
export function stripJpegMetadataLossless(buf: Buffer): Buffer {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('[image] JPEG SOI 签名无效');
  }
  const kept: Buffer[] = [buf.subarray(0, 2)];
  let sawEoi = false;
  for (let offset = 2; offset < buf.length;) {
    if (buf[offset] !== 0xff) throw new Error('[image] JPEG 段标记错位');
    let pos = offset + 1;
    while (pos < buf.length && buf[pos] === 0xff) pos++;
    if (pos >= buf.length) throw new Error('[image] JPEG 段标记截断');
    const marker = buf[pos]!;
    if (marker === 0xd9) {
      // 抵达真实 EOI 后立即结束，严格截断丢弃后续一切尾随字节。
      kept.push(Buffer.from([0xff, 0xd9]));
      sawEoi = true;
      break;
    }
    if (marker === 0xda) {
      // SOS 段后按 JPEG 熵编码填充规则扫描（跳过 FF 00 填充与 FF D0..D7 RST 标记），支持渐进式多 SOS 与扫描间注释剥离。
      if (pos + 3 > buf.length) throw new Error('[image] JPEG SOS 段长度截断');
      const segLen = buf.readUInt16BE(pos + 1);
      const scanStart = pos + 1 + segLen;
      if (segLen < 2 || scanStart > buf.length) throw new Error('[image] JPEG SOS 段长度无效');
      let scanPos = scanStart;
      let nextMarkerOffset = -1;
      while (scanPos < buf.length) {
        if (buf[scanPos] !== 0xff) {
          scanPos++;
          continue;
        }
        const markerStart = scanPos;
        let nextPos = scanPos + 1;
        while (nextPos < buf.length && buf[nextPos] === 0xff) nextPos++;
        if (nextPos >= buf.length) throw new Error('[image] JPEG 扫描流缺少结束标记');
        const nextMarker = buf[nextPos]!;
        if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
          scanPos = nextPos + 1;
          continue;
        }
        nextMarkerOffset = markerStart;
        break;
      }
      if (nextMarkerOffset < 0) throw new Error('[image] JPEG 扫描流缺少结束标记');
      kept.push(buf.subarray(offset, nextMarkerOffset));
      offset = nextMarkerOffset;
      continue;
    }
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
      kept.push(buf.subarray(offset, pos + 1));
      offset = pos + 1;
      continue;
    }
    if (pos + 3 > buf.length) throw new Error('[image] JPEG 段长度截断');
    const segLen = buf.readUInt16BE(pos + 1);
    if (segLen < 2) throw new Error('[image] JPEG 段长度无效');
    const segEnd = pos + 1 + segLen;
    if (segEnd > buf.length) throw new Error('[image] JPEG 段越界');
    const isComment = marker === 0xfe;
    const isApp = marker >= 0xe0 && marker <= 0xef;
    const keepApp = marker === 0xe0
      || marker === 0xee
      || (
        marker === 0xe2
        && segEnd - (pos + 3) >= JPEG_ICC_PREFIX.length
        && buf.subarray(pos + 3, pos + 3 + JPEG_ICC_PREFIX.length).equals(JPEG_ICC_PREFIX)
      );
    if (!isComment && (!isApp || keepApp)) {
      kept.push(buf.subarray(offset, segEnd));
    }
    offset = segEnd;
  }
  if (!sawEoi) throw new Error('[image] JPEG 缺少 EOI 结束标记');
  return Buffer.concat(kept);
}

export type OptimizedImageResult = {
  logicalKey: string;
  outputKey: string;
  outputBytes: Buffer;
  sourceSha256: string;
  sha256: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  isAnimated: boolean;
  convertedToWebp: boolean;
  destination: 'local' | 'r2';
};

/**
 * 全格式隐私元数据剥离、无损/高质量 WebP 优化、动图保帧校验与 1 MB 本地/R2 分流判定。
 */
export async function optimizeAndSanitizeImage(
  logicalKey: string,
  rawBytes: Buffer,
  opts?: { maxLocalBytes?: number },
): Promise<OptimizedImageResult> {
  const maxLocalBytes = opts?.maxLocalBytes ?? DEFAULT_MAX_LOCAL_BYTES;
  if (retiredPath(logicalKey)) throw new Error('[image] 图片路径已撤回：' + logicalKey);
  const sourceSha256 = digest(rawBytes);
  if (retiredBytes(sourceSha256)) throw new Error('[image] 图片原件内容已撤回：' + logicalKey);

  const ext = path.posix.extname(logicalKey).toLowerCase();
  const expectedFormat = ALLOWED_EXT_FORMAT.get(ext);
  if (!expectedFormat) throw new Error('[image] 不支持的图片扩展名：' + ext);

  // 注意：使用默认 animated: false 获取单帧元信息，防止动图高度被乘以帧数。
  const info = await sharp(rawBytes, { failOn: 'warning' }).metadata();
  const actualFormat = info.format === 'heif' && ext === '.avif' ? 'avif' : info.format;
  if (info.format !== expectedFormat || (ext === '.avif' && info.compression !== 'av1')) {
    const label = `${info.format ?? '未知'}${info.compression ? '/' + info.compression : ''}`;
    throw new Error(`[image] 图片真实格式 (${label}) 与扩展名 (${ext}) 不符`);
  }

  const isApng = ext === '.png' && animatedPng(rawBytes);
  const isAnimated = (info.pages ?? 1) > 1 || isApng;

  let outputKey = logicalKey;
  let outputBytes: Buffer;
  let outputFormat = actualFormat === 'heif' ? 'avif' : actualFormat ?? 'png';
  let convertedToWebp = false;

  if (isAnimated) {
    // 分支 A：多帧动图一律执行容器块级无损剥离，严禁单帧重编码。
    if (ext === '.png') {
      outputBytes = stripPngMetadata(rawBytes);
      outputFormat = 'png';
    } else if (ext === '.webp') {
      outputBytes = stripWebpMetadata(rawBytes);
      outputFormat = 'webp';
    } else if (ext === '.gif') {
      outputBytes = stripGifMetadata(rawBytes);
      outputFormat = 'gif';
    } else if (ext === '.avif') {
      if (info.exif || info.xmp) {
        throw new Error('[image] 动图 AVIF 含 EXIF/XMP 元数据，严禁裸切 ISOBMFF，请先用外部工具脱敏再入库');
      }
      outputBytes = rawBytes;
      outputFormat = 'avif';
    } else {
      throw new Error('[image] 不支持的动图格式：' + ext);
    }
  } else if (ext === '.png') {
    // 分支 B：静态 PNG（16-bit 仅剥离不降位深且拒绝非 1 旋转标记；8-bit 若含旋转标记回退前须先校正像素方向，再比较无损 WebP 体积）。
    if (info.bitsPerSample === 16) {
      if ((info.orientation ?? 1) !== 1) {
        throw new Error('[image] 16 位 PNG 含非 1 的 EXIF Orientation 旋转标记，请先旋转像素并去除 EXIF 再入库');
      }
      outputBytes = stripPngMetadata(rawBytes);
      outputFormat = 'png';
    } else {
      const orientation = info.orientation ?? 1;
      const sanitizedPng = orientation !== 1
        ? await sharp(rawBytes, { failOn: 'warning' })
          .autoOrient()
          .keepIccProfile()
          .png()
          .toBuffer()
        : stripPngMetadata(rawBytes);
      const webp = await sharp(rawBytes, { failOn: 'warning' })
        .autoOrient()
        .keepIccProfile()
        .webp({ lossless: true, effort: 5 })
        .toBuffer();
      if (webp.length < sanitizedPng.length) {
        outputBytes = webp;
        outputKey = logicalKey + '.webp';
        outputFormat = 'webp';
        convertedToWebp = true;
      } else {
        outputBytes = sanitizedPng;
        outputFormat = 'png';
      }
    }
  } else if (ext === '.jpg' || ext === '.jpeg') {
    // 分支 C：静态 JPG / JPEG（转 quality 85 WebP；若更大，竖拍图旋转像素去 EXIF，正向图无损段剥离保 ICC）。
    const orientation = info.orientation ?? 1;
    const sanitizedJpeg = orientation !== 1
      ? await sharp(rawBytes, { failOn: 'warning' })
        .autoOrient()
        .keepIccProfile()
        .jpeg({ quality: 92 })
        .toBuffer()
      : stripJpegMetadataLossless(rawBytes);
    const webp = await sharp(rawBytes, { failOn: 'warning' })
      .autoOrient()
      .keepIccProfile()
      .webp({ quality: 85, effort: 5 })
      .toBuffer();
    if (webp.length < sanitizedJpeg.length) {
      outputBytes = webp;
      outputKey = logicalKey + '.webp';
      outputFormat = 'webp';
      convertedToWebp = true;
    } else {
      outputBytes = sanitizedJpeg;
      outputFormat = 'jpeg';
    }
  } else if (ext === '.webp') {
    // 分支 D（WebP）：正向图执行 RIFF 块级无损剥离；含非 1 EXIF Orientation 时旋转像素并去 EXIF。
    const orientation = info.orientation ?? 1;
    if (orientation === 1) {
      outputBytes = stripWebpMetadata(rawBytes);
    } else {
      const losslessWebp = await sharp(rawBytes, { failOn: 'warning' })
        .autoOrient()
        .keepIccProfile()
        .webp({ lossless: true, effort: 5 })
        .toBuffer();
      const lossyWebp = await sharp(rawBytes, { failOn: 'warning' })
        .autoOrient()
        .keepIccProfile()
        .webp({ quality: 90, effort: 5 })
        .toBuffer();
      // 无损优先；若无损重编较原图明显膨胀且 quality 90 更小，则取 quality 90 避免有损源图体积暴涨。
      outputBytes = losslessWebp.length <= Math.max(lossyWebp.length, Math.ceil(rawBytes.length * 1.25))
        ? losslessWebp
        : lossyWebp;
    }
    outputFormat = 'webp';
  } else {
    // 分支 D（静态 AVIF）：严禁手写裸 box 切片；无 EXIF/XMP 原样保留，存在时经 sharp 重编脱敏。
    if (!info.exif && !info.xmp) {
      outputBytes = rawBytes;
    } else {
      outputBytes = await sharp(rawBytes, { failOn: 'warning' })
        .autoOrient()
        .keepIccProfile()
        .avif({ quality: 85, effort: 5 })
        .toBuffer();
    }
    outputFormat = 'avif';
  }

  const sha256 = digest(outputBytes);
  if (retiredBytes(sha256)) throw new Error('[image] 优化后成品内容已撤回：' + outputKey);

  // 获取精确单帧展示尺寸（默认 animated: false），并对成品执行解码完整性校验。
  const single = await sharp(outputBytes, { failOn: 'warning' }).metadata();
  const { width, height } = single.autoOrient;
  if (!width || !height) throw new Error('[image] 成品缺少有效尺寸');

  if (isAnimated) {
    if (outputFormat === 'png') {
      if (apngFrameCount(outputBytes) < 2) throw new Error('[image] APNG 脱敏后丢失动画帧');
      await sharp(outputBytes, { failOn: 'warning' }).resize(1, 1).toBuffer();
    } else {
      const multi = await sharp(outputBytes, { failOn: 'warning', animated: true }).metadata();
      if ((multi.pages ?? 1) < 2 || multi.pageHeight !== height) {
        throw new Error('[image] 动图脱敏后帧数或单帧高度校验失败');
      }
      await sharp(outputBytes, { failOn: 'warning', animated: true }).resize(1, 1).toBuffer();
    }
  } else {
    await sharp(outputBytes, { failOn: 'warning' }).resize(1, 1).toBuffer();
  }

  const mime = FORMAT_TO_MIME[outputFormat];
  if (!mime) throw new Error('[image] 无法识别输出 MIME：' + outputFormat);

  return {
    logicalKey,
    outputKey,
    outputBytes,
    sourceSha256,
    sha256,
    mime,
    width,
    height,
    bytes: outputBytes.length,
    isAnimated,
    convertedToWebp,
    destination: isAnimated || outputBytes.length > maxLocalBytes ? 'r2' : 'local',
  };
}

export type ImagePreview = {
  source: string;
  candidate: string;
  originalBytes: number;
  webpBytes: number;
  enabled: boolean;
  reused: boolean;
};

async function cachedImage(file: string) {
  if (process.env.BLOG_NO_CACHE === '1') return;
  const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!stat) return;
  if (!stat.isFile()) throw new Error('[image] 派生图缓存必须是普通文件');
  const saved = await readFile(file);
  const bytes = saved.subarray(64);
  if (cacheDigest(path.basename(file), bytes) !== saved.subarray(0, 64).toString()) {
    throw new Error('[image] 缓存损坏，请清理重建');
  }
  return bytes;
}

/** 技术图保留原分辨率并无损转换。候选更大时沿用原文件，不反复处理已有 WebP。 */
export function imageTransforms(root: string, stage: string, preview: boolean) {
  const results: ImagePreview[] = [];
  async function select(key: string, data: Buffer, format: string, enabled: boolean) {
    const source = sharp(data, { failOn: 'warning' });
    const info = await source.metadata();
    const formatMatches = format === 'avif'
      ? info.format === 'heif' && info.compression === 'av1'
      : info.format === format;
    if (!formatMatches) {
      throw new Error('[image] 图片与扩展名不符');
    }
    const { width, height } = info.autoOrient;
    const original = { key, data, width, height, format };
    if (key.startsWith('/') || format === 'webp' || format === 'gif' || format === 'avif' || !(enabled || preview)) {
      await source.resize(1, 1).toBuffer();
      return original;
    }
    if ((info.pages ?? 1) > 1 || (format === 'png' && animatedPng(data))) {
      throw new Error('[image] 多帧图片不支持转换，请保留原图');
    }
    // WebP 无损编码也只能保存每通道 8 位，必须在读取派生缓存前拦截。
    if (format === 'png' && info.bitsPerSample === 16) {
      throw new Error('[image] 16 位 PNG 无法无损转换为 WebP，请保留原图');
    }
    const id = digest(JSON.stringify(['webp-v2', key, digest(data), options, sharp.versions]));
    const filename = id + '.webp.cache';
    const cached = await cachedImage(path.join(root, 'build/content/cache', filename));
    const webp = cached ?? await source.autoOrient().keepIccProfile().webp(options).toBuffer();
    const decoded = await sharp(webp, { failOn: 'warning' }).metadata();
    if (decoded.format !== 'webp' || decoded.width !== width || decoded.height !== height) {
      throw new Error('[image] 派生图格式或尺寸不符');
    }
    await sharp(webp, { failOn: 'warning' }).resize(1, 1).toBuffer();
    // 目标保留原始扩展名，name.jpg 和 name.png 不会映射到同一个 WebP。
    const candidate = key + '.webp';
    results.push({ source: key, candidate, originalBytes: data.length, webpBytes: webp.length, enabled, reused: !!cached });
    if (!enabled) return original;
    if (webp.length >= data.length) return original;
    const cacheFile = path.join(stage, 'build/content/cache', filename);
    await mkdir(path.dirname(cacheFile), { recursive: true });
    const payload = Buffer.concat([Buffer.from(cacheDigest(filename, webp)), webp]);
    await writeFile(cacheFile, payload, { flag: 'wx' });
    return { key: candidate, data: webp, width, height, format: 'webp' };
  }
  return { select, results };
}
