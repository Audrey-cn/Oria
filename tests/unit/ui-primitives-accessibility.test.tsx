import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import Modal, { resolveModalFocusIndex } from '../../src/shared/ui/Modal';
import { getShimmerLineWidth, ShimmerBlock } from '../../src/shared/ui/Shimmer';
import { resolveSidebarResizeKeySize } from '../../src/widgets/codex-shell/ui/CodexSidebar';

describe('UI primitive accessibility', () => {
  it('wraps focus within an open modal in both directions', () => {
    expect(resolveModalFocusIndex(2, 'forward', 3)).toBe(0);
    expect(resolveModalFocusIndex(0, 'backward', 3)).toBe(2);
  });

  it('renders a focusable labelled modal surface', () => {
    const html = renderToStaticMarkup(
      <Modal isOpen title="Preferences" onClose={vi.fn()}>
        <button type="button">Save</button>
      </Modal>
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('tabindex="-1"');
  });

  it('moves sidebar width by keyboard steps and respects bounds', () => {
    expect(resolveSidebarResizeKeySize('ArrowRight', 240, 220, 420)).toBe(248);
    expect(resolveSidebarResizeKeySize('ArrowLeft', 224, 220, 420)).toBe(220);
    expect(resolveSidebarResizeKeySize('Home', 300, 220, 420)).toBe(220);
    expect(resolveSidebarResizeKeySize('End', 300, 220, 420)).toBe(420);
  });

  it('uses deterministic shimmer widths for stable loading and visual regression', () => {
    expect(getShimmerLineWidth(0, 3)).toBe('88%');
    expect(getShimmerLineWidth(1, 3)).toBe('94%');
    expect(getShimmerLineWidth(2, 3)).toBe('60%');
    expect(renderToStaticMarkup(<ShimmerBlock lines={3} />)).toBe(
      renderToStaticMarkup(<ShimmerBlock lines={3} />)
    );
  });
});
