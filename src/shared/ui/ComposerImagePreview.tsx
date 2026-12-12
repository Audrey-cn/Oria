import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const IMAGE_FILE_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

export function isImageFilenameOrMime(name?: string, mimeType?: string): boolean {
  if (mimeType?.toLowerCase().startsWith('image/')) return true;
  return Boolean(name && IMAGE_FILE_RE.test(name));
}

export function ImageLightbox({
  src,
  filename,
  onClose,
}: {
  src: string;
  filename: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={filename}
      className="fixed inset-0 z-modal flex items-center justify-center bg-black/80 p-6"
      onClick={onClose}
    >
      <button
        type="button"
        aria-label="Close preview"
        onClick={onClose}
        className="absolute right-5 top-5 inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white transition-colors hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        <X size={18} aria-hidden="true" />
      </button>
      <figure
        className="m-0 flex max-h-full max-w-full flex-col items-center gap-3"
        onClick={(event) => event.stopPropagation()}
      >
        <img
          src={src}
          alt={filename}
          className="max-h-[80vh] max-w-[90vw] rounded-xl object-contain shadow-2xl"
        />
        <figcaption className="max-w-[90vw] truncate text-sm text-white/80">{filename}</figcaption>
      </figure>
    </div>,
    document.body
  );
}

export function ComposerImageThumb({
  src,
  filename,
  removeLabel,
  onRemove,
}: {
  src: string;
  filename: string;
  removeLabel: string;
  onRemove: () => void;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);

  return (
    <>
      <span className="group relative inline-flex h-[52px] w-[52px] shrink-0">
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          aria-label={filename}
          title={filename}
          className="h-full w-full overflow-hidden rounded-[10px] border border-border-subtle/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <img src={src} alt={filename} className="h-full w-full object-cover" />
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel}
          className="absolute -right-1.5 -top-1.5 inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border border-border bg-control text-text-300 opacity-0 shadow-sm transition-opacity hover:bg-control-hover focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <X size={11} aria-hidden="true" />
        </button>
      </span>
      {previewOpen && (
        <ImageLightbox src={src} filename={filename} onClose={() => setPreviewOpen(false)} />
      )}
    </>
  );
}
