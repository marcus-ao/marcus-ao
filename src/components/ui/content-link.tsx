import type { AnchorHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils/cn';
import {
  isExternalHref,
  resolveContentLinkMeta,
  type ContentLinkVariant,
  type ContentLinkVariantInput,
} from '@/lib/utils/content-link';

export type { ContentLinkVariant, ContentLinkVariantInput };

export type ContentLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  href: string;
  /** 链接阅读场景变体；兼容旧值 file（自动映射至 attachment）。 */
  variant?: ContentLinkVariantInput;
  /** reference 变体右侧来源域名；未传时从 href 自动提取，传入 null 可显式隐藏。 */
  source?: string | null;
  /** attachment 变体文件类型提示；未传时从 href 自动推断，传入 null 可显式隐藏。 */
  fileType?: string | null;
  /** 显式标记外部链接；未传时按 http(s):// 自动推断并补齐安全隔离属性。 */
  external?: boolean;
  children?: ReactNode;
};

/**
 * 全站通用内容链接组件：
 * 与 structure.ts 输出的静态 Markdown 共用 resolveContentLinkMeta 唯一判定来源。
 */
export function ContentLink({
  href,
  variant = 'inline',
  source,
  fileType,
  external,
  className,
  children,
  target,
  rel,
  download,
  ...props
}: ContentLinkProps) {
  const isExternal = external ?? isExternalHref(href);
  const rawStringChildren = typeof children === 'string' ? children : undefined;
  const meta = resolveContentLinkMeta({
    href,
    variant,
    labelText: rawStringChildren,
    hasChildren: children !== undefined,
    source,
    fileType,
  });

  const classes = cn(...meta.classNames, className);
  const labelContent = children ?? href;
  const renderedContent = meta.variant === 'reference' ? (
    <>
      <span className="content-link-title">{labelContent}</span>
      {meta.source ? (
        <>
          {' '}
          <span className="content-link-source" data-link-chrome="true">
            {meta.source}
          </span>
        </>
      ) : null}
    </>
  ) : labelContent;

  const resolvedTarget = target ?? (isExternal ? '_blank' : undefined);
  const resolvedRel = resolvedTarget === '_blank'
    ? (rel ?? 'noopener noreferrer')
    : rel;

  const useNativeAnchor = isExternal
    || meta.variant === 'attachment'
    || download !== undefined
    || href.startsWith('mailto:')
    || href.startsWith('tel:')
    || href.startsWith('#');

  if (useNativeAnchor) {
    return (
      <a
        data-slot="content-link"
        data-link-variant={meta.variant}
        data-file-type={meta.fileType}
        href={href}
        target={resolvedTarget}
        rel={resolvedRel}
        download={download}
        className={classes}
        {...props}
      >
        {renderedContent}
      </a>
    );
  }

  return (
    <Link
      data-slot="content-link"
      data-link-variant={meta.variant}
      data-file-type={meta.fileType}
      href={href}
      prefetch={false}
      target={resolvedTarget}
      rel={resolvedRel}
      className={classes}
      {...props}
    >
      {renderedContent}
    </Link>
  );
}

export type ContentReferenceListProps = HTMLAttributes<HTMLUListElement> & {
  children: ReactNode;
};

/** 与静态 Markdown 参考文献列表同构的 React 容器。 */
export function ContentReferenceList({ className, children, ...props }: ContentReferenceListProps) {
  return (
    <ul data-slot="content-reference-list" className={cn('content-reference-list', className)} {...props}>
      {children}
    </ul>
  );
}

export type ContentReferenceItemProps = HTMLAttributes<HTMLLIElement> & {
  children: ReactNode;
};

export function ContentReferenceItem({ className, children, ...props }: ContentReferenceItemProps) {
  return (
    <li className={cn('content-reference-item', className)} {...props}>
      {children}
    </li>
  );
}

export type ContentReferenceGroupProps = HTMLAttributes<HTMLDivElement> & {
  label: string;
  children: ReactNode;
};

/** 与静态 Markdown 分组参考文献（如 [1]:）同构的 React 分组容器。 */
export function ContentReferenceGroup({ label, className, children, ...props }: ContentReferenceGroupProps) {
  return (
    <div data-slot="content-reference-group" className={cn('content-reference-group', className)} {...props}>
      <p className="content-reference-group-label">{label}</p>
      <ul data-slot="content-reference-list" className="content-reference-list">
        {children}
      </ul>
    </div>
  );
}

export default ContentLink;
