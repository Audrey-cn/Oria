import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOriaCoreConversationSurface } from '../../src/modules/oria-shell/components/renderOriaCoreConversationSurface';

vi.mock('../../src/widgets/composer', () => ({ InputArea: () => <div data-test-composer /> }));
vi.mock('../../src/features/usage-tracking', () => ({ UsageWelcomeDashboard: () => null }));

vi.mock('../../src/modules/oria-shell/components/OriaCoreConversationMessageList', () => ({
  OriaCoreConversationMessageList: ({
    bottomInset,
    timelineTail,
  }: {
    bottomInset: number;
    timelineTail?: ReactNode;
  }) => <div data-test-message-list={bottomInset}>{timelineTail}</div>,
}));

type SurfaceOptions = Parameters<typeof renderOriaCoreConversationSurface>[0];

function surface(
  composerHeight: number,
  error: string | null = null,
  overrides?: Partial<SurfaceOptions>
) {
  const options = {
    settings: { language: 'en', runMode: 'auto' },
    composerHeight,
    overviewRightInset: 0,
    projection: { status: { state: 'ready' }, activeSessionId: null, activeTurnStatus: 'idle' },
    activityMessages: [],
    chat: { error },
    desktop: {},
    activeApprovals: [],
    recoveredApprovals: [],
    newConversationStartUncertainty: null,
    permissionMode: {},
    activeNewConversationDraft: null,
    composerText: '',
    composerIdentityProjection: {},
    profileContextChips: [],
    handoffAttachmentContextChips: [],
    browserEvidenceChips: [],
    composerCatalog: { slashCommands: [] },
    goalController: { snapshot: null },
    turnQueue: {},
    ...overrides,
  } as unknown as SurfaceOptions;
  return renderOriaCoreConversationSurface(options);
}

afterEach(async () => {
  // FullAccessWarning is lazy and can resolve after the synchronous layout assertions.
  await act(async () => vi.dynamicImportSettled());
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Workbench floating composer canvas mask', () => {
  it.each([142, 256])(
    'covers composer height %i down to the bottom without reserving radar space',
    (height) => {
      const { container } = render(surface(height));
      const mask = container.querySelector<HTMLElement>('[data-oria-core-composer-backdrop]');
      expect(mask).not.toBeNull();
      expect(mask!.style.height).toBe(`${height}px`);
      expect(mask!.style.right).toBe('0px');
      const column = container.querySelector<HTMLElement>('[data-oria-core-conversation-column]')!;
      expect(column.style.paddingRight).toBe('');
      expect(column.className).not.toContain('transition-[padding]');
      const content = column.querySelector<HTMLElement>('[data-oria-core-conversation-content]')!;
      expect(content.className).toContain('relative');
      expect(content.contains(container.querySelector('[data-oria-core-welcome]'))).toBe(true);
      expect(content.contains(mask)).toBe(true);
      expect(content.contains(container.querySelector('[data-oria-core-composer]'))).toBe(true);
      expect(mask!.getAttribute('aria-hidden')).toBe('true');
      expect(mask!.querySelector('[data-oria-core-composer-fade]')).not.toBeNull();
      expect(container.querySelector('[data-test-composer]')).not.toBeNull();
    }
  );

  it('keeps error rails above the composer within the same unshifted column', () => {
    const { container } = render(surface(142, 'Try again'));
    const column = container.querySelector<HTMLElement>('[data-oria-core-conversation-column]')!;
    const content = column.querySelector<HTMLElement>('[data-oria-core-conversation-content]')!;
    const dock = container.querySelector<HTMLElement>('[data-oria-core-composer-dock]')!;
    expect(column.style.paddingRight).toBe('');
    expect(content.contains(dock)).toBe(true);
    expect(dock.style.right).toBe('0px');
    expect(dock.style.bottom).toBe('150px');
  });

  it('reserves the live dock height at the bottom of the timeline and removes it when cleared', () => {
    let height = 92;
    let resize = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const getRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.hasAttribute('data-oria-core-composer-dock')
        ? new DOMRect(0, 0, 600, height)
        : getRect.call(this);
    });
    const projection = {
      status: { state: 'ready' },
      activeSessionId: 'a',
      activeTurnStatus: 'idle',
      sessions: [],
    } as unknown as SurfaceOptions['projection'];
    const { container, rerender } = render(surface(142, 'Try again', { projection }));
    const inset = () =>
      container.querySelector('[data-test-message-list]')?.getAttribute('data-test-message-list');
    expect(inset()).toBe('258');
    height = 128;
    act(() => resize());
    expect(inset()).toBe('294');
    rerender(surface(142, null, { projection }));
    expect(inset()).toBe('166');
  });

  it('queues approvals behind a prompt and lets the user step through them after it clears', async () => {
    const approval = (approvalId: string): SurfaceOptions['recoveredApprovals'][number] => ({
      approvalId,
      sessionId: 'a',
      description: `Review ${approvalId}`,
      command: `read ${approvalId}`,
      status: 'pending',
      choices: ['once', 'deny'],
      createdAt: 1,
      expiresAt: Date.now() + 60_000,
    });
    const respondApproval = vi.fn(async () => {});
    const first = approval('first');
    const second = approval('second');
    const projection = {
      status: { state: 'ready' },
      activeSessionId: 'a',
      activeTurnStatus: 'idle',
      sessions: [],
    } as unknown as SurfaceOptions['projection'];
    const overrides = {
      recoveredApprovals: [first, second],
      chat: { error: 'Try again', respondApproval } as unknown as SurfaceOptions['chat'],
    };
    const { container, rerender } = render(
      surface(142, null, {
        ...overrides,
        projection: {
          ...projection,
          pendingPrompt: {
            kind: 'clarify',
            sessionId: 'a',
            requestId: 'p',
            payload: { prompt: 'Which file?' },
          },
        },
      })
    );
    const decision = container.querySelector<HTMLElement>(
      '[data-test-message-list] [data-workbench-pending-decision]'
    )!;
    expect(container.querySelector('[data-oria-core-composer-dock]')).toBeNull();
    expect(within(decision).getByText('Which file?')).toBeTruthy();
    expect(within(decision).getByText('3 more queued')).toBeTruthy();
    expect(decision.querySelector('[data-oria-core-recovered-approvals]')).toBeNull();
    expect(decision.querySelector('[data-oria-core-error-rail]')).toBeNull();

    rerender(surface(142, null, { ...overrides, projection }));
    expect(within(decision).getByText('Review first')).toBeTruthy();
    expect(within(decision).getByText('1 / 2')).toBeTruthy();
    fireEvent.click(within(decision).getByRole('button', { name: 'Next approval' }));
    expect(within(decision).getByText('Review second')).toBeTruthy();
    expect(within(decision).getByText('2 / 2')).toBeTruthy();
    expect(within(decision).getByText('⌘↵ Approve · Esc Deny')).toBeTruthy();
    expect(within(decision).getByRole('button', { name: 'Approve all (2)' })).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(within(decision).getByRole('button', { name: 'Previous approval' }), {
        key: 'Enter',
        metaKey: true,
      });
    });
    expect(respondApproval).toHaveBeenCalledExactlyOnceWith(second, 'once');
  });

  it('uses the opaque canvas token to seal the bottom and a click-through 30px fade at the top', () => {
    const css = readFileSync('src/index.css', 'utf8');
    const backdrop = css.match(/\.oria-core-composer-backdrop\s*\{([^}]+)\}/)?.[1] ?? '';
    const fade = css.match(/\.oria-core-composer-fade\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(backdrop).toMatch(/bottom:\s*0/);
    expect(backdrop).toMatch(/background:\s*var\(--oria-bg-app\)/);
    expect(backdrop).toMatch(/pointer-events:\s*none/);
    expect(fade).toMatch(/height:\s*30px/);
    expect(fade).toMatch(/bottom:\s*100%/);
    expect(fade).toMatch(/linear-gradient\(to top, var\(--oria-bg-app\), transparent\)/);
    expect(fade).toMatch(/pointer-events:\s*none/);
    // Unlayered opacity here overrides every Tailwind hover/focus utility.
    const messageActions = css.match(/\.task-canvas-message-meta\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(messageActions).not.toMatch(/opacity\s*:/);
  });
});
