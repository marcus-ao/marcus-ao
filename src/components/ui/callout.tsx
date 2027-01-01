import type { ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils/cn';

const calloutVariants = cva('callout', {
  variants: {
    variant: {
      note: 'callout-note',
      info: 'callout-info',
      todo: 'callout-todo',
      warning: 'callout-warning',
      caution: 'callout-caution',
      attention: 'callout-attention',
      question: 'callout-question',
      help: 'callout-help',
      faq: 'callout-faq',
      tip: 'callout-tip',
      success: 'callout-success',
      check: 'callout-check',
      done: 'callout-done',
      important: 'callout-important',
      danger: 'callout-danger',
      error: 'callout-error',
      fail: 'callout-fail',
      failure: 'callout-failure',
      missing: 'callout-missing',
      bug: 'callout-bug',
      example: 'callout-example',
      quote: 'callout-quote',
      cite: 'callout-cite',
    },
  },
  defaultVariants: {
    variant: 'note',
  },
});

export type CalloutVariant = NonNullable<VariantProps<typeof calloutVariants>['variant']>;

export type CalloutProps = {
  variant?: CalloutVariant;
  title?: ReactNode;
  /** 默认与 Markdown 编译行为一致：无标题的 note 不强制展示类型名，其余变体或折叠形态自动展示。 */
  showTypeLabel?: boolean;
  /** 标记为开篇导语形态（稍增舒展留白，不附加标题图标）。 */
  lead?: boolean;
  /** 使用原生 <details>/<summary> 提供无脚本折叠能力。 */
  collapsible?: boolean;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
};

function formatVariantLabel(variant: CalloutVariant) {
  return variant.replaceAll('-', ' ').replace(/\b\w/g, char => char.toUpperCase());
}

/**
 * 全站通用提示块组件：
 * 与 structure.ts 输出的静态 Markdown Callout 共享同一套 DOM 结构、语义变体与纯平极简细边框样式。
 */
export function Callout({
  variant = 'note',
  title,
  showTypeLabel,
  lead = false,
  collapsible = false,
  defaultOpen = false,
  className,
  children,
}: CalloutProps) {
  const shouldShowType = showTypeLabel ?? (variant !== 'note' || collapsible);
  const hasHeader = shouldShowType || Boolean(title);
  const classes = cn(calloutVariants({ variant }), className);
  const dataLead = lead && !hasHeader ? 'true' : undefined;

  const headerContent = hasHeader ? (
    <>
      {shouldShowType && (
        <span className="callout-type-name">{formatVariantLabel(variant)}</span>
      )}
      {title && <span className="callout-title-text">{title}</span>}
    </>
  ) : null;

  if (collapsible) {
    return (
      <details
        data-slot="callout"
        data-callout-variant={variant}
        open={defaultOpen || undefined}
        className={classes}
      >
        <summary className="callout-title">
          {headerContent ?? <span className="callout-type-name">{formatVariantLabel(variant)}</span>}
        </summary>
        <div className="callout-content">{children}</div>
      </details>
    );
  }

  return (
    <div
      data-slot="callout"
      data-callout-variant={variant}
      data-callout-lead={dataLead}
      className={classes}
    >
      {headerContent && <div className="callout-title">{headerContent}</div>}
      <div className="callout-content">{children}</div>
    </div>
  );
}

export { calloutVariants };
export default Callout;
