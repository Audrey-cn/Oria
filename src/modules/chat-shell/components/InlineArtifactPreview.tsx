import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { useEffect, useState } from 'react';
import { localFilePath } from '../../../shared/lib/localArtifacts';

/** Keep descriptive labels, but never expose a workspace prefix as the pill text. */
export function compactFileLabel(path: string, label?: string): string {
  const candidate = label?.trim();
  const withoutLocation = (value: string) => value.replace(/#L\d+(?:-L?\d+)?$/i, '');
  if (
    candidate &&
    candidate !== path &&
    !localFilePath(candidate.replace(/[?#].*$/, '')) &&
    !/^file(?:PathLink)?:/i.test(candidate) &&
    !/^(?:[/\\]|~[/\\]|[a-z]:[/\\])/i.test(candidate) &&
    !/^[^/\\\s]+(?:[/\\][^/\\\s]+)+$/.test(candidate)
  )
    return label!;
  const location = /#L\d+(?:-L?\d+)?$/i.exec(path)?.[0] ?? '';
  const source = withoutLocation(path);
  const normalized = (localFilePath(source) ?? source).replaceAll('\\', '/');
  return (normalized.split('/').filter(Boolean).at(-1) ?? normalized) + location;
}

export function InlineFileChip({
  path,
  onOpen,
  label,
}: {
  path: string;
  onOpen?: (path: string) => void;
  label?: string;
}) {
  const display = compactFileLabel(path, label);
  return (
    <button
      type="button"
      data-inline-file-chip
      title={path}
      aria-label={path}
      className="inline-flex max-w-full flex-wrap items-start gap-x-2 gap-y-0.5 rounded-lg border border-border-subtle px-2 py-1 text-left text-sm text-accent-secondary [overflow-wrap:anywhere] [word-break:break-word]"
      disabled={!onOpen}
      onClick={() => onOpen?.(path)}
    >
      <span className="min-w-0 flex-1 text-left [overflow-wrap:anywhere] [word-break:break-all]">
        {display}
      </span>
      <span className="shrink-0">Preview / Open</span>
    </button>
  );
}

/** Never hand a local URL to Chromium. Main owns workspace and symlink checks. */
export function InlineImagePreview({
  path,
  sessionId,
  alt = '',
  onOpen,
}: {
  path: string;
  sessionId?: string;
  alt?: string;
  onOpen?: (path: string) => void;
}) {
  const remote = /^https?:\/\//i.test(path);
  const [loaded, setLoaded] = useState<{ path: string; sessionId?: string; url: string }>();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (!remote && sessionId && /^(?:\/|[a-z]:[\\/])/i.test(path)) {
      void window.electronAPI?.filesystem
        ?.readFileDataUrl?.(path, sessionId)
        .then((result) => {
          if (
            !cancelled &&
            result.ok &&
            /^data:image\/(?:png|jpeg|gif|webp|bmp|avif|svg\+xml);base64,/i.test(
              result.dataUrl ?? ''
            )
          ) {
            setLoaded({ path, sessionId, url: result.dataUrl! });
          }
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [path, sessionId, remote]);
  const src = remote
    ? path
    : loaded?.path === path && loaded.sessionId === sessionId
      ? loaded.url
      : undefined;
  useBrowserViewOcclusion(expanded && Boolean(src));
  if (!src) return <InlineFileChip path={path} label={alt} onOpen={onOpen} />;
  return (
    <span data-inline-image-preview className="inline-block">
      <button type="button" aria-label={alt || 'Preview image'} onClick={() => setExpanded(true)}>
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          className="max-h-48 max-w-full rounded-lg object-contain"
        />
      </button>
      {expanded && (
        <span
          role="dialog"
          aria-label="Image preview"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 p-8"
        >
          <button type="button" onClick={() => setExpanded(false)}>
            Close
          </button>
          <img
            src={src}
            alt={alt}
            referrerPolicy="no-referrer"
            className="max-h-[80vh] max-w-full object-contain"
          />
          {onOpen && (
            <button type="button" onClick={() => onOpen(path)}>
              Open
            </button>
          )}
        </span>
      )}
    </span>
  );
}

export function localImagePath(value: string): string {
  if (!/^file:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.hostname && url.hostname !== 'localhost') return '';
    return decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, '$1');
  } catch {
    return '';
  }
}
