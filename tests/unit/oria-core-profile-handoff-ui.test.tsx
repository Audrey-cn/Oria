import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HandoffContextCard } from '../../src/modules/oria-shell/components/HandoffContextCard';
import { ProfileHandoffDialog } from '../../src/modules/oria-shell/components/ProfileHandoffDialog';
import {
  useOriaCoreProfileHandoff,
  type OriaCoreProfileHandoffController,
} from '../../src/modules/oria-shell/hooks/useOriaCoreProfileHandoff';
import { parseOriaCoreProfileCommand } from '../../src/modules/oria-shell/model/parseOriaCoreProfileCommand';
import type { OriaCoreProfileHandoffPreview } from '../../src/modules/oria-shell/model/types';
import {
  projectOriaCoreComposerWorkspaces,
  resolveOriaCoreComposerIdentity,
} from '../../src/modules/oria-shell/model/oriaCoreComposerIdentity';
import { projectOriaCoreLogicalProjects } from '../../src/modules/oria-shell/model/oriaCoreLogicalProjects';

function renderedText(node: HostNode): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : renderedText(child)))
    .join('');
}

function preview(suffix = 'one'): OriaCoreProfileHandoffPreview {
  return {
    previewToken: `handoff-${suffix}`,
    workflowId: `workflow-${suffix}`,
    source: { profile: 'main', storedSessionId: 'stored-source' },
    targetProfile: 'compliance',
    packageHash: 'a'.repeat(64),
    sourceRevision: 'b'.repeat(64),
    context: {
      schemaVersion: 1,
      objective: 'Check the treatment claims',
      originalRequest: 'Review the launch copy',
      facts: ['The treatment is non-invasive'],
      decisions: ['Require explicit consent'],
      completed: ['Drafted the landing page'],
      remaining: ['Review every claim'],
      risks: ['Regulatory mismatch'],
      workspace: '/projects/clinic',
      attachments: [{ id: `sha256:${'c'.repeat(64)}`, filename: 'claims.pdf' }],
    },
    capabilities: { profileAvailable: true, sameWorkspace: false },
    expiresAt: '2026-08-14T12:30:00.000Z',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('Hermes Profile command parsing', () => {
  it.each([
    ['/profile compliance', { kind: 'profile', targetProfile: 'compliance' }],
    ['/profile "compliance review"', { kind: 'profile', targetProfile: 'compliance review' }],
    ["/profile 'qa review'", { kind: 'profile', targetProfile: 'qa review' }],
    ['/profile default', { kind: 'profile', targetProfile: null }],
    ['/profile "default"', { kind: 'profile', targetProfile: null }],
    ['/profile', { kind: 'profile', targetProfile: null }],
  ] as const)('intercepts only the exact command form %s', (input, expected) => {
    expect(parseOriaCoreProfileCommand(input)).toEqual(expected);
  });

  it.each([
    'Please use the compliance profile for this answer',
    'switch to compliance role',
    'prefix /profile compliance',
    '/profile compliance extra',
    '/profiles compliance',
  ])('leaves prose and malformed commands for Hermes: %s', (input) => {
    expect(parseOriaCoreProfileCommand(input)).toBeNull();
  });
});

describe('Hermes Profile handoff review UI', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('shows the approved package in a constrained handoff panel with a labelled confirm action', async () => {
    const onConfirm = vi.fn(async () => null);
    act(() => {
      renderer = create(
        <ProfileHandoffDialog
          preview={preview()}
          phase="review"
          selectedAttachments={preview().context.attachments}
          onAttachmentsChange={vi.fn(async () => true)}
          onConfirm={onConfirm}
          onCancel={vi.fn(async () => true)}
          onOpenTarget={vi.fn(async () => false)}
          language="en"
        />
      );
    });

    const dialog = renderer!.root.findByProps({ role: 'dialog' });
    const panelClasses = dialog.props.className.split(/\s+/);
    expect(panelClasses).toEqual(
      expect.arrayContaining([
        'w-[560px]',
        'max-w-[92vw]',
        'max-h-[86vh]',
        'overflow-y-auto',
        'rounded-2xl',
        'p-5',
      ])
    );
    expect(panelClasses).not.toContain('w-full');
    const title = dialog.findByType('h2');
    expect(title.props.className.split(/\s+/)).toContain('text-sm');
    expect(dialog.props['aria-labelledby']).toBe(title.props.id);
    const text = renderedText(dialog);
    for (const expected of [
      'Main Agent',
      'Compliance Agent',
      'Check the treatment claims',
      'The treatment is non-invasive',
      'Require explicit consent',
      'Drafted the landing page',
      'Review every claim',
      'Regulatory mismatch',
      'claims.pdf',
      'Different workspace',
      'Expires',
      'Confirm handoff',
    ]) {
      expect(text).toContain(expected);
    }
    const confirm = dialog
      .findAllByType('button')
      .find((button) => renderedText(button) === 'Confirm handoff')!;
    expect(confirm.props.autoFocus).toBe(true);
    expect(confirm.props.type).toBe('button');
    expect(confirm.props.disabled).toBe(false);
    expect(confirm.parent?.props.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['items-center', 'justify-end', 'gap-2'])
    );
    await act(async () => confirm.props.onClick());
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith();
  });

  it('accepts only opaque selected attachment IDs and preserves the selected names', async () => {
    const selected = [
      { id: `sha256:${'d'.repeat(64)}`, filename: 'approved.pdf' },
      { id: '/Users/example/private.txt', filename: 'private.txt' },
    ];
    const onAttachmentsChange = vi.fn(async () => true);
    vi.stubGlobal('window', {
      electronAPI: { filesystem: { selectFiles: vi.fn(async () => selected) } },
    });
    act(() => {
      renderer = create(
        <ProfileHandoffDialog
          preview={preview()}
          phase="review"
          selectedAttachments={[]}
          onAttachmentsChange={onAttachmentsChange}
          onConfirm={vi.fn(async () => null)}
          onCancel={vi.fn(async () => true)}
          onOpenTarget={vi.fn(async () => false)}
          language="en"
        />
      );
    });

    const add = renderer!.root.findByProps({ 'data-oria-core-handoff-add-attachments': true });
    await act(async () => add.props.onClick());

    expect(onAttachmentsChange).toHaveBeenCalledWith([
      { id: `sha256:${'d'.repeat(64)}`, filename: 'approved.pdf' },
    ]);
    expect(JSON.stringify(onAttachmentsChange.mock.calls)).not.toContain('/Users/example');
  });

  it('renders typed context as a keyboard-readable divider, not a chat bubble', () => {
    act(() => {
      renderer = create(
        <HandoffContextCard context={preview().context} sourceProfile="main" language="en" />
      );
    });

    const card = renderer!.root.findByProps({ 'data-oria-core-handoff-context': true });
    expect(card.props.role).toBe('region');
    expect(card.props.tabIndex).toBe(0);
    expect(card.props['data-message-role']).toBeUndefined();
    expect(renderedText(card)).toContain('Context handed off from Main Agent');
    expect(renderedText(card)).toContain('claims.pdf');
  });
});

describe('Hermes Profile handoff controller', () => {
  let renderer: RenderedTree | undefined;
  let controller!: OriaCoreProfileHandoffController;

  interface ForegroundState {
    selectionGeneration: number;
    selection: { sessionId: string; profile: string | null; storedSessionId: string } | null;
    active: { sessionId: string; profile: string | null; storedSessionId: string } | null;
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  function Harness(
    props: Parameters<typeof useOriaCoreProfileHandoff>[0] & { foreground?: ForegroundState }
  ) {
    const { foreground, ...ports } = props;
    controller = useOriaCoreProfileHandoff(ports, foreground?.active ?? null, {
      generation: foreground?.selectionGeneration ?? 0,
      session: foreground?.selection ?? null,
    });
    return null;
  }

  function foreground(
    sessionId: string,
    storedSessionId: string,
    selectionGeneration = 0
  ): ForegroundState {
    const session = { sessionId, profile: 'main', storedSessionId };
    return { selectionGeneration, selection: session, active: session };
  }

  it('refreshes and activates the exact committed target before reporting success', async () => {
    const order: string[] = [];
    const prepareProfileHandoff = vi.fn(async () => preview());
    const commitProfileHandoff = vi.fn(async () => ({
      sessionId: 'public-compliance',
      storedSessionId: 'stored-compliance',
      profile: 'compliance',
      workflowId: 'workflow-one',
      handoffId: 'handoff-one',
    }));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff,
          cancelProfileHandoff: vi.fn(async () => undefined),
          commitProfileHandoff,
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          refreshSessions={async () => {
            order.push('refresh');
            return {
              status: 'committed',
              sessions: [
                {
                  sessionId: 'public-compliance',
                  storedSessionId: 'stored-compliance',
                  profile: 'compliance',
                },
              ],
            };
          }}
          activateSession={async (sessionId) => {
            order.push(`activate:${sessionId}`);
            return { status: 'success' };
          }}
          reportError={vi.fn()}
        />
      );
    });

    await act(async () => {
      await controller.begin({
        sourceSessionId: 'public-source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
    });
    let target: string | null = null;
    await act(async () => {
      target = await controller.commit();
    });

    expect(target).toBe('public-compliance');
    expect(order).toEqual(['refresh', 'activate:public-compliance']);
    expect(controller.phase).toBe('idle');
    expect(controller.preview).toBeNull();
  });

  it('keeps recovery when a committed refresh omits the exact target identity', async () => {
    const activateSession = vi.fn(async () => ({ status: 'success' as const }));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(async () => preview()),
          cancelProfileHandoff: vi.fn(async () => undefined),
          commitProfileHandoff: vi.fn(async () => ({
            sessionId: 'public-compliance',
            storedSessionId: 'stored-compliance',
            profile: 'compliance',
            workflowId: 'workflow-one',
            handoffId: 'handoff-one',
          })),
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          refreshSessions={async () => ({
            status: 'committed',
            sessions: [
              {
                sessionId: 'public-compliance',
                storedSessionId: 'different-durable-target',
                profile: 'compliance',
              },
              {
                sessionId: 'public-compliance',
                storedSessionId: 'stored-compliance',
                profile: 'qa',
              },
              {
                sessionId: 'different-public-target',
                storedSessionId: 'stored-compliance',
                profile: 'compliance',
              },
            ],
          })}
          activateSession={activateSession}
          reportError={vi.fn()}
        />
      );
    });
    await act(async () => {
      await controller.begin({
        sourceSessionId: 'public-source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
    });
    let target: string | null = 'unexpected';
    await act(async () => {
      target = await controller.commit();
    });

    expect(target).toBeNull();
    expect(activateSession).not.toHaveBeenCalled();
    expect(controller.phase).toBe('recovery-required');
    expect(controller.recoveryTargetSessionId).toBe('public-compliance');
    expect(controller.preview?.previewToken).toBe('handoff-one');
    await act(async () => {
      expect(await controller.openRecoveryTarget()).toBe(false);
    });
    expect(activateSession).not.toHaveBeenCalled();
  });

  it('retains a recovery rail when durable commit activation fails', async () => {
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(async () => preview()),
          cancelProfileHandoff: vi.fn(async () => undefined),
          commitProfileHandoff: vi.fn(async () => ({
            sessionId: 'public-compliance',
            storedSessionId: 'stored-compliance',
            profile: 'compliance',
            workflowId: 'workflow-one',
            handoffId: 'handoff-one',
          })),
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          refreshSessions={async () => ({ status: 'committed' })}
          activateSession={async () => ({ status: 'error', message: 'cannot hydrate' })}
          reportError={vi.fn()}
        />
      );
    });
    await act(async () => {
      await controller.begin({
        sourceSessionId: 'public-source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await controller.commit();
    });

    expect(controller.phase).toBe('recovery-required');
    expect(controller.recoveryTargetSessionId).toBe('public-compliance');
    expect(controller.preview?.previewToken).toBe('handoff-one');
  });

  it('treats an untyped refresh result as failure and never activates or clears the committed target', async () => {
    const activateSession = vi.fn(async () => ({ status: 'success' }));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(async () => preview()),
          cancelProfileHandoff: vi.fn(async () => undefined),
          commitProfileHandoff: vi.fn(async () => ({
            sessionId: 'public-compliance',
            storedSessionId: 'stored-compliance',
            profile: 'compliance',
            workflowId: 'workflow-one',
            handoffId: 'handoff-one',
          })),
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          refreshSessions={async () => undefined as never}
          activateSession={activateSession}
          reportError={vi.fn()}
        />
      );
    });
    await act(async () => {
      await controller.begin({
        sourceSessionId: 'public-source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await controller.commit();
    });

    expect(activateSession).not.toHaveBeenCalled();
    expect(controller.phase).toBe('recovery-required');
    expect(controller.preview?.previewToken).toBe('handoff-one');
  });

  it('fences confirmation while cancellation is in flight', async () => {
    const cancellation = deferred<void>();
    const commitProfileHandoff = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(async () => preview()),
          cancelProfileHandoff: vi.fn(() => cancellation.promise),
          commitProfileHandoff,
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          refreshSessions={async () => ({ status: 'committed' })}
          activateSession={async () => ({ status: 'success' })}
          reportError={vi.fn()}
        />
      );
    });
    await act(async () => {
      await controller.begin({
        sourceSessionId: 'public-source',
        targetProfile: 'compliance',
        attachmentIds: [`sha256:${'e'.repeat(64)}`],
      });
    });

    let cancellationResult!: Promise<boolean>;
    await act(async () => {
      cancellationResult = controller.cancel();
      await Promise.resolve();
    });
    await act(async () => {
      await controller.commit();
    });

    expect(commitProfileHandoff).not.toHaveBeenCalled();
    cancellation.resolve();
    await act(async () => {
      await cancellationResult;
    });
    expect(controller.preview).toBeNull();
  });

  it('keeps reviewed attachments aligned with the old preview when reprepare fails', async () => {
    const oldPreview = preview();
    const prepareProfileHandoff = vi
      .fn()
      .mockResolvedValueOnce(oldPreview)
      .mockRejectedValueOnce(new Error('attachment staging failed'));
    const commitProfileHandoff = vi.fn(async () => ({
      sessionId: 'public-compliance',
      storedSessionId: 'stored-compliance',
      profile: 'compliance',
      workflowId: 'workflow-one',
      handoffId: 'handoff-one',
    }));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff,
          cancelProfileHandoff: vi.fn(async () => undefined),
          commitProfileHandoff,
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          refreshSessions={async () => ({ status: 'committed' })}
          activateSession={async () => ({ status: 'success' })}
          reportError={vi.fn()}
        />
      );
    });
    await act(async () => {
      await controller.begin({
        sourceSessionId: 'public-source',
        targetProfile: 'compliance',
        attachmentIds: oldPreview.context.attachments.map((attachment) => attachment.id),
      });
    });
    const newAttachment = { id: `sha256:${'f'.repeat(64)}`, filename: 'unreviewed.pdf' };
    let revised = true;
    await act(async () => {
      revised = await controller.reviseAttachments([newAttachment]);
    });

    expect(revised).toBe(false);
    expect(controller.preview).toBe(oldPreview);
    expect(controller.approvedAttachments).toEqual(oldPreview.context.attachments);
    await act(async () => {
      await controller.commit();
    });
    expect(commitProfileHandoff).toHaveBeenCalledWith({ previewToken: 'handoff-one' });
    expect(JSON.stringify(commitProfileHandoff.mock.calls)).not.toContain('unreviewed.pdf');
  });

  it('rejects a second begin while a reviewed preview or durable commit owns the flow', async () => {
    const committed = deferred<{
      sessionId: string;
      storedSessionId: string;
      profile: string | null;
      workflowId: string;
      handoffId: string;
    }>();
    const prepareProfileHandoff = vi.fn(async () => preview());
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff,
          cancelProfileHandoff: vi.fn(async () => undefined),
          commitProfileHandoff: vi.fn(() => committed.promise),
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          refreshSessions={async () => ({ status: 'committed' })}
          activateSession={async () => ({ status: 'success' })}
          reportError={vi.fn()}
        />
      );
    });
    const input = {
      sourceSessionId: 'public-source',
      targetProfile: 'compliance',
      attachmentIds: [],
    };
    await act(async () => {
      await controller.begin(input);
    });
    await act(async () => {
      expect(await controller.begin({ ...input, targetProfile: 'qa' })).toBe(false);
    });
    expect(prepareProfileHandoff).toHaveBeenCalledTimes(1);

    let committing!: Promise<string | null>;
    await act(async () => {
      committing = controller.commit();
      await Promise.resolve();
    });
    await act(async () => {
      expect(await controller.begin({ ...input, targetProfile: 'qa' })).toBe(false);
    });
    expect(prepareProfileHandoff).toHaveBeenCalledTimes(1);

    committed.resolve({
      sessionId: 'public-compliance',
      storedSessionId: 'stored-compliance',
      profile: 'compliance',
      workflowId: 'workflow-one',
      handoffId: 'handoff-one',
    });
    await act(async () => {
      await committing;
    });
  });

  it('rejects begin while the first preview is still preparing', async () => {
    const preparing = deferred<OriaCoreProfileHandoffPreview>();
    const prepareProfileHandoff = vi.fn(() => preparing.promise);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff,
          cancelProfileHandoff: vi.fn(async () => undefined),
          commitProfileHandoff: vi.fn(),
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          refreshSessions={async () => ({ status: 'committed' })}
          activateSession={async () => ({ status: 'success' })}
          reportError={vi.fn()}
        />
      );
    });
    const input = {
      sourceSessionId: 'public-source',
      targetProfile: 'compliance',
      attachmentIds: [],
    };
    let first!: Promise<boolean>;
    await act(async () => {
      first = controller.begin(input);
      await Promise.resolve();
    });
    await act(async () => {
      expect(await controller.begin({ ...input, targetProfile: 'qa' })).toBe(false);
    });
    expect(prepareProfileHandoff).toHaveBeenCalledTimes(1);
    preparing.resolve(preview());
    await act(async () => {
      expect(await first).toBe(true);
    });
  });

  it('does not let begin replace a durable target recovery rail', async () => {
    const prepareProfileHandoff = vi.fn(async () => preview());
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff,
          cancelProfileHandoff: vi.fn(async () => undefined),
          commitProfileHandoff: vi.fn(async () => ({
            sessionId: 'public-compliance',
            storedSessionId: 'stored-compliance',
            profile: 'compliance',
            workflowId: 'workflow-one',
            handoffId: 'handoff-one',
          })),
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          refreshSessions={async () => ({ status: 'committed' })}
          activateSession={async () => ({ status: 'error', message: 'hydrate failed' })}
          reportError={vi.fn()}
        />
      );
    });
    await act(async () => {
      await controller.begin({
        sourceSessionId: 'public-source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await controller.commit();
    });
    await act(async () => {
      expect(
        await controller.begin({
          sourceSessionId: 'public-source',
          targetProfile: 'qa',
          attachmentIds: [],
        })
      ).toBe(false);
    });

    expect(prepareProfileHandoff).toHaveBeenCalledTimes(1);
    expect(controller.phase).toBe('recovery-required');
    expect(controller.recoveryTargetSessionId).toBe('public-compliance');
    expect(controller.preview?.previewToken).toBe('handoff-one');
  });

  it('drops and cleans a late preview from source A after the user navigates to B', async () => {
    const pendingPreview = deferred<OriaCoreProfileHandoffPreview>();
    const cancelProfileHandoff = vi.fn(async () => undefined);
    const activateSession = vi.fn(async () => ({ status: 'success' as const }));
    const reportError = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(() => pendingPreview.promise),
          cancelProfileHandoff,
          commitProfileHandoff: vi.fn(),
        },
      },
    });
    const ports = {
      refreshSessions: async () => ({ status: 'committed' as const }),
      activateSession,
      reportError,
    };
    act(() => {
      renderer = create(<Harness {...ports} foreground={foreground('source-a', 'stored-a')} />);
    });
    const draft = '/profile compliance';
    let foregroundSessionId = 'source-a';
    let beginning!: Promise<boolean>;
    await act(async () => {
      beginning = controller.begin({
        sourceSessionId: 'source-a',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await Promise.resolve();
    });

    foregroundSessionId = 'existing-b';
    act(() => {
      renderer!.update(
        <Harness {...ports} foreground={foreground(foregroundSessionId, 'stored-b', 1)} />
      );
    });
    pendingPreview.resolve(preview('late-a'));
    await act(async () => {
      expect(await beginning).toBe(false);
    });

    expect(controller.phase).toBe('idle');
    expect(controller.preview).toBeNull();
    expect(await controller.commit()).toBeNull();
    expect(cancelProfileHandoff).toHaveBeenCalledWith({ previewToken: 'handoff-late-a' });
    expect(activateSession).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalledWith(expect.stringContaining('late'));
    expect(foregroundSessionId).toBe('existing-b');
    expect(draft).toBe('/profile compliance');
  });

  it('ignores a late prepare failure after navigation without overwriting B state', async () => {
    const pendingPreview = deferred<OriaCoreProfileHandoffPreview>();
    const cancelProfileHandoff = vi.fn(async () => undefined);
    const reportError = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(() => pendingPreview.promise),
          cancelProfileHandoff,
          commitProfileHandoff: vi.fn(),
        },
      },
    });
    const ports = {
      refreshSessions: async () => ({ status: 'committed' as const }),
      activateSession: async () => ({ status: 'success' as const }),
      reportError,
    };
    act(() => {
      renderer = create(<Harness {...ports} foreground={foreground('source-a', 'stored-a')} />);
    });
    let beginning!: Promise<boolean>;
    await act(async () => {
      beginning = controller.begin({
        sourceSessionId: 'source-a',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await Promise.resolve();
    });
    act(() => {
      renderer!.update(<Harness {...ports} foreground={foreground('existing-b', 'stored-b', 1)} />);
    });
    pendingPreview.reject(new Error('late A prepare failure'));
    await act(async () => {
      expect(await beginning).toBe(false);
    });

    expect(controller.phase).toBe('idle');
    expect(controller.preview).toBeNull();
    expect(cancelProfileHandoff).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalledWith('late A prepare failure');
  });

  it('best-effort cancels a preview token that arrives after controller disposal', async () => {
    const pendingPreview = deferred<OriaCoreProfileHandoffPreview>();
    const cancelProfileHandoff = vi.fn(async () => {
      throw new Error('owner already released');
    });
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(() => pendingPreview.promise),
          cancelProfileHandoff,
          commitProfileHandoff: vi.fn(),
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          foreground={foreground('source-a', 'stored-a')}
          refreshSessions={async () => ({ status: 'committed' })}
          activateSession={async () => ({ status: 'success' })}
          reportError={vi.fn()}
        />
      );
    });
    let beginning!: Promise<boolean>;
    await act(async () => {
      beginning = controller.begin({
        sourceSessionId: 'source-a',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await Promise.resolve();
    });
    act(() => renderer!.unmount());
    renderer = undefined;
    pendingPreview.resolve(preview('disposed-a'));
    await expect(beginning).resolves.toBe(false);
    expect(cancelProfileHandoff).toHaveBeenCalledWith({ previewToken: 'handoff-disposed-a' });
  });

  it('invalidates A at B selection intent before B hydration completes', async () => {
    const pendingPreview = deferred<OriaCoreProfileHandoffPreview>();
    const cancelProfileHandoff = vi.fn(async () => undefined);
    const activateSession = vi.fn(async () => ({ status: 'success' as const }));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(() => pendingPreview.promise),
          cancelProfileHandoff,
          commitProfileHandoff: vi.fn(),
        },
      },
    });
    const ports = {
      refreshSessions: async () => ({ status: 'committed' as const }),
      activateSession,
      reportError: vi.fn(),
    };
    const sourceA = foreground('source-a', 'stored-a');
    act(() => {
      renderer = create(<Harness {...ports} foreground={sourceA} />);
    });
    let beginning!: Promise<boolean>;
    await act(async () => {
      beginning = controller.begin({
        sourceSessionId: 'source-a',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await Promise.resolve();
    });

    const selectedB = {
      selectionGeneration: 1,
      selection: { sessionId: 'source-b', profile: 'main', storedSessionId: 'stored-b' },
      active: sourceA.active,
    } satisfies ForegroundState;
    act(() => {
      renderer!.update(<Harness {...ports} foreground={selectedB} />);
    });
    pendingPreview.resolve(preview('intent-a'));
    await act(async () => {
      expect(await beginning).toBe(false);
    });

    expect(controller.phase).toBe('idle');
    expect(controller.preview).toBeNull();
    expect(await controller.commit()).toBeNull();
    expect(cancelProfileHandoff).toHaveBeenCalledWith({ previewToken: 'handoff-intent-a' });
    expect(activateSession).not.toHaveBeenCalled();

    act(() => {
      renderer!.update(
        <Harness {...ports} foreground={{ ...selectedB, active: selectedB.selection }} />
      );
    });
    expect(controller.preview).toBeNull();
  });

  it('keeps a pending handoff across a public-id remap of the same durable source', async () => {
    const pendingPreview = deferred<OriaCoreProfileHandoffPreview>();
    const cancelProfileHandoff = vi.fn(async () => undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(() => pendingPreview.promise),
          cancelProfileHandoff,
          commitProfileHandoff: vi.fn(),
        },
      },
    });
    const ports = {
      refreshSessions: async () => ({ status: 'committed' as const }),
      activateSession: async () => ({ status: 'success' as const }),
      reportError: vi.fn(),
    };
    act(() => {
      renderer = create(
        <Harness {...ports} foreground={foreground('source-old-public', 'stored-source')} />
      );
    });
    let beginning!: Promise<boolean>;
    await act(async () => {
      beginning = controller.begin({
        sourceSessionId: 'source-old-public',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await Promise.resolve();
    });

    act(() => {
      renderer!.update(
        <Harness {...ports} foreground={foreground('source-new-public', 'stored-source')} />
      );
    });
    pendingPreview.resolve(preview('same-durable'));
    await act(async () => {
      expect(await beginning).toBe(true);
    });

    expect(controller.phase).toBe('review');
    expect(controller.preview?.previewToken).toBe('handoff-same-durable');
    expect(cancelProfileHandoff).not.toHaveBeenCalled();
  });

  it('rejects and cleans a preview whose durable source does not match the foreground source', async () => {
    const mismatchedPreview = preview('wrong-source');
    const cancelProfileHandoff = vi.fn(async () => undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          prepareProfileHandoff: vi.fn(async () => mismatchedPreview),
          cancelProfileHandoff,
          commitProfileHandoff: vi.fn(),
        },
      },
    });
    act(() => {
      renderer = create(
        <Harness
          foreground={foreground('source-a', 'stored-a')}
          refreshSessions={async () => ({ status: 'committed' })}
          activateSession={async () => ({ status: 'success' })}
          reportError={vi.fn()}
        />
      );
    });

    await act(async () => {
      expect(
        await controller.begin({
          sourceSessionId: 'source-a',
          targetProfile: 'compliance',
          attachmentIds: [],
        })
      ).toBe(false);
    });

    expect(controller.phase).toBe('idle');
    expect(controller.preview).toBeNull();
    expect(cancelProfileHandoff).toHaveBeenCalledWith({
      previewToken: mismatchedPreview.previewToken,
    });
  });
});

describe('Hermes logical composer workspace identity', () => {
  const sharedProjects = projectOriaCoreLogicalProjects([
    {
      id: 'raw-launch',
      path: '/repo/shared/./',
      profile: null,
      isAuto: false,
      name: 'Launch shared',
      sessionCount: 1,
      lastActive: '2026-08-22T10:00:00.000Z',
    },
    {
      id: 'raw-work',
      path: '/repo/shared',
      profile: 'work',
      isAuto: true,
      name: 'Work shared',
      sessionCount: 0,
      lastActive: '2026-08-21T10:00:00.000Z',
    },
  ]);

  it('publishes one workspace option per canonical logical project', () => {
    expect(projectOriaCoreComposerWorkspaces(sharedProjects)).toEqual([
      {
        key: 'local\0/repo/shared',
        projectId: 'raw-launch',
        name: 'Launch shared',
        path: '/repo/shared',
        profile: null,
      },
    ]);
  });

  it('resolves a durable session through its exact Profile binding, not the display representative', () => {
    const identity = resolveOriaCoreComposerIdentity({
      session: {
        sessionId: 'work-session',
        storedSessionId: 'stored-work',
        parentSessionId: null,
        title: 'Work session',
        workspaceKind: 'project',
        projectId: 'raw-work',
        cwd: '/repo/shared',
        profile: 'work',
        updatedAt: null,
        pinned: false,
        semanticArchive: null,
      },
      projects: sharedProjects,
      hasCommittedMessages: true,
      hasHandoffContext: false,
      selectedWorkspace: undefined,
      selectedProfile: undefined,
    });

    expect(identity.workspace).toEqual({
      key: 'local\0/repo/shared',
      projectId: 'raw-work',
      name: 'Work shared',
      path: '/repo/shared',
      profile: 'work',
    });
  });

  it('uses canonical-root fallback only for a historical session row without a project id', () => {
    const identity = resolveOriaCoreComposerIdentity({
      session: {
        sessionId: 'historical-work-session',
        storedSessionId: 'stored-historical-work',
        parentSessionId: null,
        title: 'Historical work session',
        workspaceKind: 'project',
        cwd: '/repo/shared/../shared',
        profile: 'work',
        updatedAt: null,
        pinned: false,
        semanticArchive: null,
      },
      projects: sharedProjects,
      hasCommittedMessages: true,
      hasHandoffContext: false,
      selectedWorkspace: undefined,
      selectedProfile: undefined,
    });

    expect(identity.workspace).toEqual({
      key: 'local\0/repo/shared',
      projectId: 'raw-work',
      name: 'Work shared',
      path: '/repo/shared',
      profile: 'work',
    });
  });
});
