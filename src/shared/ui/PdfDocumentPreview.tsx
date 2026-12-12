import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import type {
  PDFDocumentProxy,
  PDFDocumentLoadingTask,
  PDFPageProxy,
  RenderTask,
} from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { isTransientBridgeFailure, readBridgeStatus } from '../lib/bridgeRead';
import { pdfResources } from '../lib/pdfResources';
import type { PdfPreviewProps } from './PdfPreview';

/** Shared paginated PDF viewer for Quick Look and the file panel. */
export function PdfDocumentPreview({ path, sessionId, language }: PdfPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sourceKey = JSON.stringify([path, sessionId]);
  const [document, setDocument] = useState<{ key: string; pdf: PDFDocumentProxy } | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pixelRatio, setPixelRatio] = useState(() => window.devicePixelRatio || 1);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const pdf = document?.key === sourceKey ? document.pdf : null;
  const zh = language === 'zh';

  useEffect(() => {
    const updatePixelRatio = () => setPixelRatio(window.devicePixelRatio || 1);
    window.addEventListener('resize', updatePixelRatio);
    return () => window.removeEventListener('resize', updatePixelRatio);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    let loadingTask: PDFDocumentLoadingTask | undefined;
    setDocument(null);
    setPageNumber(1);
    setZoom(1);
    setLoading(true);
    setError(null);

    void (async () => {
      let explanation = zh ? '文件暂时无法读取，请重新打开。' : 'Reopen the file to try again.';
      try {
        const readFileDataUrl = window.electronAPI?.filesystem?.readFileDataUrl;
        if (!readFileDataUrl) {
          setError(explanation);
          setLoading(false);
          return;
        }
        const read = () =>
          readBridgeStatus(() => readFileDataUrl(path, sessionId), 10000, controller.signal);
        const result = await read().catch((cause) => {
          if (cancelled || !isTransientBridgeFailure(cause)) throw cause;
          return read();
        });
        if (cancelled) return;
        if (!result?.ok || !result.dataUrl) {
          setError(zh ? 'PDF 读取被拒绝或超出大小限制。' : 'PDF read refused or oversize.');
          setLoading(false);
          return;
        }
        explanation = zh
          ? '请检查文件是否完整或需要密码。'
          : 'Check whether the file is complete or password protected.';
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
        // Decode locally: the renderer CSP does not permit fetching data: URLs.
        const comma = result.dataUrl.indexOf(',');
        const payload = comma >= 0 ? result.dataUrl.slice(comma + 1) : result.dataUrl;
        const binary = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
        loadingTask = pdfjs.getDocument({
          data: binary,
          ...pdfResources(),
        });
        const nextPdf = await loadingTask.promise;
        if (cancelled) return;
        if (nextPdf.numPages < 1) {
          setError(zh ? 'PDF 中没有页面。' : 'PDF has no pages.');
          setLoading(false);
          return;
        }
        setDocument({ key: sourceKey, pdf: nextPdf });
      } catch {
        if (cancelled) return;
        setError(explanation);
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      // This also destroys the loaded document, transport, and worker.
      void loadingTask?.destroy().catch(() => undefined);
    };
  }, [path, sessionId, sourceKey, zh]);

  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    let renderTask: RenderTask | undefined;
    let page: PDFPageProxy | undefined;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) throw new Error(zh ? '无法创建 PDF 画布。' : 'PDF canvas unavailable.');
        const viewport = page.getViewport({ scale: zoom });
        const dpr = Math.max(1, pixelRatio);
        canvas.width = Math.ceil(viewport.width * dpr);
        canvas.height = Math.ceil(viewport.height * dpr);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        renderTask = page.render({
          canvas,
          viewport,
          transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
        });
        await renderTask.promise;
        if (!cancelled) setLoading(false);
      } catch {
        if (cancelled) return;
        setError(
          zh
            ? '本页暂时无法显示，请重新打开文件。'
            : 'Could not display this page. Reopen the file to try again.'
        );
        setLoading(false);
      } finally {
        page?.cleanup();
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdf, pageNumber, zoom, pixelRatio, zh]);

  const buttonClass =
    'flex h-7 min-w-7 items-center justify-center rounded px-1.5 hover:bg-control-hover disabled:opacity-40';
  return (
    <div
      data-pdf-preview
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      aria-busy={loading}
    >
      <div
        role="toolbar"
        aria-label={zh ? 'PDF 工具' : 'PDF controls'}
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-3 py-1 text-[11px] text-text-500"
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label={zh ? '上一页' : 'Previous page'}
            disabled={!pdf || pageNumber <= 1}
            className={buttonClass}
            onClick={() => setPageNumber((page) => Math.max(1, page - 1))}
          >
            <ChevronLeft size={14} />
          </button>
          <span aria-live="polite">
            {pdf
              ? zh
                ? `第 ${pageNumber} / ${pdf.numPages} 页`
                : `Page ${pageNumber} / ${pdf.numPages}`
              : '—'}
          </span>
          <button
            type="button"
            aria-label={zh ? '下一页' : 'Next page'}
            disabled={!pdf || pageNumber >= pdf.numPages}
            className={buttonClass}
            onClick={() => setPageNumber((page) => Math.min(pdf?.numPages ?? 1, page + 1))}
          >
            <ChevronRight size={14} />
          </button>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label={zh ? '缩小' : 'Zoom out'}
            disabled={!pdf || zoom <= 0.25}
            className={buttonClass}
            onClick={() => setZoom((value) => Math.max(0.25, value - 0.25))}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            aria-label={zh ? '实际大小 (100%)' : 'Actual size (100%)'}
            disabled={!pdf}
            className={buttonClass}
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label={zh ? '放大' : 'Zoom in'}
            disabled={!pdf || zoom >= 4}
            className={buttonClass}
            onClick={() => setZoom((value) => Math.min(4, value + 0.25))}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-[hsl(var(--z6)/0.03)] p-3">
        {loading && !error ? (
          <div role="status" className="text-center text-xs text-text-500">
            {zh ? '正在加载 PDF…' : 'Loading PDF…'}
          </div>
        ) : null}
        {error ? (
          <div role="alert" className="px-3 text-center text-xs text-danger">
            {zh ? 'PDF 预览失败：' : 'PDF preview failed: '}
            {error}
          </div>
        ) : null}
        <canvas
          key={`${sourceKey}:${pageNumber}:${zoom}:${pixelRatio}`}
          ref={canvasRef}
          data-pdf-preview-canvas
          className={loading || error ? 'hidden' : 'mx-auto block max-w-none shadow-sm'}
        />
      </div>
    </div>
  );
}
