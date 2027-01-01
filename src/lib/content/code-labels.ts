export type CodeBlockLabels = {
  code: string;
  collapse: string;
  collapseAria: string;
  copy: string;
  copied: string;
  copiedAria: string;
  copyAria: string;
  copyFailed: string;
  copyFailedAria: string;
  /** 整站小组件鼠标悬浮提示统一采用英文。 */
  copyTitle: string;
  copiedTitle: string;
  copyFailedTitle: string;
  expand: string;
  expandAria: string;
  expandLines: (count: number) => string;
  lineCount: (count: number) => string;
  wrap: string;
  unwrap: string;
  wrapTitle: string;
  unwrapTitle: string;
  wrapAria: string;
};

const TOOLTIP_EN = {
  copyTitle: 'Copy',
  copiedTitle: 'Copied',
  copyFailedTitle: 'Copy failed',
  wrapTitle: 'Wrap lines',
  unwrapTitle: 'No wrap',
} as const;

export function getCodeBlockLabels(locale = 'en'): CodeBlockLabels {
  if (locale.toLowerCase().startsWith('zh')) {
    return {
      ...TOOLTIP_EN,
      code: '代码',
      collapse: '收起代码',
      collapseAria: '收起代码块',
      copy: '复制',
      copied: '已复制',
      copiedAria: '代码已复制',
      copyAria: '复制代码',
      copyFailed: '复制失败',
      copyFailedAria: '代码复制失败',
      expand: '展开代码',
      expandAria: '展开代码块',
      expandLines: count => `展开全部 ${count} 行`,
      lineCount: count => `${count} 行`,
      wrap: '换行',
      unwrap: '不换行',
      wrapAria: '切换自动换行',
    };
  }

  return {
    ...TOOLTIP_EN,
    code: 'Code',
    collapse: 'Collapse code',
    collapseAria: 'Collapse code block',
    copy: 'Copy',
    copied: 'Copied',
    copiedAria: 'Code copied',
    copyAria: 'Copy code',
    copyFailed: 'Failed',
    copyFailedAria: 'Copy failed',
    expand: 'Expand code',
    expandAria: 'Expand code block',
    expandLines: count => `Expand all ${count} lines`,
    lineCount: count => (count === 1 ? '1 line' : `${count} lines`),
    wrap: 'Wrap',
    unwrap: 'No wrap',
    wrapAria: 'Toggle word wrap',
  };
}
