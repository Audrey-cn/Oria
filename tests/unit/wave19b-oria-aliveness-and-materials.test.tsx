import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import { defaultObjectCompanion } from '../../src/modules/bot-shell/model/botAppearance';

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

describe('Object portraits on existing installations', () => {
  it.each(['mini', 'list', 'header', 'message', 'hero'] as const)(
    'uses the same migrated object at %s size without starting legacy presence timers',
    (size) => {
      localStorage.setItem(
        'oria:bot-appearance:v1',
        JSON.stringify({
          'profile:alpha': { shape: 'prism', persona: 'kitsune' },
        })
      );
      vi.useFakeTimers();
      const { container, rerender } = render(<BotOrb slug="alpha" language="en" size={size} />);
      const stage = container.querySelector('[data-object-companion]')!;
      expect(stage.getAttribute('data-object-companion')).toBe(defaultObjectCompanion('alpha'));
      rerender(<BotOrb slug="alpha" language="en" size={size} active motionState="handoff" />);
      expect(stage.getAttribute('data-pose')).toBe('act');
      expect(container.querySelector('[data-vector-appearance], canvas')).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    }
  );
});
