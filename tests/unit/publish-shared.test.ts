import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyBodyRewrites, readObsidianVault } from '../../scripts/publish/obsidian-reader';
import { assertNonImageMagicBytes, SANDBOX_CSP_RECOMMENDATION } from '../../scripts/publish/shared';

test('assertNonImageMagicBytes 正/负向覆盖 .pdf / .mp4 / .webm 魔数校验与常规文本类型放行', () => {
  // 正向：合法 PDF
  assert.doesNotThrow(() => {
    assertNonImageMagicBytes('.pdf', Buffer.from('%PDF-1.7\n1 0 obj\n%%EOF\n'), 'doc.pdf');
  });

  // 正向：合法 32-bit MP4 ftyp box
  const validMp4 = Buffer.from([
    0x00, 0x00, 0x00, 0x10,
    0x66, 0x74, 0x79, 0x70, // ftyp
    0x69, 0x73, 0x6f, 0x6d, // isom
    0x00, 0x00, 0x02, 0x00,
  ]);
  assert.doesNotThrow(() => {
    assertNonImageMagicBytes('.mp4', validMp4, 'clip.mp4');
  });

  // 正向：合法 64-bit largesize MP4 ftyp box
  const validMp4Large = Buffer.alloc(24);
  validMp4Large.writeUInt32BE(1, 0);
  validMp4Large.write('ftyp', 4, 'ascii');
  validMp4Large.writeUInt32BE(0, 8);
  validMp4Large.writeUInt32BE(24, 12);
  validMp4Large.write('isom', 16, 'ascii');
  assert.doesNotThrow(() => {
    assertNonImageMagicBytes('.mp4', validMp4Large, 'large.mp4');
  });

  // 正向：合法 WebM EBML 头
  const validWebm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86]);
  assert.doesNotThrow(() => {
    assertNonImageMagicBytes('.webm', validWebm, 'clip.webm');
  });

  // 常规非魔数类型放行
  assert.doesNotThrow(() => {
    assertNonImageMagicBytes('.csv', Buffer.from('a,b\n1,2\n'), 'table.csv');
    assertNonImageMagicBytes('.json', Buffer.from('{}'), 'data.json');
  });

  // 负向：伪装 PDF
  assert.throws(
    () => assertNonImageMagicBytes('.pdf', Buffer.from('<html>fake</html>'), 'fake.pdf'),
    /PDF 文件头魔数校验失败/,
  );
  assert.throws(
    () => assertNonImageMagicBytes('.pdf', Buffer.from('%PDF'), 'short.pdf'),
    /PDF 文件头魔数校验失败/,
  );

  // 负向：伪装 MP4（长度不足、缺少 ftyp、boxSize 越界或为 0）
  assert.throws(
    () => assertNonImageMagicBytes('.mp4', Buffer.from('short'), 'short.mp4'),
    /MP4 文件头长度不足/,
  );
  assert.throws(
    () => assertNonImageMagicBytes('.mp4', Buffer.from('0123456789abcdef'), 'fake.mp4'),
    /MP4 文件头魔数校验失败/,
  );
  const badSizeMp4 = Buffer.from(validMp4);
  badSizeMp4.writeUInt32BE(0x00ff_ffff, 0);
  assert.throws(
    () => assertNonImageMagicBytes('.mp4', badSizeMp4, 'overflow.mp4'),
    /MP4 文件头魔数校验失败/,
  );
  const zeroSizeMp4 = Buffer.from(validMp4);
  zeroSizeMp4.writeUInt32BE(0, 0);
  assert.throws(
    () => assertNonImageMagicBytes('.mp4', zeroSizeMp4, 'zero.mp4'),
    /MP4 文件头魔数校验失败/,
  );

  // 负向：伪装 WebM
  assert.throws(
    () => assertNonImageMagicBytes('.webm', Buffer.from([0x1a, 0x45, 0x00, 0x00]), 'fake.webm'),
    /WebM 文件头魔数校验失败/,
  );
  assert.throws(
    () => assertNonImageMagicBytes('.webm', Buffer.from([0x1a, 0x45]), 'short.webm'),
    /WebM 文件头魔数校验失败/,
  );
});

test('SANDBOX_CSP_RECOMMENDATION 与 DEVELOPMENT.md 最小权限模板严格一致', async () => {
  const devDoc = await readFile('DEVELOPMENT.md', 'utf8');
  assert.ok(
    devDoc.includes(SANDBOX_CSP_RECOMMENDATION),
    'SANDBOX_CSP_RECOMMENDATION 必须与 DEVELOPMENT.md 模板完全一致',
  );
  assert.ok(SANDBOX_CSP_RECOMMENDATION.includes("default-src 'none'"));
  assert.ok(SANDBOX_CSP_RECOMMENDATION.includes("connect-src 'none'"));
  assert.ok(SANDBOX_CSP_RECOMMENDATION.includes('frame-ancestors https://www.marcusao.stream'));
});

test('readObsidianVault 解码百分号编码的 .md 链接，并在解析期早阻断指向本地路径的引用式链接定义', async t => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'obsidian-reader-p24-'));
  const repoDir = path.join(workDir, 'repo');
  const vaultDir = path.join(workDir, 'vault');
  t.after(() => rm(workDir, { recursive: true, force: true }));

  await mkdir(repoDir, { recursive: true });
  await mkdir(path.join(vaultDir, 'blog'), { recursive: true });

  await writeFile(
    path.join(vaultDir, 'blog/My Note.md'),
    ['---', 'publish: true', 'publish_slug: my-note', 'title: My Note', 'date: "2026-04-01"', '---', '', 'Target A', ''].join('\n'),
  );
  await writeFile(
    path.join(vaultDir, 'blog/中文笔记.md'),
    ['---', 'publish: true', 'publish_slug: zh-note', 'title: 中文笔记', 'date: "2026-04-01"', '---', '', 'Target B', ''].join('\n'),
  );

  // 1. 合法百分号编码 .md 链接（空格 + 中文）+ 合法外链/站内引用式定义全部通过并准确改写。
  const indexNote = path.join(vaultDir, 'blog/index-post.md');
  await writeFile(
    indexNote,
    [
      '---',
      'publish: true',
      'publish_slug: index-post',
      'title: 索引页',
      'date: "2026-04-02"',
      '---',
      '',
      '阅读 [英文笔记](My%20Note.md#sec) 与 [中文笔记](%E4%B8%AD%E6%96%87%E7%AC%94%E8%AE%B0.md)。',
      '',
      '参考 [外链][ext]、[站内][in-blog]、[配图][pic]。',
      '',
      '[ext]: https://example.com',
      '[in-blog]: /blog/my-note',
      '[pic]: /pics/avatar.jpg',
      '',
    ].join('\n'),
  );

  const scan = await readObsidianVault({ vaultPath: vaultDir, repoRoot: repoDir, existingPublicPosts: [] });
  const parsed = scan.posts.find(p => p.postKey === 'blog/index-post');
  assert.ok(parsed);
  const rewritten = applyBodyRewrites(parsed.body, parsed.rewrites, new Map());
  assert.ok(rewritten.includes('[英文笔记](/blog/my-note#sec)'));
  assert.ok(rewritten.includes('[中文笔记](/blog/zh-note)'));

  // 2. 非法百分号编码 .md 链接立即抛带行号错误。
  await writeFile(
    indexNote,
    [
      '---',
      'publish: true',
      'publish_slug: index-post',
      'title: 索引页',
      'date: "2026-04-02"',
      '---',
      '',
      '错误编码 [坏链](bad%ZZ.md)。',
      '',
    ].join('\n'),
  );
  await assert.rejects(
    () => readObsidianVault({ vaultPath: vaultDir, repoRoot: repoDir, existingPublicPosts: [] }),
    /blog\/index-post\.md:8 \[link\] Markdown 链接百分号编码无效/,
  );

  // 3. 引用式定义指向相对本地路径在解析期立即报错阻断并指出文件与行号。
  await writeFile(
    indexNote,
    [
      '---',
      'publish: true',
      'publish_slug: index-post',
      'title: 索引页',
      'date: "2026-04-02"',
      '---',
      '',
      '查看 ![图示][local-img]。',
      '',
      '[local-img]: ./diagram.png',
      '',
    ].join('\n'),
  );
  await assert.rejects(
    () => readObsidianVault({ vaultPath: vaultDir, repoRoot: repoDir, existingPublicPosts: [] }),
    /blog\/index-post\.md:10 \[definition\].*行内链接/,
  );
});
