import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import retired from '@manifests/retired-hashes.json';
import { digest } from '@/lib/content/catalog';
import {
  imageTransforms,
  optimizeAndSanitizeImage,
  stripGifMetadata,
  stripJpegMetadataLossless,
  stripPngMetadata,
  stripWebpMetadata,
} from '@/lib/media/image-optimize';

const CANARY = 'GPS_SECRET_CANARY_37.7749N_122.4194W';

function makePngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const body = Buffer.concat([head.subarray(4), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function injectPngChunkBeforeIend(png: Buffer, type: string, payload: Buffer): Buffer {
  // IEND 固定为最后 12 字节。
  const iendStart = png.length - 12;
  return Buffer.concat([png.subarray(0, iendStart), makePngChunk(type, payload), png.subarray(iendStart)]);
}

function makeApng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(2, 0); // num_frames = 2
  actl.writeUInt32BE(0, 4); // infinite loop
  const makeFctl = (seq: number) => {
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(seq, 0);
    fctl.writeUInt32BE(width, 4);
    fctl.writeUInt32BE(height, 8);
    fctl.writeUInt16BE(1, 20);
    fctl.writeUInt16BE(10, 22);
    return fctl;
  };
  const rowSize = 1 + width * 3;
  const makeFrame = (val: number) => {
    const raw = Buffer.alloc(rowSize * height, val);
    // 每行首字节必须为 PNG 滤波类型 0 (None)。
    for (let y = 0; y < height; y++) raw[y * rowSize] = 0;
    return raw;
  };
  const idat = deflateSync(makeFrame(180));
  const fdatSeq = Buffer.alloc(4);
  fdatSeq.writeUInt32BE(2, 0);
  const fdat = Buffer.concat([fdatSeq, deflateSync(makeFrame(60))]);

  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('acTL', actl),
    makePngChunk('tEXt', Buffer.from(`Author\0${CANARY}`, 'latin1')),
    makePngChunk('fcTL', makeFctl(0)),
    makePngChunk('IDAT', idat),
    makePngChunk('fcTL', makeFctl(1)),
    makePngChunk('fdAT', fdat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeJpegSegment(marker: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = marker;
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([header, payload]);
}

function injectJpegSegmentsAfterSoi(jpeg: Buffer, segments: Buffer[]): Buffer {
  return Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2)]);
}

function injectGifMetadata(gif: Buffer, comment: string, xmpPayload: string): Buffer {
  const trailerIdx = gif.length - 1;
  assert.equal(gif[trailerIdx], 0x3b);
  const commentBytes = Buffer.from(comment, 'latin1');
  const commentExt = Buffer.concat([
    Buffer.from([0x21, 0xfe, commentBytes.length]),
    commentBytes,
    Buffer.from([0x00]),
  ]);
  const xmpData = Buffer.from(xmpPayload, 'latin1');
  const xmpExt = Buffer.concat([
    Buffer.from([0x21, 0xff, 0x0b]),
    Buffer.from('XMP DataXMP', 'ascii'),
    Buffer.from([xmpData.length]),
    xmpData,
    Buffer.from([0x00]),
  ]);
  return Buffer.concat([gif.subarray(0, trailerIdx), commentExt, xmpExt, Buffer.from([0x3b])]);
}

function makeWebpChunk(fourcc: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 'ascii');
  head.writeUInt32LE(payload.length, 4);
  const pad = payload.length & 1 ? Buffer.from([0x00]) : Buffer.alloc(0);
  return Buffer.concat([head, payload, pad]);
}

function injectWebpExifAndXmp(webp: Buffer, width: number, height: number, animated: boolean): Buffer {
  const firstFourcc = webp.toString('ascii', 12, 16);
  let body: Buffer;
  if (firstFourcc === 'VP8X') {
    body = Buffer.from(webp.subarray(12));
    // 置位 EXIF (0x08) 与 XMP (0x04)。
    body[8] = (body[8] ?? 0) | 0x08 | 0x04;
  } else {
    const vp8xPayload = Buffer.alloc(10);
    vp8xPayload[0] = (animated ? 0x02 : 0x00) | 0x08 | 0x04;
    const w = width - 1;
    const h = height - 1;
    vp8xPayload[4] = w & 0xff;
    vp8xPayload[5] = (w >> 8) & 0xff;
    vp8xPayload[6] = (w >> 16) & 0xff;
    vp8xPayload[7] = h & 0xff;
    vp8xPayload[8] = (h >> 8) & 0xff;
    vp8xPayload[9] = (h >> 16) & 0xff;
    body = Buffer.concat([makeWebpChunk('VP8X', vp8xPayload), webp.subarray(12)]);
  }
  // 故意使用奇数长度 EXIF 载荷验证 1 字节偶数对齐。
  const oddExif = Buffer.from(CANARY + '!', 'ascii');
  assert.equal(oddExif.length % 2, 1);
  const xmp = Buffer.from(`<xmp>${CANARY}</xmp>`, 'ascii');
  const all = Buffer.concat([body, makeWebpChunk('EXIF', oddExif), makeWebpChunk('XMP ', xmp)]);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + all.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, all]);
}

test('8-bit PNG 转无损 WebP 防撞名并剥离隐私块，16-bit PNG 仅剥离不降位深', async () => {
  const png8Raw = await sharp({ create: { width: 240, height: 120, channels: 3, background: '#5b8def' } })
    .png()
    .toBuffer();
  const png8WithCanary = injectPngChunkBeforeIend(png8Raw, 'tEXt', Buffer.from(`Comment\0${CANARY}`, 'latin1'));
  const res8 = await optimizeAndSanitizeImage('blog/demo/shot.png', png8WithCanary);
  assert.equal(res8.outputKey, 'blog/demo/shot.png.webp');
  assert.equal(res8.mime, 'image/webp');
  assert.equal(res8.convertedToWebp, true);
  assert.equal(res8.isAnimated, false);
  assert.equal(res8.destination, 'local');
  assert.deepEqual([res8.width, res8.height], [240, 120]);
  assert.equal(res8.outputBytes.includes(CANARY), false);

  const pixels16 = new Uint16Array(16 * 16 * 3).fill(0x1234);
  const png16Raw = await sharp(pixels16, { raw: { width: 16, height: 16, channels: 3 } })
    .toColourspace('rgb16')
    .png()
    .toBuffer();
  const png16WithCanary = injectPngChunkBeforeIend(png16Raw, 'tEXt', Buffer.from(`GPS\0${CANARY}`, 'latin1'));
  const res16 = await optimizeAndSanitizeImage('blog/demo/hdr.png', png16WithCanary);
  assert.equal(res16.outputKey, 'blog/demo/hdr.png');
  assert.equal(res16.mime, 'image/png');
  assert.equal(res16.convertedToWebp, false);
  assert.equal(res16.outputBytes.includes(CANARY), false);
  assert.equal((await sharp(res16.outputBytes).metadata()).bitsPerSample, 16);
});

test('JPG 转 quality 85 WebP、竖拍 EXIF 旋转去元数据、正向 JPG 无损段剥离保 ICC', async () => {
  // 大渐变图转 WebP 更小。
  const rawPixels = Buffer.alloc(160 * 120 * 3);
  for (let y = 0; y < 120; y++) {
    for (let x = 0; x < 160; x++) {
      const idx = (y * 160 + x) * 3;
      rawPixels[idx] = (x * 2) & 0xff;
      rawPixels[idx + 1] = (y * 2) & 0xff;
      rawPixels[idx + 2] = ((x + y) * 3) & 0xff;
    }
  }
  const jpgRaw = await sharp(rawPixels, { raw: { width: 160, height: 120, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();
  const jpgCanary = injectJpegSegmentsAfterSoi(jpgRaw, [
    makeJpegSegment(0xe1, Buffer.from(`Exif\0\0${CANARY}`, 'latin1')),
    makeJpegSegment(0xed, Buffer.from(`Photoshop 3.0\0${CANARY}`, 'latin1')),
    makeJpegSegment(0xfe, Buffer.from(CANARY, 'latin1')),
    makeJpegSegment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01FAKEICC', 'latin1')),
  ]);
  const resWebp = await optimizeAndSanitizeImage('blog/demo/photo.jpg', jpgCanary);
  assert.equal(resWebp.outputKey, 'blog/demo/photo.jpg.webp');
  assert.equal(resWebp.mime, 'image/webp');
  assert.equal(resWebp.outputBytes.includes(CANARY), false);

  // 直接校验 orientation === 1 无损剥离：移除 APP1/APP13/COM，完整保留 FFE2 ICC_PROFILE。
  const stripped = stripJpegMetadataLossless(jpgCanary);
  assert.equal(stripped.includes(CANARY), false);
  assert.equal(stripped.includes('ICC_PROFILE'), true);
  const strippedMeta = await sharp(stripped).metadata();
  assert.deepEqual([strippedMeta.width, strippedMeta.height], [160, 120]);

  // 竖拍 Orientation 6 极小低质量 JPEG（强迫回退为 JPEG 或转 WebP 均须正确交换宽高且无 EXIF）。
  const portraitRaw = await sharp({ create: { width: 32, height: 16, channels: 3, background: '#a04040' } })
    .jpeg({ quality: 20 })
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const portraitRes = await optimizeAndSanitizeImage('blog/demo/portrait.jpg', portraitRaw);
  // 宽 32 高 16 顺时针旋转 90° 后展示尺寸必须为宽 16 高 32。
  assert.deepEqual([portraitRes.width, portraitRes.height], [16, 32]);
  const outMeta = await sharp(portraitRes.outputBytes).metadata();
  assert.equal(outMeta.exif, undefined);
  assert.equal(outMeta.orientation ?? 1, 1);
});

test('APNG、动图 GIF 与动图 WebP 容器块级剥离保留帧数、循环块与精确单帧宽高', async () => {
  // 1. APNG (2 frames, 20x12)
  const apng = makeApng(20, 12);
  assert.equal(apng.includes(CANARY), true);
  const apngRes = await optimizeAndSanitizeImage('blog/demo/anim.png', apng);
  assert.equal(apngRes.outputKey, 'blog/demo/anim.png');
  assert.equal(apngRes.isAnimated, true);
  assert.equal(apngRes.destination, 'r2');
  assert.deepEqual([apngRes.width, apngRes.height], [20, 12]);
  assert.equal(apngRes.outputBytes.includes(CANARY), false);
  assert.equal(apngRes.outputBytes.includes('acTL'), true);

  // 2. GIF (2 frames, 24x14 — 堆叠总高度为 28，单帧必须为 14！)
  const frameBuf = Buffer.alloc(24 * 28 * 3);
  frameBuf.fill(0x33, 0, 24 * 14 * 3);
  frameBuf.fill(0xcc, 24 * 14 * 3);
  const baseGif = await sharp(frameBuf, { raw: { width: 24, height: 28, channels: 3, pageHeight: 14 } })
    .gif({ loop: 0 })
    .toBuffer();
  const dirtyGif = injectGifMetadata(baseGif, CANARY, `<xmp>${CANARY}</xmp>`);
  assert.equal(dirtyGif.includes('NETSCAPE2.0'), true);
  assert.equal(dirtyGif.includes(CANARY), true);
  const gifRes = await optimizeAndSanitizeImage('blog/demo/loop.gif', dirtyGif);
  assert.equal(gifRes.outputKey, 'blog/demo/loop.gif');
  assert.equal(gifRes.mime, 'image/gif');
  assert.equal(gifRes.isAnimated, true);
  assert.equal(gifRes.destination, 'r2');
  assert.deepEqual([gifRes.width, gifRes.height], [24, 14]);
  assert.equal(gifRes.outputBytes.includes(CANARY), false);
  assert.equal(gifRes.outputBytes.includes('XMP DataXMP'), false);
  assert.equal(gifRes.outputBytes.includes('NETSCAPE2.0'), true);
  const gifMulti = await sharp(gifRes.outputBytes, { animated: true }).metadata();
  assert.equal(gifMulti.pages, 2);
  assert.equal(gifMulti.pageHeight, 14);

  // 3. 动图 WebP (2 frames, 24x14) + 奇数载荷 EXIF + XMP + VP8X 位清除
  const baseAnimWebp = await sharp(frameBuf, { raw: { width: 24, height: 28, channels: 3, pageHeight: 14 } })
    .webp({ loop: 0 })
    .toBuffer();
  const dirtyAnimWebp = injectWebpExifAndXmp(baseAnimWebp, 24, 14, true);
  assert.equal(dirtyAnimWebp.includes(CANARY), true);
  const animWebpRes = await optimizeAndSanitizeImage('blog/demo/loop.webp', dirtyAnimWebp);
  assert.equal(animWebpRes.isAnimated, true);
  assert.equal(animWebpRes.destination, 'r2');
  assert.deepEqual([animWebpRes.width, animWebpRes.height], [24, 14]);
  assert.equal(animWebpRes.outputBytes.includes(CANARY), false);
  // 验证 VP8X 的 EXIF (0x08) 与 XMP (0x04) 位均已清零。
  const vp8xIdx = animWebpRes.outputBytes.indexOf('VP8X');
  assert.ok(vp8xIdx >= 12);
  assert.equal((animWebpRes.outputBytes[vp8xIdx + 8]! & (0x08 | 0x04)), 0);
  const webpMulti = await sharp(animWebpRes.outputBytes, { animated: true }).metadata();
  assert.equal(webpMulti.pages, 2);
  assert.equal(webpMulti.pageHeight, 14);

  // 4. 静态 WebP 奇数载荷 EXIF/XMP 剥离
  const staticWebp = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#112233' } })
    .webp()
    .toBuffer();
  const dirtyStaticWebp = injectWebpExifAndXmp(staticWebp, 30, 20, false);
  const cleanStaticWebp = stripWebpMetadata(dirtyStaticWebp);
  assert.equal(cleanStaticWebp.includes(CANARY), false);
  assert.deepEqual(
    [(await sharp(cleanStaticWebp).metadata()).width, (await sharp(cleanStaticWebp).metadata()).height],
    [30, 20],
  );
});

test('静态 AVIF 无元数据原样保留、含 EXIF 经 sharp 剥离；损坏容器块必抛错', async () => {
  const cleanAvif = await sharp({ create: { width: 24, height: 16, channels: 3, background: '#336699' } })
    .avif({ quality: 50 })
    .toBuffer();
  const resClean = await optimizeAndSanitizeImage('blog/demo/clean.avif', cleanAvif);
  assert.ok(resClean.outputBytes.equals(cleanAvif));
  assert.equal(resClean.mime, 'image/avif');
  assert.deepEqual([resClean.width, resClean.height], [24, 16]);

  const dirtyAvif = await sharp({ create: { width: 24, height: 16, channels: 3, background: '#336699' } })
    .withExif({ IFD0: { ImageDescription: CANARY } })
    .avif({ quality: 50 })
    .toBuffer();
  const resDirty = await optimizeAndSanitizeImage('blog/demo/dirty.avif', dirtyAvif);
  assert.equal((await sharp(resDirty.outputBytes).metadata()).exif, undefined);
  assert.equal(resDirty.outputBytes.includes(CANARY), false);

  assert.throws(() => stripPngMetadata(Buffer.from('not-a-png')), /PNG 签名无效/);
  assert.throws(() => stripWebpMetadata(Buffer.from('not-a-webp')), /WebP RIFF 头无效/);
  assert.throws(() => stripGifMetadata(Buffer.from('not-a-gif')), /GIF/);
});

test('原图或成品任一命中 retired-hashes 立即阻断，超 1 MB 静图自动分流 R2', async t => {
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#445566' } })
    .png()
    .toBuffer();
  const normal = await optimizeAndSanitizeImage('blog/demo/check.png', png);
  assert.equal(normal.destination, 'local');

  // 使用自定义阈值验证 > maxLocalBytes 时分流 R2。
  const routed = await optimizeAndSanitizeImage('blog/demo/check.png', png, { maxLocalBytes: 10 });
  assert.equal(routed.destination, 'r2');

  // 原图命中黑名单阻断。
  retired.push(digest(png));
  t.after(() => {
    const idx = retired.indexOf(digest(png));
    if (idx >= 0) retired.splice(idx, 1);
  });
  await assert.rejects(() => optimizeAndSanitizeImage('blog/demo/check.png', png), /原件内容已撤回/);
  retired.pop();

  // 转码成品命中黑名单阻断。
  retired.push(normal.sha256);
  t.after(() => {
    const idx = retired.indexOf(normal.sha256);
    if (idx >= 0) retired.splice(idx, 1);
  });
  await assert.rejects(() => optimizeAndSanitizeImage('blog/demo/check.png', png), /成品内容已撤回/);
});

test('渐进式多 SOS JPEG 剥离扫描间注释并严格截断 EOI 后尾随隐私字节', async () => {
  const rawPixels = Buffer.alloc(64 * 48 * 3);
  for (let i = 0; i < rawPixels.length; i++) rawPixels[i] = (i * 37) & 0xff;
  const progressiveJpg = await sharp(rawPixels, { raw: { width: 64, height: 48, channels: 3 } })
    .jpeg({ quality: 85, progressive: true })
    .toBuffer();

  // 找到第二个 FFDA (SOS) 的起始位置，在两次扫描之间注入 COM 隐私注释，并在真实 FFD9 EOI 后追加隐私尾随字节（含伪造尾随 FFD9）。
  const firstSos = progressiveJpg.indexOf(Buffer.from([0xff, 0xda]));
  assert.ok(firstSos > 0);
  const secondSos = progressiveJpg.indexOf(Buffer.from([0xff, 0xda]), firstSos + 2);
  assert.ok(secondSos > firstSos, '渐进式 JPEG 应包含多个 SOS 段');
  const interScanCom = makeJpegSegment(0xfe, Buffer.from(`INTER_SCAN_${CANARY}`, 'latin1'));
  const trailingPayload = Buffer.concat([Buffer.from(`TRAILING_${CANARY}`, 'latin1'), Buffer.from([0xff, 0xd9])]);
  const dirtyProgressive = Buffer.concat([
    progressiveJpg.subarray(0, secondSos),
    interScanCom,
    progressiveJpg.subarray(secondSos),
    trailingPayload,
  ]);
  assert.equal(dirtyProgressive.includes(`INTER_SCAN_${CANARY}`), true);
  assert.equal(dirtyProgressive.includes(`TRAILING_${CANARY}`), true);

  const cleaned = stripJpegMetadataLossless(dirtyProgressive);
  assert.equal(cleaned.includes(CANARY), false);
  assert.equal(cleaned[cleaned.length - 2], 0xff);
  assert.equal(cleaned[cleaned.length - 1], 0xd9);
  assert.ok(cleaned.length < dirtyProgressive.length - trailingPayload.length);
  const meta = await sharp(cleaned).metadata();
  assert.deepEqual([meta.width, meta.height], [64, 48]);
  assert.equal(meta.isProgressive, true);
});

test('带旋转标记的 8-bit 静态 PNG 回退 PNG 时先校正像素方向再输出，且拒绝非 AV1 HEIC 伪装 .avif', async () => {
  // 构造 8x4 含 EXIF Orientation=6 的 PNG；低熵或高随机噪声确保能验证旋转后展示尺寸必为 4x8 且无 EXIF 残留。
  const noisy = Buffer.alloc(16 * 8 * 3);
  for (let i = 0; i < noisy.length; i++) noisy[i] = ((i * 73 + 19) ^ (i >> 2)) & 0xff;
  const orientedPng = await sharp(noisy, { raw: { width: 16, height: 8, channels: 3 } })
    .withMetadata({ orientation: 6 })
    .png({ compressionLevel: 9 })
    .toBuffer();
  assert.equal((await sharp(orientedPng).metadata()).orientation, 6);
  const res = await optimizeAndSanitizeImage('blog/demo/rotated.png', orientedPng);
  assert.deepEqual([res.width, res.height], [8, 16]);
  const outMeta = await sharp(res.outputBytes).metadata();
  assert.equal(outMeta.orientation ?? 1, 1);
  assert.equal(outMeta.exif, undefined);

  // 真实 8x8 HEVC 编码 HEIC 样本伪装为 .avif：optimizeAndSanitizeImage 与 imageTransforms 均须拒绝。
  const heicSample = Buffer.from(
    'AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABw21ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAABppcmVmAAAAAAAAAA5jZHNjAAIAAQABAAAA5mlwcnAAAADFaXBjbwAAABNjb2xybmNseAACAAIABoAAAAAMY2xsaQDLAEAAAAAUaXNwZQAAAAAAAAAIAAAACAAAAAlpcm90AAAAABBwaXhpAAAAAAMICAgAAABxaHZjQwEDcAAAALAAAAAAAB7wAPz9+PgAAAsDoAABABdAAQwB//8DcAAAAwCwAAADAAADAB5wJKEAAQAjQgEBA3AAAAMAsAAAAwAAAwAeoBQgQcCbDuIe5FlU3AgIGAKiAAEACUQBwGFyyEBTJAAAABlpcG1hAAAAAAAAAAEAAQaBAgMFhoQAAAAsaWxvYwAAAABEAAACAAEAAAABAAACQwAAAD0AAgAAAAEAAAH3AAAATAAAAAFtZGF0AAAAAAAAAJkAAAAGRXhpZgAATU0AKgAAAAgAAwEaAAUAAAABAAAAMgEbAAUAAAABAAAAOgEoAAMAAAABAAIAAAAAAAAAAAAZAAAAAQAAABkAAAABAAAAOSgBr6L2RoF8//6U0ev7mv/+1w/Vf/zeH//PgZ/dTPdMsmf6IPnCOemzj/ORO8ckIvYV+CtwhJsiuA==',
    'base64',
  );
  await assert.rejects(() => optimizeAndSanitizeImage('blog/demo/fake.avif', heicSample), /格式.*不符/);
  const transforms = imageTransforms(process.cwd(), process.cwd(), false);
  await assert.rejects(() => transforms.select('blog/demo/fake.avif', heicSample, 'avif', false), /扩展名不符/);
});

test('静态 WebP 含 orientation=6 时旋转像素去 EXIF，16-bit PNG 含旋转标记明确拒绝，JPEG 无损剥离严格执行 APPn 白名单', async () => {
  // 1. 静态 WebP orientation=6（80x40 -> 脱敏后必须为 40x80 且无 EXIF）
  const orientedWebp = await sharp({ create: { width: 80, height: 40, channels: 3, background: '#226688' } })
    .withMetadata({ orientation: 6 })
    .webp({ quality: 85 })
    .toBuffer();
  assert.equal((await sharp(orientedWebp).metadata()).orientation, 6);
  const webpRes = await optimizeAndSanitizeImage('blog/demo/portrait.webp', orientedWebp);
  assert.equal(webpRes.outputKey, 'blog/demo/portrait.webp');
  assert.equal(webpRes.mime, 'image/webp');
  assert.deepEqual([webpRes.width, webpRes.height], [40, 80]);
  const webpOutMeta = await sharp(webpRes.outputBytes).metadata();
  assert.deepEqual([webpOutMeta.width, webpOutMeta.height], [40, 80]);
  assert.equal(webpOutMeta.orientation ?? 1, 1);
  assert.equal(webpOutMeta.exif, undefined);

  // 2. 16-bit 静态 PNG 含 orientation=6 时严禁静默丢方向
  const pixels16 = new Uint16Array(16 * 8 * 3).fill(0x2345);
  const orientedPng16 = await sharp(pixels16, { raw: { width: 16, height: 8, channels: 3 } })
    .toColourspace('rgb16')
    .withMetadata({ orientation: 6 })
    .png()
    .toBuffer();
  assert.equal((await sharp(orientedPng16).metadata()).orientation, 6);
  await assert.rejects(
    () => optimizeAndSanitizeImage('blog/demo/hdr-rotated.png', orientedPng16),
    /16 位 PNG.*Orientation/,
  );

  // 3. JPEG 无损剥离严格执行 APPn 白名单：剥离 APP12/非 ICC APP2/APP1/APP13/COM，保留 APP0/ICC APP2/APP14
  const baseJpg = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#557799' } })
    .jpeg({ quality: 90 })
    .toBuffer();
  const app0Marker = Buffer.from('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00', 'latin1');
  const app2Icc = Buffer.from('ICC_PROFILE\0\x01\x01KEEP_ICC_DATA', 'latin1');
  const app2Mpf = Buffer.from(`MPF\0STRIP_MPF_${CANARY}`, 'latin1');
  const app12Ducky = Buffer.from(`Ducky\0STRIP_APP12_${CANARY}`, 'latin1');
  const app14Adobe = Buffer.from('Adobe\0\x64\x00\x00\x00\x00\x01', 'latin1');
  const dirtyJpg = injectJpegSegmentsAfterSoi(baseJpg, [
    makeJpegSegment(0xe0, app0Marker),
    makeJpegSegment(0xe2, app2Icc),
    makeJpegSegment(0xe2, app2Mpf),
    makeJpegSegment(0xec, app12Ducky),
    makeJpegSegment(0xee, app14Adobe),
  ]);
  const stripped = stripJpegMetadataLossless(dirtyJpg);
  assert.equal(stripped.includes('STRIP_MPF_'), false);
  assert.equal(stripped.includes('STRIP_APP12_'), false);
  assert.equal(stripped.includes(CANARY), false);
  assert.equal(stripped.includes('JFIF\0'), true);
  assert.equal(stripped.includes('ICC_PROFILE\0\x01\x01KEEP_ICC_DATA'), true);
  assert.equal(stripped.includes('Adobe\0'), true);
  const meta = await sharp(stripped).metadata();
  assert.deepEqual([meta.width, meta.height], [32, 24]);
});
