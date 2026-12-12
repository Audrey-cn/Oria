import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotIdentityPicker } from '../../src/modules/bot-shell/components/BotIdentityPicker';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import { objectCompanions } from '../../src/modules/bot-shell/model/objectCompanions';
import {
  defaultObjectCompanion,
  getBotAppearance,
  randomizeBotAppearance,
  saveBotAppearance,
  type BotCustomAppearance,
} from '../../src/modules/bot-shell/model/botAppearance';
import {
  botMotionStates,
  botStreamMotionState,
  botStreamMotionStates,
} from '../../src/modules/bot-shell/model/botMotion';
import type {
  BotCardView,
  BotLanguage,
  BotModelState,
} from '../../src/modules/bot-shell/model/types';

const storageKey = 'oria:bot-appearance:v1';
const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Object appearance migration', () => {
  it('lets a photo override a historical persona', () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        'profile:portrait': { persona: 'nova', shape: 'orb', photoDataUrl: photo },
      })
    );
    expect(getBotAppearance('portrait').photoDataUrl).toBe(photo);
    const { container } = render(<BotOrb slug="portrait" language="en" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(photo);
    expect(container.querySelector('[data-object-companion]')).toBeNull();
  });

  it.each(objectCompanions)(
    'randomizes a saved portrait to $id while retaining its photo for restore',
    ({ id }) => {
      saveBotAppearance('random', {
        displayName: 'Keep my name',
        paletteName: 'rose-berry',
        photoDataUrl: photo,
      });
      const index = objectCompanions.findIndex((object) => object.id === id);
      vi.spyOn(Math, 'random').mockReturnValue((index + 0.5) / objectCompanions.length);
      expect(randomizeBotAppearance('random')).toEqual({ persona: id, photoDataUrl: undefined });
      expect(getBotAppearance('random')).toMatchObject({
        displayName: 'Keep my name',
        persona: id,
        palette: { name: 'rose-berry' },
        previousIdentity: { photoDataUrl: photo },
      });
      expect(getBotAppearance('random').photoDataUrl).toBeUndefined();
    }
  );
});

describe('Track 13B live motion compatibility', () => {
  it('adds listening to stream states while retaining the eight-state legacy contract', () => {
    expect(botMotionStates).toEqual([
      'idle',
      'thinking',
      'executing',
      'awaiting-approval',
      'collaborating',
      'overnight',
      'delivered',
      'error',
    ]);
    expect(botStreamMotionStates).toEqual(
      expect.arrayContaining([
        ...botMotionStates,
        'listening',
        'previewing',
        'inspecting',
        'searching',
        'handoff',
      ])
    );
  });

  it('uses listening only on idle and ignores stale idle tool or handoff details', () => {
    expect(botStreamMotionState('idle', undefined, undefined, true)).toBe('listening');
    expect(botStreamMotionState('idle', 'browser_preview', 'old-agent', true)).toBe('listening');
    expect(botStreamMotionState('idle', 'browser_preview', 'old-agent', false)).toBe('idle');
    expect(botStreamMotionState('idle')).toBe('idle');
  });

  it.each([
    ['thinking', undefined, undefined, 'thinking'],
    ['executing', 'browser_preview', undefined, 'previewing'],
    ['executing', 'read_file', undefined, 'inspecting'],
    ['executing', 'web_search', undefined, 'searching'],
    ['executing', 'delegate_task', undefined, 'handoff'],
    ['collaborating', undefined, 'researcher', 'handoff'],
    ['executing', 'write_file', undefined, 'executing'],
    ['awaiting-approval', 'browser_preview', 'old-agent', 'awaiting-approval'],
    ['overnight', 'read_file', undefined, 'overnight'],
    ['delivered', 'web_search', undefined, 'delivered'],
    ['error', 'delegate_task', undefined, 'error'],
  ] as const)(
    'keeps %s/%s mapped to %s while the microphone listens',
    (base, tool, target, expected) => {
      expect(botStreamMotionState(base, tool, target, true)).toBe(expected);
      expect(botStreamMotionState(base, tool, target)).toBe(expected);
    }
  );
});

describe('Object companion figures', () => {
  it.each([
    ['idle', 'rest'],
    ['listening', 'observe'],
    ['thinking', 'observe'],
    ['previewing', 'observe'],
    ['inspecting', 'observe'],
    ['executing', 'act'],
    ['searching', 'act'],
    ['handoff', 'act'],
    ['collaborating', 'act'],
    ['delivered', 'act'],
    ['overnight', 'hold'],
    ['awaiting-approval', 'hold'],
    ['error', 'hold'],
  ] as const)('shows the %s state as the %s gesture on the same object', (state, gesture) => {
    saveBotAppearance(null, { persona: 'sky-cloud' });
    const { container } = render(
      <BotOrb slug={null} size="hero" language="en" motionState={state} />
    );
    const orb = container.querySelector<HTMLElement>('.bot-orb')!;
    expect(orb.dataset.motionState).toBe(state);
    expect(
      orb.querySelector('[data-object-companion="sky-cloud"]')?.getAttribute('data-pose')
    ).toBe(gesture);
    expect(!!orb.title).toBe(state !== 'idle');
  });

  it('preserves the running and listening shortcuts', () => {
    const { container, rerender } = render(<BotOrb slug={null} language="en" running />);
    expect(
      container.querySelector('[data-motion-state="thinking"][data-running="true"]')
    ).not.toBeNull();
    rerender(<BotOrb slug={null} language="en" listening />);
    expect(
      container.querySelector('[data-motion-state="listening"][data-listening="true"]')
    ).not.toBeNull();
  });
});

const modelState: BotModelState = {
  catalog: null,
  selection: null,
  loading: false,
  saving: false,
  error: null,
  feedback: null,
  confirmation: null,
};

function IdentityHarness({ language = 'en' }: { language?: BotLanguage }) {
  const [, update] = useState(0);
  const [previewState, setPreviewState] = useState<
    (typeof botMotionStates)[number] | (typeof botStreamMotionStates)[number]
  >('idle');
  const bot: BotCardView = {
    id: 'identity-test',
    profile: 'identity-test',
    displayName: 'Test companion',
    subtitle: '',
    updatedAt: null,
    running: false,
    linkedSessionCount: 0,
    linkedRoutineCount: 0,
    kind: 'direct',
    appearance: getBotAppearance('identity-test'),
  };
  const save = (patch: Partial<BotCustomAppearance>) => {
    saveBotAppearance('identity-test', patch);
    update((value) => value + 1);
  };
  return (
    <>
      <BotOrb slug="identity-test" size="hero" language={language} motionState={previewState} />
      <BotIdentityPicker
        previewState={previewState}
        onPreviewStateChange={setPreviewState}
        language={language}
        bot={bot}
        modelState={modelState}
        showModel={false}
        onUpdateAppearance={save}
        onSetModel={async () => true}
      />
    </>
  );
}

describe('Track 13B identity controls', () => {
  function openAppearance(language: BotLanguage = 'en') {
    const label = language === 'zh' ? '形象' : 'Appearance';
    fireEvent.click(screen.getByRole('button', { name: label }));
    return screen.getByRole('dialog', { name: label });
  }
  const stageStates = [
    ['idle', 'Idle'],
    ['listening', 'Listen'],
    ['thinking', 'Think'],
    ['searching', 'Search'],
    ['executing', 'Work'],
    ['collaborating', 'Sync'],
    ['awaiting-approval', 'Approve'],
    ['delivered', 'Done'],
  ] as const;

  it.each(['en', 'zh'] as const)(
    'selects every %s object and restores a saved portrait after reopening',
    (language) => {
      const slug = 'identity-test';
      saveBotAppearance(slug, {
        shape: 'halo',
        persona: 'nova',
        paletteName: 'rose-berry',
        photoDataUrl: photo,
      });
      const original = localStorage.getItem(storageKey);
      const { unmount } = render(<IdentityHarness language={language} />);
      const group = within(openAppearance(language));
      expect(group.getAllByRole('radio')).toHaveLength(9);
      for (const object of objectCompanions) {
        const choice = group.getByRole('radio', { name: object[language], exact: true });
        fireEvent.click(choice);
        expect(choice.getAttribute('aria-checked')).toBe('true');
        expect(
          screen.getByLabelText(language === 'zh' ? '形象' : 'Appearance', { selector: 'button' })
            .textContent
        ).toBe(object[language]);
        expect(
          document
            .querySelector('.bot-orb--hero [data-object-companion]')
            ?.getAttribute('data-object-companion')
        ).toBe(object.id);
        expect(getBotAppearance(slug)).toMatchObject({
          persona: object.id,
          palette: { name: 'rose-berry' },
        });
        expect(getBotAppearance(slug).photoDataUrl).toBeUndefined();
      }
      unmount();
      render(<IdentityHarness language={language} />);
      expect(
        document.querySelector('.bot-orb--hero [data-object-companion="desk-letter"]')
      ).not.toBeNull();
      openAppearance(language);
      fireEvent.click(
        screen.getByRole('button', {
          name: language === 'zh' ? '恢复原形象' : 'Restore previous appearance',
        })
      );
      expect(document.querySelector('.bot-orb--hero img')?.getAttribute('src')).toBe(photo);
      expect(localStorage.getItem(storageKey)).toBe(original);
    }
  );

  it('shows the assigned companion for an old mineral and resets a new selection across reload', () => {
    const slug = 'identity-test';
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        ['profile:' + slug]: { displayName: 'My teammate', persona: 'kitsune', shape: 'prism' },
      })
    );
    const { unmount } = render(<IdentityHarness />);
    const assigned = defaultObjectCompanion(slug);
    const selected = () =>
      document
        .querySelector('.bot-orb--hero [data-object-companion]')
        ?.getAttribute('data-object-companion');
    expect(selected()).toBe(assigned);
    openAppearance();
    fireEvent.click(screen.getByRole('radio', { name: 'Paper Boat', exact: true }));
    unmount();
    render(<IdentityHarness />);
    expect(selected()).toBe('paper-boat');
    openAppearance();
    fireEvent.click(screen.getByRole('button', { name: 'Use default companion' }));
    expect(selected()).toBe(assigned);
    expect(getBotAppearance(slug).displayName).toBe('My teammate');
    expect(screen.queryByRole('button', { name: 'Use default companion' })).toBeNull();
  });

  it('previews all eight inline stage states on the live hero without saving appearance', () => {
    saveBotAppearance('identity-test', { persona: 'saturn', paletteName: 'rose-berry' });
    const before = localStorage.getItem(storageKey);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<IdentityHarness />);
    openAppearance();
    const group = within(screen.getByRole('group', { name: 'Preview state' }));
    expect(
      group.getAllByRole('button').filter((button) => button.hasAttribute('data-preview-state'))
    ).toHaveLength(8);
    expect(document.querySelector('.bot-orb--hero[data-motion-state="idle"]')).not.toBeNull();
    for (const [state, label] of stageStates) {
      const pill = group.getByRole('button', { name: label, exact: true });
      expect(pill.getAttribute('data-preview-state')).toBe(state);
      fireEvent.click(pill);
      expect(pill.getAttribute('aria-pressed')).toBe('true');
      expect(
        document
          .querySelector('.bot-orb--hero[data-motion-state]')
          ?.getAttribute('data-motion-state')
      ).toBe(state);
    }
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.getItem(storageKey)).toBe(before);
    expect(
      document.querySelector(
        `.bot-orb--hero [data-object-companion="${defaultObjectCompanion('identity-test')}"]`
      )
    ).not.toBeNull();
  });

  it('drops an obsolete saved restore target while keeping the selected object and chat color', () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        'profile:identity-test': {
          persona: 'desk-cup',
          previousIdentity: { persona: 'kitsune', shape: 'halo' },
          paletteName: 'indigo-violet',
        },
      })
    );
    render(<IdentityHarness />);
    openAppearance();
    expect(screen.queryByRole('button', { name: 'Restore previous appearance' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Color' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Minerals' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use default companion' }));
    expect(getBotAppearance('identity-test')).toMatchObject({
      persona: defaultObjectCompanion('identity-test'),
      palette: { name: 'indigo-violet' },
      hasCustomIdentity: false,
    });
  });

  it('keeps the unified picker compact without a separate classic shapes details block', () => {
    render(<IdentityHarness language="en" />);
    expect(screen.queryByRole('dialog')).toBeNull();
    const appearance = openAppearance();
    expect(appearance.querySelector('details')).toBeNull();
    expect(within(appearance).getAllByRole('radio')).toHaveLength(9);
  });
});
