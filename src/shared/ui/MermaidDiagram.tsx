import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Copy, Minus, Plus } from 'lucide-react';
import type mermaid from 'mermaid';
import { useTheme } from '../hooks/useTheme';

let mermaidInitialized = false;
let currentTheme: 'default' | 'dark' = 'default';
let renderQueue: Promise<unknown> = Promise.resolve();
type MermaidApi = typeof mermaid;

const MAX_SVG_CACHE_ENTRIES = 64;
const mermaidSvgCache = new Map<string, string>();

function readCachedSvg(key: string): string | null {
  const hit = mermaidSvgCache.get(key);
  if (hit === undefined) return null;
  mermaidSvgCache.delete(key);
  mermaidSvgCache.set(key, hit);
  return hit;
}

function writeCachedSvg(key: string, svg: string): void {
  if (mermaidSvgCache.has(key)) mermaidSvgCache.delete(key);
  mermaidSvgCache.set(key, svg);
  if (mermaidSvgCache.size > MAX_SVG_CACHE_ENTRIES) {
    const oldest = mermaidSvgCache.keys().next().value;
    if (oldest !== undefined) mermaidSvgCache.delete(oldest);
  }
}

function ensureMermaidInit(mermaidApi: MermaidApi, isDark: boolean) {
  const theme = isDark ? 'dark' : 'default';
  if (mermaidInitialized && currentTheme === theme) return;
  // Keep the legacy renderer hint alongside the v12 layout setting.
  const flowchart = {
    defaultRenderer: 'dagre-wrapper',
    htmlLabels: false,
    padding: 18,
    wrappingWidth: 280,
  };
  mermaidApi.initialize({
    startOnLoad: false,
    theme,
    securityLevel: 'strict',
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif',
    suppressErrorRendering: true,
    layout: 'dagre',
    // Mermaid 12 gives the top-level setting precedence over the flowchart setting.
    htmlLabels: false,
    flowchart,
    themeVariables: { fontSize: '14px' },
  });
  mermaidInitialized = true;
  currentTheme = theme;
}

interface MermaidDiagramProps {
  chart: string;
  language?: 'zh' | 'en';
}

function diagramLanguage(): 'zh' | 'en' {
  return typeof document !== 'undefined' && /^zh(?:-|$)/i.test(document.documentElement.lang)
    ? 'zh'
    : 'en';
}

export function MermaidDiagram({ chart, language = diagramLanguage() }: MermaidDiagramProps) {
  const diagramRef = useRef<HTMLDivElement>(null);
  const { resolved } = useTheme();
  const isDark = resolved === 'dark';
  const cacheKey = `v3:${isDark ? 'dark' : 'light'}\u0000${chart}`;
  const [svg, setSvg] = useState<string | null>(() => readCachedSvg(cacheKey));
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'diagram' | 'source'>('diagram');
  const [zoom, setZoom] = useState(1);
  const [copyStatus, setCopyStatus] = useState('');

  useLayoutEffect(() => {
    const diagram = diagramRef.current?.querySelector('svg');
    if (!diagram) return;
    // Mermaid sets max-width inline. Explicit sizing must replace that cap,
    // otherwise enlarging the wrapper never enlarges the actual diagram.
    diagram.style.maxWidth = 'none';
    diagram.style.width = '100%';
    diagram.style.height = 'auto';
  }, [error, mode, svg]);

  useEffect(() => {
    const theme = isDark ? 'dark' : 'default';
    const cached = readCachedSvg(cacheKey);
    if (cached && mermaidInitialized && currentTheme === theme) {
      setSvg(cached);
      setError(null);
      return;
    }
    let cancelled = false;
    const id = `mermaid-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setError(null);
    setCopyStatus('');
    // Keep any previously rendered SVG on screen while rendering the updated
    // chart to prevent violent skeleton height jumps during streaming.
    const render = renderQueue.then(async () => {
      if (cancelled) return;
      const { default: mermaidApi } = await import('mermaid');
      if (cancelled) return;
      ensureMermaidInit(mermaidApi, isDark);
      return mermaidApi.render(id, chart.replace(/^(\s*)flowchart-elk(?=\s|$)/, '$1flowchart'));
    });
    renderQueue = render.catch(() => undefined);
    void render
      .then((result) => {
        if (!cancelled && result) {
          writeCachedSvg(cacheKey, result.svg);
          setSvg(result.svg);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Mermaid render failed');
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, chart, isDark]);

  const zh = language === 'zh';
  const showDiagram = mode === 'diagram' && !error;
  const buttonClass =
    'inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-text-400 hover:bg-control-hover hover:text-text-100 disabled:opacity-40';
  const diagramLabel = zh ? '图表' : 'Diagram';
  const sourceLabel = zh ? '源码' : 'Source';

  return (
    <div className="group/mermaid my-3 overflow-hidden rounded-xl border border-border-subtle bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-text-400">{zh ? '流程图' : 'Mermaid'}</span>
          <div
            role="group"
            aria-label={zh ? '预览模式' : 'Preview mode'}
            className="flex items-center gap-0.5 rounded-md bg-control p-0.5"
          >
            {(['diagram', 'source'] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                className={`rounded px-2 py-1 text-xs ${mode === value ? 'bg-panel text-text-100' : 'text-text-400 hover:text-text-100'}`}
                onClick={() => setMode(value)}
              >
                {value === 'diagram' ? diagramLabel : sourceLabel}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {showDiagram && svg && (
            <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/mermaid:opacity-100 focus-within:opacity-100">
              <button
                type="button"
                aria-label="Zoom out"
                title={zh ? '缩小' : 'Zoom out'}
                className={buttonClass}
                disabled={zoom <= 0.5}
                onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}
              >
                <Minus size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Reset zoom"
                title={zh ? '重置缩放' : 'Reset zoom'}
                className={`${buttonClass} tabular-nums`}
                onClick={() => setZoom(1)}
              >
                {zoom * 100}%
              </button>
              <button
                type="button"
                aria-label="Zoom in"
                title={zh ? '放大' : 'Zoom in'}
                className={buttonClass}
                disabled={zoom >= 3}
                onClick={() => setZoom((value) => Math.min(3, value + 0.25))}
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            </div>
          )}
          <button
            type="button"
            aria-label="Copy source"
            title={zh ? '复制源码' : 'Copy source'}
            className={buttonClass}
            onClick={() => {
              void Promise.resolve()
                .then(() => navigator.clipboard.writeText(chart))
                .then(() => setCopyStatus(zh ? '已复制源码' : 'Source copied'))
                .catch(() => {
                  setMode('source');
                  setCopyStatus(
                    zh ? '复制失败，请选择下方源码。' : 'Copy unavailable. Select the source below.'
                  );
                });
            }}
          >
            <Copy size={13} aria-hidden="true" />
            {zh ? '复制' : 'Copy'}
          </button>
        </div>
      </div>
      {copyStatus && (
        <div role="status" className="px-4 pt-2 text-xs text-text-400">
          {copyStatus}
        </div>
      )}
      {!showDiagram ? (
        <div className="p-4">
          {mode === 'diagram' && error && (
            <p role="status" className="mb-2 text-xs text-text-400">
              {zh
                ? '无法渲染此图表，已显示源码。'
                : 'This diagram could not be rendered. Its source is shown below.'}
            </p>
          )}
          <pre
            data-mermaid-source
            className="overflow-x-auto whitespace-pre font-mono text-[13px] leading-6 text-text-200"
          >
            <code>{chart}</code>
          </pre>
          {mode === 'diagram' && error && (
            <details className="mt-2 text-xs text-text-400">
              <summary>{zh ? '详情' : 'Details'}</summary>
              {error}
            </details>
          )}
        </div>
      ) : svg ? (
        <div data-mermaid-viewport data-zoom={zoom} className="overflow-auto p-5">
          <div
            ref={diagramRef}
            className="mx-auto text-[14px] [&>svg]:h-auto [&>svg]:w-full [&>svg]:max-w-none"
            style={{ width: `${zoom * 100}%` }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      ) : (
        <div
          role="status"
          aria-label={zh ? '正在渲染图表' : 'Rendering diagram'}
          className="flex h-24 items-center justify-center"
        >
          <div className="h-4 w-24 animate-pulse rounded bg-control" />
        </div>
      )}
    </div>
  );
}
