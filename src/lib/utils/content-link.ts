export type ContentLinkVariant = 'inline' | 'reference' | 'attachment' | 'url';
export type ContentLinkVariantInput = ContentLinkVariant | 'file';

export type ResolveContentLinkMetaInput = {
  href: string;
  variant?: ContentLinkVariantInput;
  /** 仅当链接内容为纯文本（或省略 children）时传入，用于判定原始裸 URL 与重复扩展名。 */
  labelText?: string;
  /** 是否传入了非空自定义子节点（如 JSX 或富文本）。 */
  hasChildren?: boolean;
  /** 显式覆盖 reference 变体右侧来源域名；传 null 隐藏，undefined 则自动提取。 */
  source?: string | null;
  /** 显式覆盖 attachment 变体文件类型提示；传 null 隐藏，undefined 则自动推断。 */
  fileType?: string | null;
};

export type ResolvedContentLinkMeta = {
  variant: ContentLinkVariant;
  isRawReference: boolean;
  source: string | null;
  fileType: string | undefined;
  classNames: string[];
};

/** 将旧的 file 变体平滑映射至 attachment，保持调用方兼容。 */
export function resolveContentLinkVariant(variant?: ContentLinkVariantInput): ContentLinkVariant {
  if (!variant || variant === 'inline') return 'inline';
  if (variant === 'file') return 'attachment';
  return variant;
}

export function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

export function isPdfHref(href: string): boolean {
  const clean = href.split(/[?#]/, 1)[0] ?? '';
  return /\.pdf$/i.test(clean);
}

/** 从附件链接路径提取简洁的文件类型提示（仅对文档类附件返回大写后缀）。 */
export function extractAttachmentType(href: string): string | null {
  if (isPdfHref(href)) return 'PDF';
  return null;
}

/** 判断附件显示文案是否已自带同类扩展名，避免出现 "Colab.pdf PDF" 的重复标注。 */
export function labelIncludesFileType(label: string, fileType: string): boolean {
  const trimmed = label.trim().toLowerCase();
  const ext = fileType.trim().toLowerCase();
  return Boolean(ext) && (trimmed.endsWith('.' + ext) || trimmed.endsWith(' ' + ext));
}

export function normalizeUrlForCompare(value: string): string {
  try {
    const parsed = new URL(value);
    return parsed.href.replace(/\/$/, '');
  } catch {
    return value.trim().replace(/\/$/, '');
  }
}

/** 判断链接文本是否为对应目标地址的原始裸 URL。 */
export function isBareUrlLabel(label: string, href: string): boolean {
  const trimmed = label.trim();
  return /^https?:\/\/\S+$/i.test(trimmed)
    && normalizeUrlForCompare(trimmed) === normalizeUrlForCompare(href);
}

/**
 * 从 http(s) 目标地址提取用于参考文献右侧展示的简洁来源域名：
 * 仅去掉最前方的 www.，保留有辨识意义的子域名（如 en.wikipedia.org、cs231n.github.io、zh.d2l.ai）。
 */
export function extractLinkHost(href: string): string | null {
  if (!isExternalHref(href)) return null;
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    return host || null;
  } catch {
    return null;
  }
}

const LEADING_SECTION_NUMBER =
  /^\s*(?:(?:\[\d+\]|[（(][一二三四五六七八九十百千\d]+[）)]|[一二三四五六七八九十百千]+[、.\-:：]+|[IVXLCDM]+[、.\-:：)）]+|\d+(?:[.\-]\d+)*(?:\s*[、.\-:：)）]\s*|\s+))\s*)/;

const HEADING_CONJUNCTION = /(?:\s*(?:&|\/|\+|、|｜|\||和|与|及)\s*|\s+and\s+)/i;

/**
 * 严格识别文章末尾参考资料章节标题：
 * - 匹配：Reference / References / 4. Reference / 三、Conclusion & Reference / 参考文献 / 参考资料 / 总结与参考文献；
 * - 排除：API Reference / CLI Reference / Configuration Reference / Reference Architecture 等非书目标题。
 */
export function isReferenceHeadingText(text: string): boolean {
  const stripped = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(LEADING_SECTION_NUMBER, '')
    .trim();
  if (!stripped) return false;
  const segments = stripped.split(HEADING_CONJUNCTION).map(part => part.trim()).filter(Boolean);
  const tail = segments.at(-1) ?? stripped;
  return /^(?:references?|参考(?:文献|资料))$/i.test(tail);
}

/** 统一生成 React 组件与静态 Markdown 共享的链接类名集合。 */
export function contentLinkClassNames(
  variant: ContentLinkVariant,
  options?: { raw?: boolean },
): string[] {
  const classes = ['content-link', `content-link--${variant}`];
  if (variant === 'reference' && options?.raw) {
    classes.push('content-link--raw');
  }
  return classes;
}

/**
 * 统一解析链接变体、来源域名、附件类型与共享类名，
 * 作为 React ContentLink 与静态 Markdown 编译器的唯一判定来源。
 */
export function resolveContentLinkMeta({
  href,
  variant,
  labelText,
  hasChildren = true,
  source,
  fileType,
}: ResolveContentLinkMetaInput): ResolvedContentLinkMeta {
  const resolvedVariant = resolveContentLinkVariant(variant);
  const isRawReference = resolvedVariant === 'reference' && (
    !hasChildren || (labelText !== undefined && isBareUrlLabel(labelText, href))
  );
  const resolvedSource = resolvedVariant === 'reference' && !isRawReference
    ? (source === undefined ? extractLinkHost(href) : source)
    : null;
  const inferredFileType = resolvedVariant === 'attachment'
    ? (fileType === undefined ? extractAttachmentType(href) : fileType)
    : null;
  const resolvedFileType = inferredFileType
    && !(labelText !== undefined && labelIncludesFileType(labelText, inferredFileType))
    ? inferredFileType
    : undefined;

  return {
    variant: resolvedVariant,
    isRawReference,
    source: resolvedSource,
    fileType: resolvedFileType,
    classNames: contentLinkClassNames(resolvedVariant, { raw: isRawReference }),
  };
}

function isLocalOrPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost'
    || lower === '127.0.0.1'
    || lower === '::1'
    || lower === '[::1]'
    || lower.endsWith('.local')
    || lower.endsWith('.localhost');
}

/**
 * 从公开 http(s) 链接中安全提取去重的站内检索补充词（公开来源域名与学术/公开目录标识符）：
 * - 严格忽略凭据（user:pass@）、查询参数（?token=...）与片段（#...），绝不写入签名地址或敏感参数；
 * - 仅保留标准来源域名与安全编号，不重复拼接拆散后的子词，确保 Pagefind 检索摘要干净可读；
 * - 不修改文章正文、目录或阅读时长，仅作为 Pagefind 独立检索补充字段使用。
 */
export function extractPublicLinkSearchTerms(
  hrefs: Iterable<string>,
  excludeOrigins?: ReadonlySet<string>,
): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    terms.push(value);
  };

  for (const href of hrefs) {
    if (!isExternalHref(href)) continue;
    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    if (parsed.username || parsed.password) continue;
    if (isLocalOrPrivateHost(parsed.hostname)) continue;
    if (excludeOrigins?.has(parsed.origin)) continue;

    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host) continue;
    add(host);

    const pathname = parsed.pathname;
    // arXiv 新版编号（如 1706.03762、1906.06821v2）
    const arxivModern = /(?:^|\/)(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?(?:\/|$)/i.exec(pathname);
    if (arxivModern?.[1]) add(arxivModern[1]);

    // arXiv 旧版编号（如 cs/0102034）
    if (host === 'arxiv.org') {
      const arxivLegacy = /^\/(?:abs|pdf|html)\/([a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:\.pdf)?$/i.exec(pathname);
      if (arxivLegacy?.[1]) add(arxivLegacy[1]);
    }

    // 公开 DOI 标识符（仅限路径部分）
    const doi = /(?:^|\/)(10\.\d{4,9}\/[A-Za-z0-9._;()-]+)(?:\/|$)/.exec(pathname);
    if (doi?.[1]) add(doi[1]);

    // 公开文章/书目短数字 ID（排除超长随机串或签名令牌）
    const numericCatalogId = /(?:^|\/)(?:p|subject|article|papers?)\/(\d{5,10})(?:\/|$)/i.exec(pathname);
    if (numericCatalogId?.[1]) add(numericCatalogId[1]);
  }

  return terms;
}
