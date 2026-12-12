import { useEffect, useMemo, useState } from 'react';
import type { AppSettings } from '../../../../../types';
import { sanitizeSvgPreview } from '../../../../../shared/utils';

interface ArtifactPreviewProps {
  /** URL or data URL of the artifact to preview */
  src: string;
  /** MIME type hint (image/png, image/jpeg, image/gif, image/svg+xml, text/html) */
  mimeType?: string;
  /** Display title */
  title?: string;
  language: AppSettings['language'];
}

const COPY = {
  zh: {
    openInBrowser: '在浏览器中打开',
    download: '下载',
    zoomIn: '放大',
    zoomOut: '缩小',
    fitToWidth: '适应宽度',
    openFull: '打开完整预览',
  },
  en: {
    openInBrowser: 'Open in browser',
    download: 'Download',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    fitToWidth: 'Fit to width',
    openFull: 'Open full preview',
  },
} as const;

const ZOOM_STEPS = [50, 75, 100, 125, 150, 200];

function decodeDataUrlSvg(src: string): string | null {
  const match = /^data:image\/svg\+xml(?:;charset=[^;,]+)?;base64,(.*)$/is.exec(src);
  if (match) {
    try {
      return decodeURIComponent(escape(atob(match[1]!)));
    } catch {
      return null;
    }
  }
  const utf8Match = /^data:image\/svg\+xml(?:;charset=[^;,]+)?,(.*)$/is.exec(src);
  if (!utf8Match) return null;
  try {
    return decodeURIComponent(utf8Match[1]!);
  } catch {
    return null;
  }
}

export function ArtifactPreview({ src, mimeType, title, language }: ArtifactPreviewProps) {
  const t = COPY[language as 'zh' | 'en'];
  const [zoom, setZoom] = useState(100);
  const [fitToWidth, setFitToWidth] = useState(true);
  const isImage = mimeType?.startsWith('image/') || /\.(png|jpe?g|gif|svg|webp)(\?|$)/i.test(src);
  const isHtml = mimeType === 'text/html' || /\.html?(\?|$)/i.test(src);
  const isSvg = mimeType === 'image/svg+xml' || /\.svg(\?|$)/i.test(src);

  // SVG from an inline data URL is sanitized with DOMPurify's svg profile
  // before rendering (the same profile as FilePreview). Remote/file URLs
  // keep the <img> path, where the browser never executes embedded scripts.
  const sanitizedSvgSrc = useMemo(() => {
    if (!isSvg || !src.startsWith('data:image/svg+xml')) return null;
    const raw = decodeDataUrlSvg(src);
    if (raw == null) return null;
    const clean = sanitizeSvgPreview(raw);
    if (clean == null) return null;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`;
  }, [isSvg, src]);
  const [svgCleanFailed, setSvgCleanFailed] = useState(false);
  useEffect(() => {
    setSvgCleanFailed(isSvg && src.startsWith('data:image/svg+xml') && sanitizedSvgSrc == null);
  }, [isSvg, sanitizedSvgSrc, src]);
  const renderSrc = sanitizedSvgSrc ?? src;

  const handleDownload = () => {
    const a = document.createElement('a');
    a.href = src;
    a.download = title ?? 'artifact';
    a.click();
  };

  const handleZoomIn = () => {
    const currentIdx = ZOOM_STEPS.findIndex((z) => z >= zoom);
    const nextIdx = Math.min(ZOOM_STEPS.length - 1, currentIdx + 1);
    setZoom(ZOOM_STEPS[nextIdx]);
    setFitToWidth(false);
  };

  const handleZoomOut = () => {
    const currentIdx = ZOOM_STEPS.findIndex((z) => z >= zoom);
    const prevIdx = Math.max(0, currentIdx - 1);
    setZoom(ZOOM_STEPS[prevIdx]);
    setFitToWidth(false);
  };

  return (
    <div className="group relative overflow-hidden rounded-lg border border-border-subtle bg-panel">
      {/* Toolbar */}
      <div className="flex items-center justify-between border-b border-border-subtle bg-control px-2 py-1">
        <span className="truncate text-[11px] text-text-500">
          {title ?? (isImage ? 'Image' : isHtml ? 'HTML' : 'Artifact')}
        </span>
        <div className="flex items-center gap-0.5">
          {isImage && (
            <>
              <button
                type="button"
                onClick={() => setFitToWidth((v) => !v)}
                className={`rounded px-1.5 py-0.5 text-[10px] transition-colors ${
                  fitToWidth
                    ? 'bg-panel-elevated text-accent shadow-control'
                    : 'text-text-500 hover:text-text-300'
                }`}
                title={t.fitToWidth}
              >
                {t.fitToWidth}
              </button>
              <button
                type="button"
                onClick={handleZoomOut}
                className="rounded p-0.5 text-text-500 hover:text-text-300"
                title={t.zoomOut}
                disabled={zoom <= ZOOM_STEPS[0]}
              >
                −
              </button>
              <span className="text-[10px] tabular-nums text-text-500">{zoom}%</span>
              <button
                type="button"
                onClick={handleZoomIn}
                className="rounded p-0.5 text-text-500 hover:text-text-300"
                title={t.zoomIn}
                disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
              >
                +
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleDownload}
            className="rounded px-1.5 py-0.5 text-[10px] text-text-500 hover:text-text-300"
            title={t.download}
          >
            ↓
          </button>
          <button
            type="button"
            onClick={() => window.open(src, '_blank')}
            className="rounded px-1.5 py-0.5 text-[10px] text-text-500 hover:text-text-300"
            title={t.openInBrowser}
          >
            ↗
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex max-h-[360px] items-center justify-center overflow-auto bg-panel p-1">
        {isSvg && svgCleanFailed ? (
          <p className="px-4 py-8 text-center text-xs text-danger">
            {language === 'zh'
              ? 'SVG 清洗失败，已阻止渲染。'
              : 'SVG sanitization failed; preview blocked.'}
          </p>
        ) : isHtml ? (
          <iframe
            src={src}
            className="h-[320px] w-full rounded border border-border-subtle"
            sandbox="allow-scripts"
            title={title ?? 'HTML preview'}
          />
        ) : (
          <img
            src={renderSrc}
            alt={title ?? 'Preview'}
            className="rounded object-contain transition-all duration-150"
            style={
              fitToWidth
                ? { maxWidth: '100%', height: 'auto' }
                : { width: `${zoom}%`, height: 'auto' }
            }
          />
        )}
      </div>
    </div>
  );
}
