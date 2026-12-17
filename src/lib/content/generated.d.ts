import type { SearchDefaultItem } from '@/lib/search/pagefind-index';

// 全新安装后的类型检查先于生成步骤，文件本身在 content:refresh 时写入。
declare module '@generated/version.json' {
  const version: { revision: string; imageQuery: string; siteImage: string };
  export default version;
}

declare module '@generated/search-defaults.json' {
  const searchDefaults: SearchDefaultItem[];
  export default searchDefaults;
}
