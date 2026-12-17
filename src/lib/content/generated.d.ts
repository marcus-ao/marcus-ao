// 全新安装后的类型检查先于生成步骤，文件本身在 content:refresh 时写入。
// 严禁在文件顶层使用 import/export，否则 TypeScript 会将其视为模块增补而非全局环境声明。
declare module '@generated/version.json' {
  const version: { revision: string; imageQuery: string; siteImage: string };
  export default version;
}

declare module '@generated/search-defaults.json' {
  import type { SearchDefaultItem } from '@/lib/search/pagefind-index';
  const searchDefaults: SearchDefaultItem[];
  export default searchDefaults;
}
