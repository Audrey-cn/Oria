import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { AppSettings } from '../../../../../types';
import { composeHtmlPreviewDocument } from '../../../../../shared/utils';
import {
  useArtifactRecord,
  useArtifactRegistry,
  useArtifactVersionIndex,
} from '../../../../../stores/useArtifactRegistry';
import { ArtifactPreview } from './ArtifactPreview';

interface ArtifactVersionPreviewProps {
  artifactId: string;
  language: AppSettings['language'];
}

const COPY = {
  zh: {
    olderVersion: '更早版本',
    newerVersion: '更新版本',
    latest: '最新',
    missing: '此产物已不存在。',
    versionOf: (current: number, total: number) => `第 ${current} / ${total} 版`,
  },
  en: {
    olderVersion: 'Older version',
    newerVersion: 'Newer version',
    latest: 'Latest',
    missing: 'This artifact no longer exists.',
    versionOf: (current: number, total: number) => `v${current} of ${total}`,
  },
} as const;

export function ArtifactVersionPreview({ artifactId, language }: ArtifactVersionPreviewProps) {
  const t = COPY[language === 'zh' ? 'zh' : 'en'];
  const record = useArtifactRecord(artifactId);
  const versionCount = record?.versions.length ?? 0;
  const versionIndex = useArtifactVersionIndex(artifactId, versionCount);
  const selectVersion = useArtifactRegistry((state) => state.selectVersion);
  const version = record?.versions[versionIndex];

  if (!record || !version) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center px-6 text-center text-xs text-text-500">
        {t.missing}
      </div>
    );
  }

  const contentSrc =
    record.kind === 'html'
      ? `data:text/html;charset=utf-8,${encodeURIComponent(
          composeHtmlPreviewDocument(version.content)
        )}`
      : record.kind === 'svg'
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(version.content)}`
        : '';

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden" data-artifact-version-preview>
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
        <span className="min-w-0 truncate text-xs font-medium text-text-100">{record.title}</span>
        <div className="flex shrink-0 items-center gap-1 text-xs text-text-500">
          {versionCount > 1 && (
            <>
              <button
                type="button"
                aria-label={t.olderVersion}
                title={t.olderVersion}
                disabled={versionIndex === 0}
                onClick={() => selectVersion(artifactId, versionIndex - 1)}
                className="rounded p-1 text-text-500 transition hover:bg-control hover:text-text-300 disabled:cursor-default disabled:opacity-40"
              >
                <ChevronLeft size={13} />
              </button>
              <span className="tabular-nums">{t.versionOf(versionIndex + 1, versionCount)}</span>
              <button
                type="button"
                aria-label={t.newerVersion}
                title={t.newerVersion}
                disabled={versionIndex === versionCount - 1}
                onClick={() => selectVersion(artifactId, versionIndex + 1)}
                className="rounded p-1 text-text-500 transition hover:bg-control hover:text-text-300 disabled:cursor-default disabled:opacity-40"
              >
                <ChevronRight size={13} />
              </button>
              {versionIndex < versionCount - 1 && (
                <button
                  type="button"
                  onClick={() => selectVersion(artifactId, versionCount - 1)}
                  className="rounded px-1.5 py-0.5 text-[11px] text-text-500 underline decoration-dotted underline-offset-2 transition hover:text-text-300"
                >
                  {t.latest}
                </button>
              )}
            </>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {record.kind === 'code' ? (
          <pre className="whitespace-pre rounded-lg border border-border-subtle bg-[hsl(var(--code-bg))] p-3 font-mono text-xs leading-5 text-text-200">
            {version.content}
          </pre>
        ) : (
          <ArtifactPreview
            src={contentSrc}
            mimeType={record.kind === 'html' ? 'text/html' : 'image/svg+xml'}
            title={record.title}
            language={language}
          />
        )}
      </div>
    </div>
  );
}
