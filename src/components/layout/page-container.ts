/**
 * 全站顶栏、列表页与文章页共享的水平容器宽度（75rem）及各断点安全区左右留白，
 * 确保导航栏与文章标题/正文在所有断点严格左对齐。
 */
export const PAGE_CONTAINER_CLASS =
  'mx-auto w-full max-w-[75rem] box-border pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))] compact:pl-[max(15px,env(safe-area-inset-left))] compact:pr-[max(15px,env(safe-area-inset-right))] narrow:pl-[max(10px,env(safe-area-inset-left))] narrow:pr-[max(10px,env(safe-area-inset-right))]';
