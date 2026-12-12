import { render } from '@testing-library/react';
import { describe, expect, it, afterEach, beforeEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => cleanup());

// ── botAppearance: profile-based object defaults and palette spread ───────────────────────────

import {
  getBotAppearance,
  defaultObjectCompanion,
  saveBotAppearance,
  botOrbPalettes,
} from '../../src/modules/bot-shell/model/botAppearance';

describe('botAppearance wave12b', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('getBotAppearance(null).persona === "paper-boat" with no stored data', () => {
    const a = getBotAppearance(null);
    expect(a.persona).toBe('paper-boat');
  });

  it('named profiles receive all eight teammate objects deterministically without storing overrides', () => {
    const slugs = Array.from({ length: 32 }, (_, i) => `member-${i}`);
    const seen = new Set(slugs.map((slug) => getBotAppearance(slug).persona));
    expect(seen.size).toBe(8);
    expect(seen.has('paper-boat')).toBe(false);
    for (const slug of slugs.reverse())
      expect(getBotAppearance(slug).persona).toBe(defaultObjectCompanion(slug));
    expect(localStorage.getItem('oria:bot-appearance:v1')).toBeNull();
  });

  it('getBotAppearance returns stored persona when explicitly set', () => {
    saveBotAppearance('custom-bot', { persona: 'sky-cloud' });
    expect(getBotAppearance('custom-bot').persona).toBe('sky-cloud');
  });

  it('getBotAppearance preserves a photo and its assigned fallback', () => {
    // A valid photo takes precedence over the default persona.
    const storageKey = 'oria:bot-appearance:v1';
    // sanitize requires valid base64 data URI format
    const store = {
      'profile:photo-bot': {
        photoDataUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==',
      },
    };
    localStorage.setItem(storageKey, JSON.stringify(store));
    const a = getBotAppearance('photo-bot');
    expect(a.persona).toBe(defaultObjectCompanion('photo-bot'));
    expect(a.photoDataUrl).toBeDefined();
  });

  it('getBotAppearance(null) palette defaults to amber-gold', () => {
    const a = getBotAppearance(null);
    expect(a.palette.name).toBe('amber-gold');
  });

  it('default palettes spread over more than 4 distinct names across many slugs', () => {
    const slugs = [
      'alpha',
      'beta',
      'gamma',
      'delta',
      'epsilon',
      'zeta',
      'eta',
      'theta',
      'iota',
      'kappa',
      'lambda',
      'mu',
      'nu',
      'xi',
      'omicron',
      'pi',
      'rho',
      'sigma',
      'tau',
      'upsilon',
    ];
    const seen = new Set<string>();
    for (const slug of slugs) {
      seen.add(getBotAppearance(slug).palette.name);
    }
    expect(seen.size).toBeGreaterThan(4);
    // Should use all palettes
    expect(seen.size).toBeLessThanOrEqual(botOrbPalettes.length);
  });
});

// ── BotOrb: state elements rendered ─────────────────────────────────────────

import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';

function renderOrb(motionState: string) {
  saveBotAppearance('test-orb', { persona: 'luma' });
  return render(
    <BotOrb slug="test-orb" motionState={motionState as any} size="list" language="en" />
  );
}

describe('BotOrb wave12b motion state elements', () => {
  beforeEach(() => localStorage.clear());

  it('renders data-motion-state attribute', () => {
    const { container } = renderOrb('idle');
    const orb = container.querySelector('[data-motion-state="idle"]');
    expect(orb).not.toBeNull();
  });

  it.each([
    ['thinking', 'observe'],
    ['executing', 'act'],
    ['previewing', 'observe'],
    ['inspecting', 'observe'],
    ['handoff', 'act'],
    ['error', 'hold'],
  ] as const)('shows the assigned object in its %s pose', (state, pose) => {
    const { container } = renderOrb(state);
    const figure = container.querySelector('[data-object-companion]');
    expect(figure?.getAttribute('data-object-companion')).toBe(defaultObjectCompanion('test-orb'));
    expect(figure?.getAttribute('data-pose')).toBe(pose);
  });
});
