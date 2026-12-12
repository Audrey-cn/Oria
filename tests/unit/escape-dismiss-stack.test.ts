import { describe, expect, it, vi } from 'vitest';
import { createEscapeDismissStack } from '../../src/shared/hooks/useEscapeDismissLayer';

function escapeEvent() {
  return {
    key: 'Escape',
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
  } as unknown as KeyboardEvent;
}

describe('escape dismiss stack', () => {
  it('dismisses only the highest-priority enabled layer', () => {
    const stack = createEscapeDismissStack();
    const dismissModal = vi.fn();
    const dismissPopover = vi.fn();
    const event = escapeEvent();

    stack.register({ priority: 10, onDismiss: dismissModal });
    stack.register({ priority: 20, onDismiss: dismissPopover });

    expect(stack.handleKeyDown(event)).toBe(true);
    expect(dismissPopover).toHaveBeenCalledTimes(1);
    expect(dismissModal).not.toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopImmediatePropagation).toHaveBeenCalledTimes(1);
  });

  it('uses the latest registration when enabled layers share a priority', () => {
    const stack = createEscapeDismissStack();
    const first = vi.fn();
    const second = vi.fn();

    stack.register({ priority: 50, onDismiss: first });
    stack.register({ priority: 50, onDismiss: second });

    stack.handleKeyDown(escapeEvent());

    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('falls through to the next layer after the top layer is unregistered', () => {
    const stack = createEscapeDismissStack();
    const dismissModal = vi.fn();
    const dismissPopover = vi.fn();
    const unregisterPopover = stack.register({ priority: 20, onDismiss: dismissPopover });
    stack.register({ priority: 10, onDismiss: dismissModal });

    unregisterPopover();
    stack.handleKeyDown(escapeEvent());

    expect(dismissModal).toHaveBeenCalledTimes(1);
    expect(dismissPopover).not.toHaveBeenCalled();
  });

  it('does not consume Escape when no layer is registered', () => {
    const stack = createEscapeDismissStack();
    const event = escapeEvent();

    expect(stack.handleKeyDown(event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
  });
});
