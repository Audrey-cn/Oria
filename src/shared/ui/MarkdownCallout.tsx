import type { ReactNode } from 'react';
import { AlertCircle, Info, Lightbulb, ShieldAlert, TriangleAlert } from 'lucide-react';

const callouts = {
  note: {
    zh: '说明',
    en: 'Note',
    Icon: Info,
    tone: '[--callout-accent:var(--oria-accent)]',
  },
  tip: {
    zh: '提示',
    en: 'Tip',
    Icon: Lightbulb,
    tone: '[--callout-accent:var(--oria-status-success)]',
  },
  important: {
    zh: '重点',
    en: 'Important',
    Icon: AlertCircle,
    tone: '[--callout-accent:var(--oria-accent-secondary)]',
  },
  warning: {
    zh: '注意',
    en: 'Warning',
    Icon: TriangleAlert,
    tone: '[--callout-accent:var(--oria-status-warning)]',
  },
  caution: {
    zh: '警告',
    en: 'Caution',
    Icon: ShieldAlert,
    tone: '[--callout-accent:var(--oria-status-danger)]',
  },
} as const;

export function MarkdownCallout({
  kind,
  language,
  children,
  quoteClassName,
  variant = 'document',
}: {
  kind: unknown;
  language: 'zh' | 'en';
  children: ReactNode;
  quoteClassName?: string;
  variant?: 'document' | 'inline' | 'chat';
}) {
  if (typeof kind !== 'string' || !Object.hasOwn(callouts, kind)) {
    return <blockquote className={quoteClassName}>{children}</blockquote>;
  }

  const { Icon, tone, [language]: label } = callouts[kind as keyof typeof callouts];
  const inline = variant === 'inline';
  return (
    <blockquote
      data-callout={kind}
      data-callout-variant={variant}
      className={`my-2 border-s-2 border-s-[color:var(--callout-accent)] py-1.5 ps-3 text-prose text-text-200 not-italic [&>*:last-child]:mb-0 ${tone} ${inline ? '[&>p:first-of-type]:inline' : ''}`}
    >
      <span
        data-callout-label
        className={`items-center gap-1.5 text-[12px] leading-4 font-medium uppercase text-[color:var(--callout-accent)] ${inline ? 'me-2 inline-flex align-baseline' : 'mb-1 flex w-fit'}`}
      >
        <Icon size={13} aria-hidden="true" />
        {label}
      </span>
      {children}
    </blockquote>
  );
}
