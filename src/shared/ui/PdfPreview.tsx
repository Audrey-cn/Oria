import { lazy, Suspense } from 'react';

export interface PdfPreviewProps {
  /** Read only through the session-scoped, size-limited binary bridge. */
  path: string;
  sessionId?: string;
  language: 'zh' | 'en';
}

const PdfDocumentPreview = lazy(() =>
  import('./PdfDocumentPreview').then((module) => ({ default: module.PdfDocumentPreview }))
);

/** A light public boundary shared by every PDF entry point. */
export function PdfPreview(props: PdfPreviewProps) {
  return (
    <Suspense
      fallback={
        <div role="status" className="p-3 text-center text-xs text-text-500">
          {props.language === 'zh' ? '正在加载 PDF…' : 'Loading PDF…'}
        </div>
      }
    >
      <PdfDocumentPreview {...props} />
    </Suspense>
  );
}
