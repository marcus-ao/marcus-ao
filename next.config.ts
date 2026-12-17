import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { readFileSync } from "node:fs";
import { getPublicEnv } from "./src/lib/config/env";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const { assetCdnOrigin, sandboxOrigin } = getPublicEnv();
const assetUrl = new URL(assetCdnOrigin);

// 静态页面包含框架启动代码、主题脚本、公式样式和图片占位。开发热更新只用基础策略。
const baseline = "base-uri 'self'; object-src 'none'; frame-ancestors 'none'";
const pagePolicy = process.env.NODE_ENV !== "production" || process.env.BLOG_CSP === "baseline" ? baseline : [
  "default-src 'self'", baseline, "form-action 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'", "script-src-attr 'none'", "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: ${assetCdnOrigin}`, `font-src 'self' ${assetCdnOrigin}`,
  `connect-src 'self' ${assetCdnOrigin}`, `media-src 'self' ${assetCdnOrigin}`,
  `frame-src ${sandboxOrigin ?? "'none'"}`,
].join("; ");

// 只将已批准下载路径（含等价百分号编码变体）留给下载路由下发 sandbox CSP，
// 使 /content/* 下的图片、不存在路径和已撤回旧地址均获得完整页面 HTTP CSP。
function encodeRegexChar(char: string): string {
  const escaped = char.replace(/[.*+?^${}()|[\]\\:]/g, "\\$&");
  const bytes = Buffer.from(char, "utf8");
  const encoded = [...bytes].map(b => `%${b.toString(16).padStart(2, "0")}`).join("");
  return `(?:${escaped}|${encoded})`;
}

function pageCspSource(): string {
  const fallback = String.raw`/((?!content/).*|content/.*\.(?:jpe?g|png|webp|avif|gif))`;
  const file = path.join(projectRoot, "build/content/resources.json");
  try {
    const inventory: Array<{ key: string; origin?: string; uses?: string[] }> = JSON.parse(readFileSync(file, "utf8"));
    const downloads = inventory.filter(item => (item.origin ?? "local") === "local" && item.uses?.includes("download"));
    if (!downloads.length) return "/:path*";
    if (downloads.length > 32) return fallback;
    const patterns = downloads.map(item =>
      item.key.split("/").map(seg => [...seg].map(encodeRegexChar).join("")).join("/")
    );
    return `/((?!content/(?:${patterns.join("|")})$).*)`;
  } catch {
    return fallback;
  }
}

// 优化器在命中旧缓存前校验源图查询。撤回和同名换图会更换整个图集的版本。
function publishedImages() {
  const file = path.join(projectRoot, "build/content/version.json");
  const { imageQuery } = JSON.parse(readFileSync(file, "utf8"));
  if (!/^\?v=[a-f0-9]{16}$/.test(imageQuery)) throw new Error("公开图片版本无效，请先刷新内容");
  return [{ pathname: "/**", search: imageQuery }];
}

// 只匹配路径中无法按 UTF-8 一次解码的输入，保留静态路由和逐段编码。
const hex = '[0-9a-fA-F]';
const tail = `%[89abAB]${hex}`;
const ascii = `%[0-7]${hex}`;
const two = `%(?:[cC][2-9a-fA-F]|[dD]${hex})${tail}`;
const three = `%[eE](?:0%[abAB]${hex}|[1-9a-cA-CeEfF]${tail}|[dD]%[89]${hex})${tail}`;
const four = `%[fF](?:0%[9abAB]${hex}|[1-3]${tail}|4%8${hex})${tail}${tail}`;

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // 非法百分号或 UTF-8 序列会在 Next 解析参数时触发 500，提前交给站点已有的 404 页。
  rewrites() {
    return {
      beforeFiles: [{
        // 即使清单中没有同名条目，直接请求模板路径也会触发框架反复匹配。
        source: String.raw`/((?:blog|share|og/(?:(?:%5b|\[)section(?:%5d|\])|blog|share))/(?:%5b|\[)\.\.\.slug(?:%5d|\])|content/(?:%5b|\[)\.\.\.file(?:%5d|\])|tags/(?:%5b|\[)tag(?:%5d|\]))`,
        destination: "/invalid-path-encoding",
      }, {
        source: `/((?:blog|share|tags|og|content)/(?!(?:[^%]|${ascii}|${two}|${three}|${four})*$).*)`,
        destination: "/invalid-path-encoding",
      }],
      afterFiles: [],
      fallback: [],
    };
  },
  headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        // Next 会保留此处已设置的头。数据附件的隔离策略由静态路由和文件一起返回。
        source: pageCspSource(),
        headers: [{ key: "Content-Security-Policy", value: pagePolicy }],
      },
    ];
  },
  // 开发服务器不应向仓库的人工维护规则追加框架说明。
  agentRules: false,
  experimental: { agentUpgrade: false },
  outputFileTracingRoot: projectRoot,
  images: {
    localPatterns: process.env.NODE_ENV === "development" ? [] : publishedImages(),
    remotePatterns: [
      {
        protocol: "https",
        hostname: assetUrl.hostname,
        ...(assetUrl.port ? { port: assetUrl.port } : {}),
        pathname: "/media/**",
      },
    ],
    formats: ['image/avif', 'image/webp'],
  },
};

export default nextConfig;
