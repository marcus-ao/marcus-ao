const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = process.cwd();
const contentRoot = path.join(root, 'content');
const outputDir = path.join(root, 'public', 'fonts');
// Source fonts are resolved from a repo-local `fonts-src/` folder first (drop the
// .ttf files there to rebuild the subset on macOS/Linux), then fall back to the
// Windows system font path. This keeps font rebuilding possible on any OS.
const localFontDir = path.join(root, 'fonts-src');

function resolveSource(filename, systemPath) {
  const localPath = path.join(localFontDir, filename);
  return fs.existsSync(localPath) ? localPath : systemPath;
}

// Both families are emitted as .woff, because that is the only format the site
// loads: the @font-face rules in app/globals.css reference .woff, and the OG
// image route feeds the serif .woff straight to satori, which cannot read
// woff2. Each family must be subset from its own source — an earlier revision
// built the serif .woff from Deng.ttf (DengXian, Windows-only), which silently
// swapped the heading typeface whenever the site was rebuilt on Windows.
const fontSources = [
  {
    label: 'Noto Serif SC',
    source: resolveSource('NotoSerifSC-VF.ttf', 'C:\\Windows\\Fonts\\NotoSerifSC-VF.ttf'),
    output: path.join(outputDir, 'noto-serif-sc-subset.woff'),
  },
  {
    label: 'Noto Sans SC',
    source: resolveSource('NotoSansSC-VF.ttf', 'C:\\Windows\\Fonts\\NotoSansSC-VF.ttf'),
    output: path.join(outputDir, 'noto-sans-sc-subset.woff'),
  },
];
const baseSubsetChars = Array.from({ length: 95 }, (_, index) => String.fromCharCode(index + 32)).join('')
  + '·，。；：！？、（）《》“”‘’—…￥';

async function collectTextFiles(dir) {
  if (!(await fs.pathExists(dir))) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectTextFiles(entryPath);
    if (entry.isFile() && entry.name.endsWith('.md')) return [entryPath];
    return [];
  }));
  return nested.flat();
}

function extractChars(text) {
  const chars = new Set(baseSubsetChars);
  for (const char of text) {
    const code = char.codePointAt(0);
    // ASCII is rendered by the Latin web fonts; C0/C1 control characters and
    // whitespace never need a glyph. EVERYTHING else that actually appears in
    // the content \u2014 CJK, fullwidth & CJK punctuation, and symbols such as
    // \u2103 \u2109 \u2116 \u00b1 \u00d7 \u00f7 and en/em dashes \u2014 must be in the subset. Otherwise those
    // characters fall back to a system font (e.g. PingFang on macOS) whose
    // metrics differ from Noto, making glyphs look uneven in size/weight
    // within the same line. Subsetting by the characters actually used (rather
    // than a fixed list of Unicode blocks) guarantees nothing is ever missed.
    if (code < 0x80) continue;
    if (code >= 0x80 && code <= 0x9f) continue;
    if (/\s/u.test(char)) continue;
    chars.add(char);
  }
  return Array.from(chars).join('');
}

async function main() {
  const files = await collectTextFiles(contentRoot);
  const content = (await Promise.all(files.map(file => fs.readFile(file, 'utf8')))).join('\n');
  const chars = extractChars(content);

  if (!chars) {
    console.log('No CJK characters found; skipping font subsetting.');
    return;
  }

  await fs.ensureDir(outputDir);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marcus-font-subset-'));

  try {
    const textFile = path.join(tempDir, 'chars.txt');
    await fs.writeFile(textFile, chars, 'utf8');

    for (const font of fontSources) {
      if (!(await fs.pathExists(font.source))) {
        if (await fs.pathExists(font.output)) {
          console.warn(`${font.label} source font not found; keeping existing subset.`);
        } else {
          console.warn(`${font.label} source font not found; subset was not generated.`);
        }
        continue;
      }

      // The Noto source files are variable fonts whose default instance is the
      // thinnest weight (wght 200 for serif, 100 for sans), so they cannot be
      // shipped as-is: satori — which renders the OG images from the serif
      // .woff — has no variable-font support and would fall back to that thin
      // default. Pin wght=400 and flatten to a static font, matching the
      // Regular/usWeightClass=400 subsets the site has always served.
      // Subsetting before instancing keeps this fast (~1s per step instead of
      // instancing the full 25 MB source) and drops the variation tables,
      // roughly halving the output.
      const stem = path.basename(font.output, '.woff');
      const subsetArgs = [`--text-file=${textFile}`, '--layout-features=*', '--drop-tables+=meta'];
      const variableSubset = path.join(tempDir, `${stem}-variable.ttf`);
      const staticSubset = path.join(tempDir, `${stem}-static.ttf`);

      execFileSync('pyftsubset', [
        font.source,
        ...subsetArgs,
        '--output-file=' + variableSubset,
      ], { stdio: 'inherit' });

      let flattened = variableSubset;
      try {
        execFileSync('fonttools', [
          'varLib.instancer',
          variableSubset,
          'wght=400',
          '--static',
          '-o', staticSubset,
        ], { stdio: 'inherit' });
        flattened = staticSubset;
      } catch {
        // A static source (e.g. a hand-placed .ttf in fonts-src/) has no axes to
        // pin; subsetting it directly is already correct.
        console.warn(`${font.label} has no variable axes; using the subset as-is.`);
      }

      execFileSync('pyftsubset', [
        flattened,
        ...subsetArgs,
        '--flavor=woff',
        '--output-file=' + font.output,
      ], { stdio: 'inherit' });

      const size = (await fs.stat(font.output)).size;
      console.log(`Wrote ${path.relative(root, font.output)} (${(size / 1024).toFixed(1)} KB).`);
    }
  } finally {
    await fs.remove(tempDir);
  }
}

main().catch((error) => {
  console.error('Font subsetting failed:', error);
  process.exit(1);
});
