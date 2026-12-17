# 本地开发、发稿与运维手册

> 面向日常 Obsidian 写作与静态博客运维。本仓库对外公开，未公开私稿、私人 Vault 路径与 R2 密钥严禁进入 Git。

## 1. 环境初始化

1. 切换 Node 26（与根目录 [`.node-version`](.node-version) 一致）并按锁文件安装依赖（pnpm `12.29.0`）：

   ```bash
   fnm use
   pnpm install --frozen-lockfile
   ```

2. 复制 [`.env.example`](.env.example) 为 `.env.local`（已被 `.gitignore` 忽略），按需填写本机发稿与 R2 运维变量：

   ```bash
   cp .env.example .env.local
   ```

   - `NEXT_PUBLIC_SITE_URL` / `NEXT_PUBLIC_ASSET_CDN_ORIGIN`：公开主站与 R2 资源域名（默认值已内置，可按需覆盖）。
   - `NEXT_PUBLIC_SANDBOX_ORIGIN`：预留独立交互 HTML 沙箱域名，必须为独立 eTLD+1 根域（严禁使用 `*.marcusao.stream` 子域）。
   - `OBSIDIAN_VAULT_PATH`、`R2_ENDPOINT_URL`、`R2_BUCKET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`：**仅本机发稿 / R2 运维 CLI 使用**，严禁添加 `NEXT_PUBLIC_` 前缀；常规 `pnpm build`、CI 与 Vercel 部署均不依赖上述私密变量。

3. 启动本地开发预览（`predev` 自动执行 `pnpm content:refresh`）：

   ```bash
   pnpm dev --hostname 127.0.0.1
   ```

   在本地修改 `content/` 后，于另一终端运行 `pnpm content:refresh` 刷新预编译产物与搜索索引；切勿在同一工作区并发运行 `dev`、`build` 与 `clean`。

---

## 2. 日常 3 步 Obsidian 发稿手册

### 第 1 步：在私人 Obsidian Vault 写稿

为准备公开的笔记补齐 Frontmatter（其余私人字段会在脱敏阶段自动剥离，绝不写入公开仓库）：

- **必填字段**：`publish: true`、`status: published`、`title`、`date`（`YYYY-MM-DD`）。
- **可选公开白名单字段**：`publish_section`（`blog` | `share`，默认按目录推导）、`publish_slug`、`description`、`tags`（字符串数组，同篇去重）、`image`、`locale`（`en-US` | `zh-CN`）、`updated`（不得早于 `date`）、`album`、`artist`、`albumDate`。
- **嵌图与跨篇引用**：
  - 支持标准 Markdown `![alt](file.png)` 与 Obsidian `![[file.png|说明]]`（自动剥离 `|600`、`600x400` 等尺寸参数，保留文本说明）。
  - 跨篇 `[[WikiLink]]` 引用的目标笔记**必须同时标记 `publish: true`**，否则准备阶段立即阻断并报告精确文件与行号，防止私有草稿标题或路径泄漏。

### 第 2 步：一键原子准备（预览 → 确认落盘）

```bash
# 1. 干跑预览：零写盘、零 R2 上传，核对新增/更新/撤稿与附件体积分级
pnpm publish:prep --dry-run

# 2. 正式执行：交互确认脱敏摘要后原子落盘
pnpm publish:prep
```

`pnpm publish:prep` 严格以**只读方式**扫描私人 Vault，并在隔离暂存区完成全链路处理：
- 校验 `sourceSha256` 复用未变更资源，拒绝符号链接越界与隐藏目录绕过；
- 所有图片执行块级去 EXIF/IPTC/XMP 元数据；静态图转 WebP，动图（GIF / 动态 WebP / APNG）保留原帧；**注意：自动脱敏仅覆盖图片，视频（`.mp4` / `.webm`）与 `.pdf` 仅做文件头魔数校验、不会自动剥离 GPS/设备/作者元数据，发布前请使用 `ffmpeg -map_metadata -1 -c copy` 或 `exiftool` 手动脱敏**；
- `<= 1 MB` 静态图留存 Git（`content/` + [`manifests/asset-approvals.json`](manifests/asset-approvals.json)），`> 1 MB` 与动图/视频上传至 R2（[`manifests/media-r2.json`](manifests/media-r2.json)）；
- 更新 [`manifests/obsidian-managed.json`](manifests/obsidian-managed.json)（仅记录 Vault 相对路径的 SHA-256 哈希，不存明文路径）；
- 自动调用 `content:refresh` 校验内容、刷新 `build/content/` 产物与 `public/pagefind/` 单库索引。

### 第 3 步：人工复核与提交上线

```bash
git status --short --branch
git diff -- content/ manifests/
```

逐项复核脱敏后的公开正文、图片替代文本与清单差异，确认无敏感信息后由站主自行执行 `git commit` 与推送触发 Vercel 构建。

---

## 3. Cloudflare R2、中文字体与安全沙箱速查

### 3.1 R2 公开资产桶 CORS 配置（`assets.marcusao.stream`）

在 Cloudflare R2 桶设置中配置以下 CORS 规则，确保浏览器跨域字体加载、灯箱 Canvas 复制图片与 Blob 下载正常工作：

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

### 3.2 一次性中文字体切分（`pnpm fonts:split`）

`pnpm test` 与 `pnpm content:check` 100% 离线、零外部网络依赖；当冷构建环境（如 CI / Vercel）不存在本地 `fonts-src/` 与 `.next/cache/og-fonts/` 缓存时，`pnpm build` 会向公开 R2 不可变 URL 拉取一次经 SHA-256 强校验的 OG 静态源字体并缓存。日常构建无需重新切分，仅在升级思源宋体/黑体版本或调整切分策略时执行：

1. 在已忽略的根目录 `fonts-src/` 放入 4 份官方静态 TTF（文件名与 SHA-256 见 [`manifests/font-sources.json`](manifests/font-sources.json)）：
   - `NotoSerifSC-Regular.ttf`、`NotoSerifSC-Bold.ttf`
   - `NotoSansSC-Regular.ttf`、`NotoSansSC-Bold.ttf`
2. 先干跑验证，再正式切分并上传 R2：

   ```bash
   pnpm fonts:split --dry-run
   pnpm fonts:split
   ```

   脚本按锁定版本通过 `pnpm dlx` 离线调用 `cn-font-split@8.0.0` 生成 400 + 700 分片，全部上传至 R2 并通过 CORS 自检后，原子更新 [`src/styles/fonts-cjk-r2.css`](src/styles/fonts-cjk-r2.css)。

### 3.3 预留独立 HTML 沙箱桶响应头模板

若未来启用 `NEXT_PUBLIC_SANDBOX_ORIGIN`（独立 eTLD+1 根域）托管交互 HTML 演示，必须在 Cloudflare Transform Rules / Worker 强制下发以下响应头，隔离主站 Cookie、Storage 与同源权限：

```http
Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors https://www.marcusao.stream
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

---

## 4. 撤稿、应急处置与灾备回灌

- **普通取消发布**：在私人 Vault 中将笔记 Frontmatter 改为 `publish: false`，重新运行 `pnpm publish:prep`。托管文章与独占本地附件会自动移除，不再被引用的独占 R2 资源会标记为 `status: "orphaned"`。
- **定期孤立对象清理**：

  ```bash
  pnpm media:gc --dry-run
  pnpm media:gc
  ```

- **敏感误发紧急撤回**：

  ```bash
  pnpm media:retire <logicalKey>
  ```

  1. 命令会永久将成品（及已知源文件）哈希写入 [`manifests/retired-hashes.json`](manifests/retired-hashes.json)、将小写两段相对路径写入 [`manifests/retired-paths.json`](manifests/retired-paths.json)，删除本地文件与 R2 远端对象，并阻止后续构建或回灌再次引入。
  2. 立即在 Cloudflare 控制台执行 **Purge Cache（按精确 URL 清除边缘缓存）**。
  3. **Git 历史注意**：仅在新提交中删除文件不会抹除公开 Git 历史或历史 Vercel 部署；如涉及真实凭据或高敏泄露，须同步轮换凭据、按需重写 Git 历史并清理旧部署。

- **手动上传单个媒体资产**：

  ```bash
  pnpm media:upload <localFile> --key <logicalKey> --use <image|cover|embed|download>
  ```

- **云存储完整性巡检与一键灾备回灌**：

  ```bash
  # 只读巡检：并发核对 manifests/media-r2.json 中全部 active 对象是否存在且大小匹配
  pnpm media:verify

  # 灾备回灌：从私人 Vault 按 sourceSha256 核验原件后重新去 EXIF 转码并回传缺失对象（自动拦截已撤回路径/哈希）
  pnpm media:verify --restore
  ```

---

## 5. 本地全量验收与构建基准

在干净工作树中顺序执行以下全量门禁（首次或升级 Playwright 后先装三引擎）：

```bash
pnpm exec playwright install chromium firefox webkit

git status --short --branch
git diff --check
pnpm install --frozen-lockfile
pnpm audit --prod --audit-level=high
pnpm audit --audit-level=high
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run content:check
pnpm run clean
pnpm run build
pnpm run verify:site
pnpm run verify:browser -- --browser all
git status --short --branch
```

### 构建期安全与统计开关

- **`BLOG_CSP=baseline`**：仅作应急回退开关（构建期生效）。默认生产构建下发严苛同源/R2/沙箱 CSP（含 `'wasm-unsafe-eval'` 支持 Pagefind）；设为 `baseline` 后退回 `base-uri 'self'; object-src 'none'; frame-ancestors 'none'`，同时保留本地下载路由的独立 sandbox 隔离头。调整开关后须重新 `pnpm build` 并在同环境变量下复跑 `pnpm verify:site`。
- **`BLOG_ANALYTICS=on`**：仅在 Vercel 生产环境显式启用，本机与预览默认关闭。启用后仅上报站点地图内同源页面路径，并自动剥离查询参数与片段。

### 冷/热构建性能复测

```bash
measure_dir="$(mktemp -d)"
pnpm run clean
pnpm run measure:build -- --time --output "$measure_dir/time-1.json"
pnpm run clean
pnpm run measure:build -- --time --output "$measure_dir/time-2.json"
pnpm run clean
pnpm run measure:build -- --time --output "$measure_dir/time-3.json"
pnpm run clean
pnpm run measure:build -- --output "$measure_dir/cold.json"
pnpm run measure:build -- --output "$measure_dir/warm.json"
pnpm run measure:build -- --artifacts --output "$measure_dir/files.json"
```

核验目标：冷构建每篇公开文章仅编译 1 次（`prepare.compile.calls === prepare.compile.unique` 且 `next` 不读取/编译 Markdown）、热构建 `prepare.compile.calls === 0`，且 `/`, `/blog`, `/share`, `/tags` 未混入 `prose.css` 与 `katex.min.css`。
