import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useOriaCoreMessaging } from '../../src/modules/oria-shell/hooks/useOriaCoreMessaging';

type MessagingCatalog = Awaited<ReturnType<ElectronAPI['oriaCore']['listMessagingPlatforms']>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

function catalog(profile: string | null, state = 'connected'): MessagingCatalog {
  return {
    profile,
    pendingPairingCount: 2,
    platforms: [
      {
        id: 'feishu',
        name: 'Feishu / Lark',
        enabled: true,
        configured: true,
        state,
        gatewayRunning: state === 'connected',
        errorMessage: state === 'connected' ? null : 'Connection unavailable',
        restartGeneration: state === 'pending_restart' ? '0123456789abcdef' : null,
        fields: [
          {
            key: 'app_secret',
            label: 'App secret',
            description: 'Feishu application secret',
            required: true,
            advanced: false,
            isSet: true,
          },
        ],
      },
    ],
  };
}

function pairingCatalog(profile: string | null) {
  return {
    profile,
    pending:
      profile === 'work'
        ? [
            {
              profile,
              platform: 'feishu',
              requestId: 'a1b2c3d4e5f60718',
              userId: 'work-user',
              userName: 'Bee',
            },
          ]
        : [],
    approved: [],
  };
}

function Probe({
  profile,
  onValue,
}: {
  profile: string | null;
  onValue(value: ReturnType<typeof useOriaCoreMessaging>): void;
}) {
  const controller = useOriaCoreMessaging(profile);
  onValue(controller);
  return null;
}

let renderer: RenderedTree | null = null;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  vi.unstubAllGlobals();
});

describe('useOriaCoreMessaging', () => {
  it('collects install credentials once and enables the channel through the shared mutation', async () => {
    const updateMessagingPlatform = vi.fn(async () => ({
      ok: true,
      profile: 'work',
      platformId: 'feishu',
    }));
    const listMessagingPlatforms = vi.fn(async ({ profile }) => catalog(profile));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms,
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          updateMessagingPlatform,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });
    let secret = 'install-secret';
    const submission = {
      take: vi.fn(() => ({
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: { app_id: 'unsaved-id', app_secret: secret },
        clearFields: [],
      })),
      clear: vi.fn(() => {
        secret = '';
      }),
    };
    await act(async () => expect(await latest.installAndConnect(submission)).toBe(true));
    expect(submission.take).toHaveBeenCalledOnce();
    expect(submission.clear).toHaveBeenCalledOnce();
    expect(secret).toBe('');
    expect(updateMessagingPlatform).toHaveBeenCalledWith({
      profile: 'work',
      platformId: 'feishu',
      enabled: true,
      installDependencies: true,
      fields: { app_id: 'unsaved-id', app_secret: 'install-secret' },
      clearFields: [],
    });
    expect(listMessagingPlatforms).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(latest)).not.toContain('install-secret');
  });

  it.each(['replacement', 'unmount'] as const)(
    'fences a late SDK install after %s and clears its plaintext',
    async (kind) => {
      const pending = deferred<{ ok: true; profile: string; platformId: string }>();
      const listMessagingPlatforms = vi.fn(async ({ profile }) => catalog(profile));
      vi.stubGlobal('window', {
        electronAPI: {
          oriaCore: {
            listMessagingPlatforms,
            listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
            updateMessagingPlatform: vi.fn(() => pending.promise),
          },
        },
      });
      let latest!: ReturnType<typeof useOriaCoreMessaging>;
      await act(async () => {
        renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
      });
      let secret = 'late-install-secret';
      let result!: Promise<boolean>;
      act(() => {
        result = latest.installAndConnect({
          take: () => ({
            profile: 'work',
            platformId: 'feishu',
            enabled: null,
            fields: { app_secret: secret },
            clearFields: [],
          }),
          clear: () => {
            secret = '';
          },
        });
      });
      expect(latest.mutating).toBe(true);
      await act(async () => {
        if (kind === 'replacement')
          renderer!.update(<Probe profile="research" onValue={(value) => (latest = value)} />);
        else {
          renderer!.unmount();
          renderer = null;
        }
      });
      await act(async () => {
        pending.resolve({ ok: true, profile: 'work', platformId: 'feishu' });
        expect(await result).toBe(false);
      });
      expect(secret).toBe('');
      expect(
        listMessagingPlatforms.mock.calls.filter(([input]) => input.profile === 'work')
      ).toHaveLength(1);
      if (kind === 'replacement') {
        expect(latest.catalog?.profile).toBe('research');
        expect(latest.mutating).toBe(false);
        expect(latest.mutationError).toBeNull();
      }
    }
  );

  it('rejects an obsolete install callback before collecting credentials or dispatching IPC', async () => {
    const updateMessagingPlatform = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms: vi.fn(async ({ profile }) => catalog(profile)),
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          updateMessagingPlatform,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });
    const obsoleteInstall = latest.installAndConnect;
    await act(async () => {
      renderer!.update(<Probe profile="research" onValue={(value) => (latest = value)} />);
    });
    const submission = {
      take: vi.fn(() => ({
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: { app_secret: 'obsolete-install-secret' },
        clearFields: [],
      })),
      clear: vi.fn(),
    };
    await act(async () => expect(await obsoleteInstall(submission)).toBe(false));
    expect(submission.take).not.toHaveBeenCalled();
    expect(submission.clear).toHaveBeenCalledOnce();
    expect(updateMessagingPlatform).not.toHaveBeenCalled();
    expect(latest.profile).toBe('research');
    expect(latest.mutationError).toBeNull();
  });

  it('reserves SDK installation for the explicit install action', async () => {
    const updateMessagingPlatform = vi.fn(async () => ({
      ok: true,
      profile: 'work',
      platformId: 'feishu',
    }));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms: vi.fn(async ({ profile }) => catalog(profile)),
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          updateMessagingPlatform,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });
    await act(async () =>
      expect(
        await latest.updatePlatform({
          take: () => ({
            profile: 'work',
            platformId: 'feishu',
            enabled: null,
            fields: {},
            clearFields: [],
            installDependencies: true,
          }),
          clear: vi.fn(),
        })
      ).toBe(true)
    );
    expect(updateMessagingPlatform).toHaveBeenCalledWith({
      profile: 'work',
      platformId: 'feishu',
      enabled: null,
      fields: {},
      clearFields: [],
    });
  });

  it('retains the last valid catalog as stale when a same-Profile refresh fails', async () => {
    const listMessagingPlatforms = vi
      .fn<ElectronAPI['oriaCore']['listMessagingPlatforms']>()
      .mockResolvedValueOnce(catalog('work'))
      .mockRejectedValueOnce(new Error('channels offline'));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms,
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
        },
      },
    });

    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });
    const accepted = latest.catalog;
    await act(async () => {
      expect(await latest.refresh()).toBe(false);
    });

    expect(latest.catalog).toBe(accepted);
    expect(latest.error).toBe('channels offline');
    expect(latest.stale).toBe(true);
  });

  it('clears replaced Profile data and discards the older generation result', async () => {
    const work = deferred<MessagingCatalog>();
    const research = deferred<MessagingCatalog>();
    const listMessagingPlatforms = vi
      .fn<ElectronAPI['oriaCore']['listMessagingPlatforms']>()
      .mockImplementation(({ profile }) => (profile === 'work' ? work.promise : research.promise));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms,
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
        },
      },
    });

    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
      await Promise.resolve();
    });
    await act(async () => {
      renderer!.update(<Probe profile="research" onValue={(value) => (latest = value)} />);
      await Promise.resolve();
    });
    expect(latest.profile).toBe('research');
    expect(latest.catalog).toBeNull();

    await act(async () => research.resolve(catalog('research', 'gateway_stopped')));
    expect(latest.catalog?.profile).toBe('research');

    await act(async () => work.resolve(catalog('work')));
    expect(latest.catalog?.profile).toBe('research');
    expect(latest.error).toBeNull();
  });

  it('never exposes the previous Agent catalog during the replacement render', async () => {
    const research = deferred<MessagingCatalog>();
    const listMessagingPlatforms = vi
      .fn<ElectronAPI['oriaCore']['listMessagingPlatforms']>()
      .mockResolvedValueOnce(catalog('work'))
      .mockImplementationOnce(() => research.promise);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms,
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
        },
      },
    });

    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });
    expect(latest.catalog?.profile).toBe('work');

    const replacementRenders: Array<string | null | undefined> = [];
    await act(async () => {
      renderer!.update(
        <Probe
          profile="research"
          onValue={(value) => {
            latest = value;
            replacementRenders.push(value.catalog?.profile);
          }}
        />
      );
    });

    expect(replacementRenders[0]).toBeUndefined();
    expect(latest.catalog).toBeNull();
  });

  it('clears imperative secret submissions on success, failure, and validation throw', async () => {
    const updateMessagingPlatform = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, profile: 'work', platformId: 'feishu' })
      .mockRejectedValueOnce(new Error('save failed'));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms: vi.fn(async ({ profile }) => catalog(profile)),
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          updateMessagingPlatform,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });

    const first = { current: 'first-feishu-secret-sentinel' };
    const firstSubmission = {
      take: () => ({
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: { app_secret: first.current },
        clearFields: [],
      }),
      clear: vi.fn(() => {
        first.current = '';
      }),
    };
    await act(async () => expect(await latest.updatePlatform(firstSubmission)).toBe(true));
    expect(first.current).toBe('');
    expect(firstSubmission.clear).toHaveBeenCalledOnce();

    const second = { current: 'second-feishu-secret-sentinel' };
    const secondSubmission = {
      take: () => ({
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: { app_secret: second.current },
        clearFields: [],
      }),
      clear: vi.fn(() => {
        second.current = '';
      }),
    };
    await act(async () => expect(await latest.updatePlatform(secondSubmission)).toBe(false));
    expect(second.current).toBe('');
    expect(secondSubmission.clear).toHaveBeenCalledOnce();
    expect(latest.mutationError).toBe('Could not update Agent channel.');

    const invalid = { current: 'invalid-feishu-secret-sentinel' };
    const invalidSubmission = {
      take: () => {
        throw new Error('invalid submission');
      },
      clear: vi.fn(() => {
        invalid.current = '';
      }),
    };
    await act(async () => expect(await latest.updatePlatform(invalidSubmission)).toBe(false));
    expect(invalid.current).toBe('');
    expect(invalidSubmission.clear).toHaveBeenCalledOnce();
    expect(updateMessagingPlatform).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(latest)).not.toContain('feishu-secret-sentinel');
  });

  it('keeps an accepted mutation separate from a failed authoritative refresh', async () => {
    const accepted = catalog('work');
    const listMessagingPlatforms = vi
      .fn()
      .mockResolvedValueOnce(accepted)
      .mockRejectedValueOnce(new Error('refresh unavailable'));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms,
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          updateMessagingPlatform: vi.fn(async () => ({
            ok: true,
            profile: 'work',
            platformId: 'feishu',
          })),
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });

    const submission = {
      take: () => ({
        profile: 'work',
        platformId: 'feishu',
        enabled: false,
        fields: {},
        clearFields: [],
      }),
      clear: vi.fn(),
    };
    await act(async () => expect(await latest.updatePlatform(submission)).toBe(true));

    expect(latest.catalog).toBe(accepted);
    expect(latest.error).toBe('refresh unavailable');
    expect(latest.stale).toBe(true);
    expect(latest.mutationError).toBeNull();
    expect(submission.clear).toHaveBeenCalledOnce();
  });

  it('restarts only the exact pending generation and accepts fresh catalog truth', async () => {
    const pending = catalog('work', 'pending_restart');
    const connected = catalog('work', 'connected');
    const listMessagingPlatforms = vi
      .fn()
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(connected);
    const restartMessagingPlatform = vi.fn(async () => ({
      ok: true as const,
      profile: 'work',
      platformId: 'feishu',
      generation: '0123456789abcdef',
    }));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms,
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          restartMessagingPlatform,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });

    await act(async () =>
      expect(await latest.restartPlatform('feishu', '0123456789abcdef')).toBe(true)
    );

    expect(restartMessagingPlatform).toHaveBeenCalledWith({
      profile: 'work',
      platformId: 'feishu',
      generation: '0123456789abcdef',
    });
    expect(latest.catalog?.platforms[0]?.state).toBe('connected');
    expect(latest.catalog?.platforms[0]?.restartGeneration).toBeNull();
  });

  it('rejects an update completion when the Agent changes during its post-ack refresh', async () => {
    const staleWorkRefresh = deferred<MessagingCatalog>();
    let workCatalogCalls = 0;
    const listMessagingPlatforms = vi.fn(({ profile }: { profile: string | null }) => {
      if (profile !== 'work') return Promise.resolve(catalog(profile));
      workCatalogCalls += 1;
      return workCatalogCalls === 1 ? Promise.resolve(catalog('work')) : staleWorkRefresh.promise;
    });
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms,
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          updateMessagingPlatform: vi.fn(async () => ({
            ok: true,
            profile: 'work',
            platformId: 'feishu',
          })),
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });
    const submission = {
      take: () => ({
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: { app_secret: 'post-ack-work-secret-sentinel' },
        clearFields: [],
      }),
      clear: vi.fn(),
    };

    let updateResult!: Promise<boolean>;
    act(() => {
      updateResult = latest.updatePlatform(submission);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(workCatalogCalls).toBe(2);
    await act(async () => {
      renderer!.update(<Probe profile="research" onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      staleWorkRefresh.resolve(catalog('work'));
      expect(await updateResult).toBe(false);
    });

    expect(submission.clear).toHaveBeenCalledOnce();
    expect(latest.profile).toBe('research');
    expect(latest.catalog?.profile).toBe('research');
    expect(latest.mutationError).toBeNull();
  });

  it('rejects an approval completion when unmounted during its post-ack refresh', async () => {
    const staleWorkRefresh = deferred<MessagingCatalog>();
    let workCatalogCalls = 0;
    const listMessagingPlatforms = vi.fn(({ profile }: { profile: string | null }) => {
      workCatalogCalls += 1;
      return workCatalogCalls === 1 ? Promise.resolve(catalog(profile)) : staleWorkRefresh.promise;
    });
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms,
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          approveMessagingPairing: vi.fn(async (request) => ({
            ok: true,
            profile: request.profile,
            platform: request.platform,
            requestId: request.requestId,
            userId: request.userId,
          })),
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });
    const request = latest.pairings!.pending[0]!;

    let approvalResult!: Promise<boolean>;
    act(() => {
      approvalResult = latest.approvePairing(request);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(workCatalogCalls).toBe(2);
    act(() => {
      renderer!.unmount();
      renderer = null;
    });
    await act(async () => {
      staleWorkRefresh.resolve(catalog('work'));
      expect(await approvalResult).toBe(false);
    });
  });

  it('clears late secret submissions after Agent replacement and unmount', async () => {
    const workUpdate = deferred<{ ok: true; profile: string | null; platformId: string }>();
    const researchUpdate = deferred<{ ok: true; profile: string | null; platformId: string }>();
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms: vi.fn(async ({ profile }) => catalog(profile)),
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          updateMessagingPlatform: vi
            .fn()
            .mockImplementationOnce(() => workUpdate.promise)
            .mockImplementationOnce(() => researchUpdate.promise),
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });

    const workSecret = { current: 'stale-work-secret-sentinel' };
    let staleResult!: Promise<boolean>;
    act(() => {
      staleResult = latest.updatePlatform({
        take: () => ({
          profile: 'work',
          platformId: 'feishu',
          enabled: null,
          fields: { app_secret: workSecret.current },
          clearFields: [],
        }),
        clear: () => {
          workSecret.current = '';
        },
      });
    });
    await act(async () => {
      renderer!.update(<Probe profile="research" onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      workUpdate.resolve({ ok: true, profile: 'work', platformId: 'feishu' });
      expect(await staleResult).toBe(false);
    });
    expect(workSecret.current).toBe('');
    expect(latest.profile).toBe('research');
    expect(latest.mutationError).toBeNull();

    const researchSecret = { current: 'unmounted-research-secret-sentinel' };
    let unmountedResult!: Promise<boolean>;
    act(() => {
      unmountedResult = latest.updatePlatform({
        take: () => ({
          profile: 'research',
          platformId: 'feishu',
          enabled: null,
          fields: { app_secret: researchSecret.current },
          clearFields: [],
        }),
        clear: () => {
          researchSecret.current = '';
        },
      });
      renderer!.unmount();
      renderer = null;
    });
    await act(async () => {
      researchUpdate.resolve({ ok: true, profile: 'research', platformId: 'feishu' });
      expect(await unmountedResult).toBe(false);
    });
    expect(researchSecret.current).toBe('');
  });

  it('retains the exact pairing request on failure and rejects late approval after Agent replacement', async () => {
    const approval = deferred<{
      ok: true;
      profile: string | null;
      platform: string;
      requestId: string;
      userId: string;
    }>();
    const approveMessagingPairing = vi
      .fn()
      .mockRejectedValueOnce(new Error('approval failed'))
      .mockImplementationOnce(() => approval.promise);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listMessagingPlatforms: vi.fn(async ({ profile }) => catalog(profile)),
          listMessagingPairings: vi.fn(async ({ profile }) => pairingCatalog(profile)),
          approveMessagingPairing,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreMessaging>;
    await act(async () => {
      renderer = create(<Probe profile="work" onValue={(value) => (latest = value)} />);
    });
    const request = latest.pairings!.pending[0]!;

    await act(async () => expect(await latest.approvePairing(request)).toBe(false));
    expect(latest.pairings!.pending).toEqual([request]);

    let pendingApproval!: Promise<boolean>;
    act(() => {
      pendingApproval = latest.approvePairing(request);
    });
    await act(async () => {
      renderer!.update(<Probe profile="research" onValue={(value) => (latest = value)} />);
      await Promise.resolve();
    });
    await act(async () => {
      approval.resolve({
        ok: true,
        profile: 'work',
        platform: request.platform,
        requestId: request.requestId,
        userId: request.userId,
      });
      expect(await pendingApproval).toBe(false);
    });

    expect(latest.profile).toBe('research');
    expect(latest.pairings?.profile).toBe('research');
    expect(latest.pairings?.pending).toEqual([]);
    expect(latest.mutationError).toBeNull();
  });
});
