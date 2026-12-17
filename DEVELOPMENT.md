# 本地写作与发布维护

这是个人博客 [marcusao.stream](https://www.marcusao.stream) 的本地维护手册。本仓库对外公开，未公开的草稿留在私人 Obsidian 库里，本地路径和 Cloudflare R2 密钥只放在 `.env.local` 中，都不会提交到 Git。

## 目录速览

- `content/`：公开文章（`blog/`、`share/`）以及 `<= 1 MB` 的本地附件。
- `manifests/`：本地附件清单、R2 媒体清单、Obsidian 同步记录、字体来源与已撤回黑名单。
- `src/`：Next.js 页面、组件、样式和内容编译逻辑。
- `scripts/`：发稿同步、媒体/字体维护与校验脚本。
- `build/`、`public/content/`、`public/pagefind/`：自动生成的中间产物与搜索索引（已忽略，不进 Git）。

## 1. 环境准备与本地预览

使用 Node 26（见 [`.node-version`](.node-version)）和 `pnpm@12.29.0`：

```bash
fnm use
pnpm install --frozen-lockfile
cp .env.example .env.local
```

`.env.local` 里的变量分两类：

- **公开域名（已有默认值，通常无需修改）**：`NEXT_PUBLIC_SITE_URL`（主站）、`NEXT_PUBLIC_ASSET_CDN_ORIGIN`（R2 资源域 `assets.marcusao.stream`），以及预留的 `NEXT_PUBLIC_SANDBOX_ORIGIN`（未来托管交互 HTML 演示时使用，必须配置独立根域，不能用 `*.marcusao.stream`）。
- **本地私密配置（仅本机脚本使用）**：`OBSIDIAN_VAULT_PATH` 与 `R2_ENDPOINT_URL`、`R2_BUCKET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`。切勿加 `NEXT_PUBLIC_` 前缀；普通的本地构建、CI 和 Vercel 部署都不依赖它们。

启动本地预览（启动前会自动跑 `pnpm content:refresh`）：

```bash
pnpm dev --hostname 127.0.0.1
```

直接改过 `content/` 后，在另一个终端运行 `pnpm content:refresh` 刷新编译结果和搜索索引。不要在同一工作区同时执行 `dev`、`build` 和 `clean`。

## 2. 从 Obsidian 发稿

### 第一步：补齐笔记 Frontmatter

- **必填**：`publish: true`、`title`、`date`（`YYYY-MM-DD`）。如果笔记不在 Vault 的 `blog/` 或 `share/` 目录下，还需加上 `publish_section`（`blog` 或 `share`）。
- **选填**：`publish_slug`、`description`、`tags`（字符串数组，自动去重）、`image`、`locale`（`zh-CN` | `en-US`）、`updated`（不早于 `date`）、`album`、`artist`、`albumDate`。`status` 默认即为 `published`（只有写成 `draft` 才会被跳过）；其他私人属性在导出时会自动剔除。
- **图片与双链**：标准 Markdown 图片和 Obsidian `![[file.png|说明]]` 均可使用（`|600` 这类尺寸后缀会自动去掉）。跨篇 `[[WikiLink]]` 只能指向同样公开的文章，引用私稿会直接报错并标出行号。

### 第二步：预览并同步到仓库

```bash
pnpm publish:prep --dry-run   # 仅预览变更，不写文件、不上传 R2
pnpm publish:prep              # 确认变更后写入仓库并刷新内容
```

脚本只读扫描私人 Vault，不会修改原笔记，并自动处理以下事项：

- 清理所有图片的 EXIF/IPTC/XMP 等隐私信息；静态 PNG/JPEG 在体积更小时转为 WebP，动图（GIF / 动态 WebP / APNG）保留原帧。
- `<= 1 MB` 的静态图和 `.pdf`/`.csv`/`.json`/`.xml` 留在 `content/`（登记在 [`manifests/asset-approvals.json`](manifests/asset-approvals.json)）；`> 1 MB` 的文件、动图以及 `.mp4`/`.webm`/`.html` 自动上传到 R2（登记在 [`manifests/media-r2.json`](manifests/media-r2.json)）。
- 同步记录保存在 [`manifests/obsidian-managed.json`](manifests/obsidian-managed.json)（只存路径哈希，不存私人 Vault 明文路径）。
- 写入后自动执行 `pnpm content:refresh` 校验内容并重建 Pagefind 搜索索引。

> 注意：视频（`.mp4` / `.webm`）和 `.pdf` 仅做格式校验，不会自动清理设备、定位或作者信息，发布前请先用 `ffmpeg -map_metadata -1 -c copy` 或 `exiftool` 手动处理。

### 第三步：复核并提交

```bash
git status --short --branch
git diff -- content/ manifests/
```

确认公开正文、图片和清单变动无误后，自行 `git commit` 并推送即可触发 Vercel 部署。

## 3. 撤稿与 R2 媒体管理

- **普通取消发布**：在 Obsidian 中将 `publish` 改为 `false`，重新运行 `pnpm publish:prep`。文章和独占的本地附件会自动删除，不再被引用的 R2 文件会被标为 `orphaned`。
- **清理孤立 R2 文件**：

  ```bash
  pnpm media:gc --dry-run
  pnpm media:gc
  ```

- **敏感误发紧急撤回**：

  ```bash
  pnpm media:retire <logicalKey>
  ```

  命令会把文件哈希和路径写入永久黑名单（[`manifests/retired-hashes.json`](manifests/retired-hashes.json)、[`manifests/retired-paths.json`](manifests/retired-paths.json)），删除本地与 R2 对应文件，并扫描出正文中残留的引用。完成后请立刻去 Cloudflare 控制台按 URL 清除缓存（Purge Cache）；若已推送到公开仓库且涉及敏感信息，还需清理 Git 历史与旧的 Vercel 部署。

- **手动上传单个文件到 R2**：

  ```bash
  pnpm media:upload <本地文件> --key <logicalKey> --use <image|cover|embed|download>
  ```

- **检查与补传 R2 文件**：

  ```bash
  pnpm media:verify            # 检查清单中全部 active R2 文件是否存在且完整
  pnpm media:verify --restore  # 缺失时从私人 Vault 核对原件后重新处理并补传
  ```

## 4. 字体与 R2 配置（偶尔维护）

拉丁字体保存在 `public/fonts/`；中文字体（思源宋体 / 思源黑体 400、700）已切分托管在 R2，日常写稿和构建都不需要重新处理。

只有在升级中文字体或调整切分参数时，将 4 份官方静态 TTF 放入本地 `fonts-src/`（文件名与 SHA-256 见 [`manifests/font-sources.json`](manifests/font-sources.json)），再运行：

```bash
pnpm fonts:split --dry-run
pnpm fonts:split
```

上传并通过 CORS 检查后，脚本会自动更新 [`src/styles/fonts-cjk-r2.css`](src/styles/fonts-cjk-r2.css)。若更新了 `NotoSerifSC-Regular.ttf`，还需按终端提示把新的哈希与路径同步到 [`src/lib/og/og-font.ts`](src/lib/og/og-font.ts)（CI / Vercel 冷构建缺少本地 `fonts-src/` 时，会从该 R2 地址拉取并缓存这份字体用于生成 OG 分享图）。

### R2 桶 CORS 规则

在 Cloudflare R2 桶设置中配置以下规则，保证网页字体加载和文章图片灯箱的复制/下载正常：

```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag", "Content-Length", "Content-Type"],
    "MaxAgeSeconds": 86400
  }
]
```

### 交互 HTML 沙箱响应头（预留）

如果未来启用 `NEXT_PUBLIC_SANDBOX_ORIGIN` 托管独立交互 HTML 演示，需在 Cloudflare 为该域名配置以下响应头，与主站隔离：

```http
Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors https://www.marcusao.stream
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

## 5. 发布前检查与构建开关

常规改动后可按下面顺序做完整校验（与 CI 保持一致）：

```bash
pnpm run lint && pnpm run typecheck && pnpm test
pnpm run content:check && pnpm run build
pnpm run verify:site && pnpm run verify:browser
```

- `verify:browser` 默认跑 Chromium；如需同时测 Firefox 和 WebKit，先装浏览器 `pnpm exec playwright install chromium firefox webkit`，再执行 `pnpm run verify:browser -- --browser all`。
- 需要分析冷/热构建耗时或页面资源体积时，可运行 `pnpm run measure:build`（支持 `--time`、`--artifacts` 与 `--output`）。

两个构建期环境变量（日常无需设置）：

- **`BLOG_ANALYTICS=on`**：仅在 Vercel 生产环境开启访问统计（本地与预览默认关闭），只上报公开页面纯路径，不带查询参数和锚点。
- **`BLOG_CSP=baseline`**：应急回退开关，将默认较严的 CSP 策略降级为基础策略；修改后需重新执行 `pnpm build` 并复跑 `pnpm verify:site`。
