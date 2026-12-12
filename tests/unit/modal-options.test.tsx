// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import Modal from '../../src/shared/ui/Modal';

describe('Modal options (C2-1)', () => {
  it('omits the header close button when showClose is false', () => {
    const html = renderToStaticMarkup(
      <Modal isOpen onClose={vi.fn()} title="T" showClose={false}>
        body
      </Modal>
    );

    expect(html).toContain('<h2');
    expect(html).not.toContain('aria-label="Close"');
    expect(html).toContain('body');
  });

  it('omits the whole header when showClose is false and no title is set', () => {
    const html = renderToStaticMarkup(
      <Modal isOpen onClose={vi.fn()} showClose={false}>
        body
      </Modal>
    );

    expect(html).not.toContain('aria-label="Close"');
    expect(html).not.toContain('h-12');
    expect(html).toContain('body');
  });

  it('keeps the header with close button by default', () => {
    const html = renderToStaticMarkup(
      <Modal isOpen onClose={vi.fn()} title="T">
        body
      </Modal>
    );

    expect(html).toContain('aria-label="Close"');
    expect(html).toContain('id="');
  });

  it.each([
    ['md', 'w-[460px] max-w-[92vw]'],
    ['lg', 'w-[560px] max-w-[92vw]'],
    ['dialog', 'w-[460px] max-w-[92vw]'],
  ])('size %s keeps a centered width with a narrow-screen limit', (size, expected) => {
    const html = renderToStaticMarkup(
      <Modal isOpen onClose={vi.fn()} size={size as 'md' | 'lg' | 'dialog'}>
        body
      </Modal>
    );

    expect(html).toContain(expected);
    expect(html).not.toContain('w-full');
  });

  it('merges extra panel classes', () => {
    const html = renderToStaticMarkup(
      <Modal isOpen onClose={vi.fn()} className="rounded-2xl ring-1 ring-border">
        body
      </Modal>
    );

    expect(html).toContain('rounded-2xl ring-1 ring-border');
  });
});
