<div align="center">

# Marcus Ao

**Personal blog & digital garden — static-first Next.js 16 architecture powered by a private Obsidian publishing workflow.**

[![Website](https://img.shields.io/badge/Website-marcusao.stream-6D4AFF?style=flat-square&logo=vercel&logoColor=white)](https://www.marcusao.stream)
[![Blog](https://img.shields.io/badge/Blog-Read%20notes-1A1A1A?style=flat-square&logo=readme&logoColor=white)](https://www.marcusao.stream/blog)
[![Share](https://img.shields.io/badge/Share-Essays-5A3AE0?style=flat-square)](https://www.marcusao.stream/share)
[![Email](https://img.shields.io/badge/Email-EA4335?style=flat-square&logo=gmail&logoColor=white)](mailto:soulboymarcus@gmail.com)

</div>

---

## 核心架构特性

- **Next.js 16 静态优先**：基于 App Router + Turbopack 与独立预编译内容管线（`build/content/`），冷构建每篇公开文章仅编译 1 次、热构建零重编，纯静态渲染零运行期数据库依赖。
- **Obsidian 单向原子发稿**：`pnpm publish:prep` 以严格只读方式从本地私人 Vault 抽取 `publish: true` 笔记，按 11 字段公开白名单脱敏并拦截未公开 `[[WikiLink]]` 泄漏，经暂存区审阅确认后原子落盘。
- **全平台统一思源中文字体分片**：中文标题与正文采用思源宋体 / 思源黑体 400 + 700 静态字重，离线切分托管至 Cloudflare R2 按需加载 Unicode 分片；拉丁字体本地内联，零 Python 依赖。`pnpm test` 与 `pnpm content:check` 100% 离线；当冷构建环境（如 CI / Vercel）不存在本地 `fonts-src/` 与 `.next/cache/og-fonts/` 时，`pnpm build` 会向公开 R2 不可变 URL 拉取一次经 SHA-256 强校验的 OG 静态源字体并缓存。
- **R2 媒体分级与块级去 EXIF**：全格式剥离 EXIF/IPTC/XMP 元数据；`<= 1 MB` 静态图转 WebP 留 Git，`> 1 MB` 与动图/音视频上 R2 并登记清单；正文保留原生手势图片灯箱（支持跨域 Canvas 复制与 CORS Blob 下载）。
- **Tailwind CSS v4 + shadcn/ui 与按需样式隔离**：全站非正文 UI 基于 Tailwind v4 语义令牌与无障碍组件构建，文章排版 `prose.css` 与数学公式 `katex.min.css` 仅在对应文章页按需加载。
- **Pagefind 单库中英文检索**：构建期输出单个 `zh-cn` WASM 索引至 `public/pagefind/`，打开搜索框时按需懒加载，支持中英文短词、专有名词与 `<mark>` 高亮，内置 Safari / macOS 中文输入法（IME）防误触与断网自动恢复。
- **严苛内容安全策略（CSP）与撤回阻断**：默认开启同源 / R2 精确白名单 CSP（`'wasm-unsafe-eval'` 仅服务 Pagefind）、后置安全嵌入注册表、独立 eTLD+1 沙箱域约束，以及基于 SHA-256 的永久撤回清单。

---

## 7 层仓库目录速览

```text
marcus-ao/
├── src/
│   ├── app/             # Next.js App Router 纯路由壳（零 CSS / 业务子组件）
│   ├── components/      # 领域 UI 组件（ui / layout / catalog / article / search / common）
│   ├── providers/       # 客户端上下文（ThemeProvider 与 View Transitions）
│   ├── styles/          # globals.css、fonts.css、fonts-cjk-r2.css 与文章按需 prose.css
│   └── lib/             # 纯领域核心层（config / content / media / og / search / utils）
├── content/             # 脱敏后的公开 Markdown（blog / share）与 <=1MB 本地附件
├── manifests/           # 资产审批、R2 媒体清单、Obsidian 托管哈希、字体来源与撤回清单
├── public/              # 固定公共静态资产、拉丁字体（pagefind/ 与 content/ 为构建生成物）
├── scripts/             # 全 TypeScript 运维工具（content / media / publish / verify）
├── tests/               # 单元测试（unit/）、集成测试（integration/）、三引擎 E2E（e2e/）与夹具
└── build/               # 预编译中间产物与构建缓存（已忽略，不入 Git）
```

---

## 本地快速运行

前置环境：Node.js `26`（见 [`.node-version`](.node-version)）与 `pnpm@12.29.0`。

```bash
fnm use
pnpm install --frozen-lockfile
pnpm dev --hostname 127.0.0.1
```

常用检验命令：

```bash
pnpm run lint && pnpm run typecheck && pnpm test
pnpm run content:check && pnpm run build
pnpm run verify:site && pnpm run verify:browser -- --browser all
```

完整的 Obsidian 3 步发稿流程、Cloudflare R2 / 字体切分 / 沙箱配置、撤稿应急与灾备回灌手册，请参阅 **[DEVELOPMENT.md](DEVELOPMENT.md)**。
