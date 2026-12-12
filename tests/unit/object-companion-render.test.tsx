import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import { ObjectCompanion } from '../../src/shared/ui/ObjectCompanion';
import { saveBotAppearance } from '../../src/modules/bot-shell/model/botAppearance';
import { objectCompanions } from '../../src/modules/bot-shell/model/objectCompanions';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('object companion portraits', () => {
  it.each(objectCompanions)(
    'isolates both copies of $id and their paint and clipping references',
    ({ id }) => {
      const { container } = render(
        <>
          <ObjectCompanion appearance={id} />
          <ObjectCompanion appearance={id} />
        </>
      );
      const allIds = new Set<string>();
      for (const svg of container.querySelectorAll('svg')) {
        const definitions = new Set(
          Array.from(svg.querySelectorAll('defs [id]'), (node) => node.id)
        );
        expect(definitions.size).toBeGreaterThan(1);
        for (const definition of definitions) {
          expect(allIds.has(definition)).toBe(false);
          allIds.add(definition);
        }
        for (const attribute of ['fill', 'clip-path']) {
          for (const area of svg.querySelectorAll(`[${attribute}^="url(#"]`)) {
            expect(definitions.has(area.getAttribute(attribute)!.slice(5, -1))).toBe(true);
          }
        }
        expect(svg.querySelector('.object-companion-pose > .body .gaze')).toBeTruthy();
        expect(svg.querySelector('.object-companion-pose .contact')).toBeNull();
      }
      expect(container.querySelectorAll('svg')).toHaveLength(2);
    }
  );

  it('composes local pointer and eye movement, and releases the gaze on pointer leave', () => {
    const { container } = render(<ObjectCompanion appearance="paper-plane" interactive />);
    const stage = container.querySelector<HTMLElement>('[data-object-companion]')!;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
    fireEvent(stage, new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 0 }));
    expect(stage.style.getPropertyValue('--object-gaze')).toBe('translate(5px, -2.6px)');
    expect(stage.style.getPropertyValue('--object-turn')).toMatch(/^matrix\(/);
    fireEvent.pointerLeave(stage);
    expect(stage.style.getPropertyValue('--object-gaze')).toBe('');
  });

  it('tracks across the welcome surface, releases at its edge and ignores touch scrolling', () => {
    const { container, rerender } = render(
      <div data-companion-reach="welcome">
        <BotOrb slug={null} size="hero" language="en" interactive />
        <button>Open suggestion</button>
      </div>
    );
    const stage = container.querySelector<HTMLElement>('[data-object-companion]')!;
    const area = container.firstElementChild!;
    const other = container.querySelector('button')!;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(350, 150, 90, 90));
    const gaze = () => stage.style.getPropertyValue('--object-gaze');
    const move = (x: number) =>
      fireEvent(other, new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: 410 }));
    move(800);
    expect(gaze()).toMatch(/^translate\([1-9]/);
    move(45);
    expect(gaze()).toMatch(/^translate\(-/);
    fireEvent.pointerLeave(area);
    expect(gaze()).toBe('');
    const touch = new MouseEvent('pointermove', { bubbles: true, clientX: 50, clientY: 120 });
    Object.defineProperty(touch, 'pointerType', { value: 'touch' });
    fireEvent(other, touch);
    expect(gaze()).toBe('');
    move(720);
    rerender(
      <div data-companion-reach="welcome">
        <BotOrb slug={null} size="hero" language="en" interactive gatewayStatus="stopped" />
        <button>Open suggestion</button>
      </div>
    );
    expect(gaze()).toBe('');
    move(75);
    expect(gaze()).toBe('');
  });

  it('only turns the companion in the pointed row and releases on window focus loss', () => {
    const { container } = render(
      <>
        <button data-companion-reach="row">
          <BotOrb slug="a" language="en" />
          Alice
        </button>
        <button data-companion-reach="row">
          <BotOrb slug="b" language="en" />
          Bob
        </button>
      </>
    );
    const [first, second] = container.querySelectorAll<HTMLElement>('[data-object-companion]');
    for (const el of [first, second])
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 75, 52, 52));
    fireEvent(
      container.firstElementChild!,
      new MouseEvent('pointermove', {
        bubbles: true,
        clientX: 165,
        clientY: 100,
      })
    );
    expect(first.style.getPropertyValue('--object-turn')).toMatch(/^matrix/);
    expect(second.style.getPropertyValue('--object-turn')).toBe('');
    fireEvent(window, new Event('blur'));
    expect(first.style.getPropertyValue('--object-turn')).toBe('');
  });

  it('changes gesture without remounting the SVG while the turn advances', () => {
    const portrait = (state: string) => <ObjectCompanion appearance="paper-book" state={state} />;
    const { container, rerender } = render(portrait('idle'));
    const stage = container.querySelector('[data-object-companion]')!;
    const original = stage.querySelector('svg');
    for (const [state, pose] of [
      ['idle', 'rest'],
      ['listening', 'observe'],
      ['handoff', 'act'],
      ['streaming', 'speak'],
      ['speaking', 'speak'],
      ['awaiting-approval', 'hold'],
    ]) {
      rerender(portrait(state));
      expect(stage.getAttribute('data-pose')).toBe(pose);
      expect(stage.querySelector('svg')).toBe(original);
    }
  });

  it('follows the desktop cursor in the floating window and releases it when tracking stops', () => {
    const { container, rerender } = render(
      <ObjectCompanion appearance="paper-boat" interactive externalGaze={{ tx: -1, ty: 0 }} />
    );
    const stage = container.querySelector<HTMLElement>('[data-object-companion]')!;
    expect(stage.style.getPropertyValue('--object-gaze')).toBe('translate(-5px, 0px)');
    rerender(<ObjectCompanion appearance="paper-boat" interactive externalGaze={null} />);
    expect(stage.style.getPropertyValue('--object-gaze')).toBe('');
  });

  it('keeps the gateway status accessible, freezes offline motion, and yields to a saved photo', () => {
    saveBotAppearance('boat', { persona: 'paper-boat' });
    const { container, rerender, getByRole } = render(
      <BotOrb slug="boat" size="header" language="en" motionState="executing" />
    );
    const stage = () => container.querySelector('[data-object-companion]');
    expect(stage()?.getAttribute('data-pose')).toBe('act');
    expect(stage()?.getAttribute('data-interactive')).toBe('true');
    expect(getByRole('status', { name: 'Executing tools' })).toBeTruthy();
    rerender(<BotOrb slug="boat" size="list" language="en" gatewayStatus="stopped" />);
    expect(stage()?.getAttribute('data-pose')).toBe('hold');
    expect(stage()?.getAttribute('data-interactive')).toBe('false');
    expect(getByRole('status', { name: 'Offline' })).toBeTruthy();
    saveBotAppearance('boat', { photoDataUrl: 'data:image/png;base64,YQ==' });
    rerender(<BotOrb slug="boat" language="en" />);
    expect(stage()).toBeNull();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,YQ==');
  });

  it('uses no browser motion subscriptions or timers for a historical object portrait', () => {
    saveBotAppearance('book', { persona: 'paper-book' });
    vi.useFakeTimers();
    const media = vi.spyOn(window, 'matchMedia');
    const { container } = render(<BotOrb slug="book" size="message" language="en" />);
    expect(media).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(container.querySelector('[data-object-companion]')?.getAttribute('data-animated')).toBe(
      'false'
    );
  });
});
