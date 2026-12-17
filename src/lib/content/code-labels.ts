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
  expand: string;
  expandAria: string;
};

export function getCodeBlockLabels(locale = 'en'): CodeBlockLabels {
  if (locale.toLowerCase().startsWith('zh')) {
    return {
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
    };
  }

  return {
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
  };
}
