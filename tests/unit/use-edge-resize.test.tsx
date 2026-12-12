import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useEdgeResize } from '../../src/shared/hooks/useEdgeResize';

function fixture() {
  const onSizeChange = vi.fn();
  function Panel() {
    const { panelRef, resizeHandleRef, handleResizeStart } = useEdgeResize({
      edge: 'left',
      currentSize: 360,
      minSize: 200,
      maxSize: 600,
      onSizeChange,
    });
    return (
      <section ref={panelRef}>
        <div ref={resizeHandleRef} role="separator" onPointerDown={handleResizeStart} />
      </section>
    );
  }
  const view = render(<Panel />);
  fireEvent.pointerDown(view.getByRole('separator'), { button: 0, pointerId: 1, clientX: 500 });
  return { ...view, onSizeChange };
}

describe('useEdgeResize', () => {
  it('commits the final width while transitions are disabled and removes the drag flag on release', () => {
    const { onSizeChange } = fixture();
    const { dataset } = document.documentElement;
    expect(dataset.shellResizing).toBe('true');
    onSizeChange.mockImplementation(() => expect(dataset.shellResizing).toBe('true'));
    fireEvent.pointerMove(document, { pointerId: 1, clientX: 450 });
    fireEvent.pointerUp(document, { pointerId: 1 });
    expect(onSizeChange).toHaveBeenLastCalledWith(410);
    expect(dataset.shellResizing).toBeUndefined();
  });

  it('clears the drag flag on pointer cancellation and unmount', () => {
    const { dataset } = document.documentElement;
    const first = fixture();
    fireEvent.pointerCancel(document, { pointerId: 1 });
    expect(dataset.shellResizing).toBeUndefined();
    first.unmount();
    const second = fixture();
    expect(dataset.shellResizing).toBe('true');
    second.unmount();
    expect(dataset.shellResizing).toBeUndefined();
  });
});
