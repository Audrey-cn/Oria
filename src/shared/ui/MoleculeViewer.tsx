import { useEffect, useRef, useState, useCallback } from 'react';

declare global {
  interface Window {
    $3Dmol?: {
      createViewer: (
        element: HTMLElement,
        config?: Record<string, unknown>
      ) => {
        addModel: (
          data: string,
          format: string
        ) => { setStyle: (sel: Record<string, unknown>, style: Record<string, unknown>) => void };
        setStyle: (sel: Record<string, unknown>, style: Record<string, unknown>) => void;
        zoomTo: () => void;
        render: () => void;
        resize: () => void;
      };
    };
  }
}

type MolViewer = ReturnType<NonNullable<typeof window.$3Dmol>['createViewer']>;

interface MoleculeViewerProps {
  data: string;
  format: 'sdf' | 'mol' | 'pdb' | 'xyz' | 'cif';
  style?: 'stick' | 'sphere' | 'cartoon' | 'cross';
  backgroundColor?: string;
  width?: number;
  height?: number;
}

const CDN_URL = 'https://3Dmol.org/build/3Dmol-min.js';

let scriptLoadPromise: Promise<void> | null = null;

function load3Dmol(): Promise<void> {
  if (window.$3Dmol) return Promise.resolve();
  if (scriptLoadPromise) return scriptLoadPromise;

  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CDN_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load 3Dmol.js'));
    document.head.appendChild(script);
  });

  return scriptLoadPromise;
}

export function MoleculeViewer({
  data,
  format,
  style = 'stick',
  backgroundColor = '#1a1a2e',
  width,
  height,
}: MoleculeViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<MolViewer | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const initViewer = useCallback(() => {
    if (!containerRef.current || !window.$3Dmol) return;

    try {
      const viewer = window.$3Dmol.createViewer(containerRef.current, {
        backgroundColor,
        antialias: true,
      });

      if (!viewer) {
        setError('Failed to create 3Dmol viewer');
        setLoading(false);
        return;
      }

      viewerRef.current = viewer;

      const model = viewer.addModel(data, format);
      if (model) {
        model.setStyle({}, { [style]: {} });
      } else {
        viewer.setStyle({}, { [style]: {} });
      }

      viewer.zoomTo();
      viewer.render();
      setLoading(false);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid molecule data');
      setLoading(false);
    }
  }, [data, format, style, backgroundColor]);

  useEffect(() => {
    let cancelled = false;

    setLoading(true);
    setError(null);

    void load3Dmol()
      .then(() => {
        if (!cancelled) {
          initViewer();
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load 3Dmol.js');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      viewerRef.current = null;
    };
  }, [initViewer]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const observer = new ResizeObserver(() => {
      viewerRef.current?.resize();
      viewerRef.current?.render();
    });

    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  if (error) {
    return (
      <div className="my-3 rounded-lg border border-danger/25 bg-danger/5 px-4 py-3">
        <div className="mb-1 text-xs font-medium text-danger">Molecule Error</div>
        <pre className="overflow-x-auto text-xs text-text-400">{error}</pre>
      </div>
    );
  }

  return (
    <div className="my-3 relative rounded-lg border border-border bg-panel overflow-hidden">
      {loading && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-panel/80">
          <div className="h-4 w-24 animate-pulse rounded bg-control" />
        </div>
      )}
      <div ref={containerRef} style={{ width: width ?? '100%', height: height ?? 320 }} />
    </div>
  );
}
