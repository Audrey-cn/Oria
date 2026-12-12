import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ComposerImageThumb,
  isImageFilenameOrMime,
} from '../../src/shared/ui/ComposerImagePreview';

afterEach(cleanup);

const PREVIEW = 'data:image/png;base64,iVBORw0KGgo=';

function renderThumb(onRemove = vi.fn()) {
  render(
    <ComposerImageThumb
      src={PREVIEW}
      filename="photo.png"
      removeLabel="Remove photo.png"
      onRemove={onRemove}
    />
  );
  return onRemove;
}

describe('isImageFilenameOrMime', () => {
  it('detects images by extension or MIME type', () => {
    expect(isImageFilenameOrMime('photo.png')).toBe(true);
    expect(isImageFilenameOrMime('photo.JPG')).toBe(true);
    expect(isImageFilenameOrMime('photo.jpeg')).toBe(true);
    expect(isImageFilenameOrMime('animation.webp')).toBe(true);
    expect(isImageFilenameOrMime('animation.gif')).toBe(true);
    expect(isImageFilenameOrMime('scan.bmp')).toBe(true);
    expect(isImageFilenameOrMime('scan.avif')).toBe(true);
    expect(isImageFilenameOrMime(undefined, 'image/png')).toBe(true);
    expect(isImageFilenameOrMime('clipboard-file', 'image/webp')).toBe(true);
  });

  it('rejects non-image files', () => {
    expect(isImageFilenameOrMime('notes.txt')).toBe(false);
    expect(isImageFilenameOrMime('report.pdf')).toBe(false);
    expect(isImageFilenameOrMime('report.pdf', 'application/pdf')).toBe(false);
    expect(isImageFilenameOrMime(undefined, undefined)).toBe(false);
  });
});

describe('ComposerImageThumb', () => {
  it('renders an accessible image thumbnail', () => {
    renderThumb();
    const image = screen.getByRole('img', { name: 'photo.png' });
    expect(image).toHaveAttribute('src', PREVIEW);
    expect(image).toHaveAttribute('alt', 'photo.png');
    expect(screen.getByRole('button', { name: 'Remove photo.png' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a lightbox preview on click and closes it with Escape', () => {
    const onRemove = renderThumb();

    fireEvent.click(screen.getByRole('button', { name: 'photo.png' }));
    const dialog = screen.getByRole('dialog', { name: 'photo.png' });
    expect(within(dialog).getByRole('img', { name: 'photo.png' })).toHaveAttribute('src', PREVIEW);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('removes the attachment without opening the lightbox', () => {
    const onRemove = renderThumb();
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo.png' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
