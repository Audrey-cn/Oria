import { describe, expect, it } from 'vitest';
import {
  formatOriaCoreComposerError,
  isOriaCoreLifecycleErrorKind,
  mapOriaCoreComposerError,
} from '../../src/shared/lib/oria-core/composer-errors';

const wrap = (channel: string, inner: string) =>
  `Error invoking remote method '${channel}': Error: ${inner}`;

describe('mapOriaCoreComposerError — structured codes', () => {
  it('prefers a structured code/kind over the message text', () => {
    expect(mapOriaCoreComposerError({ code: 'queue-read-failed' })).toMatchObject({
      kind: 'queueReadFailed',
      messageKey: 'oriaCore.composer.error.queueReadFailed',
    });
    expect(mapOriaCoreComposerError({ kind: 'starting' })).toMatchObject({ kind: 'starting' });
    expect(mapOriaCoreComposerError({ code: 'sessionUnavailable' })).toMatchObject({
      kind: 'sessionUnavailable',
    });
  });

  it('falls through to the string mapper for unrecognized codes', () => {
    const view = mapOriaCoreComposerError({
      code: 'teapot',
      message: wrap('oria-engine:send-message', 'Hermes Gateway stopped'),
    });
    expect(view).toMatchObject({ kind: 'stopped' });
  });
});

describe('mapOriaCoreComposerError — wrapped IPC strings', () => {
  it.each(['Oria Engine', 'Hermes Gateway'])(
    'maps %s not-ready states to lifecycle kinds',
    (name) => {
      const table: Array<[string, string]> = [
        ['starting', 'starting'],
        ['restarting', 'starting'],
        ['stopped', 'stopped'],
        ['stopping', 'stopped'],
        ['crashed', 'crashed'],
        ['invalid', 'invalid'],
        ['warming', 'unavailable'],
      ];
      for (const [state, kind] of table) {
        const view = mapOriaCoreComposerError(
          wrap('oria-engine:send-message', `${name} is not ready (${state})`)
        );
        expect(view, `state=${state}`).toMatchObject({
          kind,
          messageKey: `oriaCore.composer.error.${kind}`,
          rawMessage: null,
        });
      }
    }
  );

  it('maps wrapped stopped/invalid sentinels without a state suffix', () => {
    for (const name of ['Oria Engine', 'Hermes Gateway']) {
      expect(
        mapOriaCoreComposerError(wrap('oria-engine:send-message', `${name} stopped`))
      ).toMatchObject({ kind: 'stopped' });
    }
    expect(
      mapOriaCoreComposerError(
        wrap('oria-engine:send-message', 'Hermes runtime is invalid: core files missing')
      )
    ).toMatchObject({ kind: 'invalid' });
  });

  it('maps wrapped queue reads and unknown channels to friendly kinds, never raw', () => {
    expect(
      mapOriaCoreComposerError(wrap('oria-engine:list-turn-queue', 'connection lost'))
    ).toMatchObject({ kind: 'queueReadFailed', rawMessage: null });
    expect(mapOriaCoreComposerError(wrap('oria-engine:push-turn', 'boom'))).toMatchObject({
      kind: 'unknown',
      rawMessage: null,
    });
  });

  it('maps bare wrappers with no trailing payload (no colon) instead of leaking them', () => {
    expect(
      mapOriaCoreComposerError("Error invoking remote method 'oria-engine:list-turn-queue'")
    ).toMatchObject({
      kind: 'queueReadFailed',
      messageKey: 'oriaCore.composer.error.queueReadFailed',
    });
    const view = mapOriaCoreComposerError(
      "Error invoking remote method 'oria-engine:send-message'"
    );
    expect(view.kind).toBe('unknown');
    expect(view.rawMessage).toBeNull();
    expect(view.messageKey).toBe('oriaCore.composer.error.unknown');
  });

  it('maps session/ownership failures to sessionUnavailable', () => {
    const cases = [
      wrap('oria-engine:send-message', 'Renderer 3 does not own Hermes session abc'),
      wrap('oria-engine:send-message', 'no registered owner for the active session'),
      wrap('oria-engine:send-message', 'session cleanup failed during activation'),
    ];
    for (const error of cases) {
      expect(mapOriaCoreComposerError(error), error).toMatchObject({
        kind: 'sessionUnavailable',
        rawMessage: null,
      });
    }
  });

  it('maps the r12 list-profiles starting envelope to the starting lifecycle (R12-D03)', () => {
    const view = mapOriaCoreComposerError(
      wrap('oria-engine:list-profiles', 'Hermes Gateway is not ready (starting)')
    );
    expect(view).toMatchObject({
      kind: 'starting',
      messageKey: 'oriaCore.composer.error.starting',
      rawMessage: null,
    });
  });
});

describe('mapOriaCoreComposerError — authored business failures', () => {
  it('keeps auth denials visible with the Electron wrapper stripped', () => {
    const view = mapOriaCoreComposerError(
      wrap('oria-engine:send-message', 'Renderer 3 is not authorized for Hermes session abc')
    );
    expect(view.kind).toBe('business');
    expect(view.rawMessage).toBe('Renderer 3 is not authorized for Hermes session abc');
  });

  it('keeps revision conflicts visible', () => {
    const view = mapOriaCoreComposerError(
      wrap('oria-engine:send-message', 'revision mismatch: expected 17, got 21')
    );
    expect(view).toMatchObject({
      kind: 'business',
      rawMessage: 'revision mismatch: expected 17, got 21',
    });
  });

  it('passes unwrapped messages through untouched', () => {
    const view = mapOriaCoreComposerError('Model refused the request: content policy');
    expect(view).toMatchObject({
      kind: 'business',
      rawMessage: 'Model refused the request: content policy',
    });
  });

  it('accepts Error instances like strings', () => {
    const view = mapOriaCoreComposerError(
      new Error(wrap('oria-engine:send-message', 'Hermes Gateway is not ready (stopped)'))
    );
    expect(view.kind).toBe('stopped');
  });
});

describe('isOriaCoreLifecycleErrorKind', () => {
  it('is true only for gateway lifecycle kinds', () => {
    for (const kind of ['starting', 'stopped', 'unavailable', 'invalid', 'crashed'] as const) {
      expect(isOriaCoreLifecycleErrorKind(kind), kind).toBe(true);
    }
    expect(isOriaCoreLifecycleErrorKind('queueReadFailed')).toBe(false);
    expect(isOriaCoreLifecycleErrorKind('sessionUnavailable')).toBe(false);
    expect(isOriaCoreLifecycleErrorKind('modelCatalog')).toBe(false);
    expect(isOriaCoreLifecycleErrorKind('unknown')).toBe(false);
    expect(isOriaCoreLifecycleErrorKind('business')).toBe(false);
  });
});

describe('mapOriaCoreComposerError — RPC refusals', () => {
  const channel = 'oria-engine:activate-session';
  const encodings = [
    (text: string) => text,
    (text: string) => `OriaCoreJsonRpcError: ${text}`,
    (text: string) => wrap(channel, `OriaCoreJsonRpcError: ${text}`),
    (text: string) => `Error occurred in handler for '${channel}': Error: ${text}`,
  ];

  it.each([
    ['not_found', 'sessionUnavailable'],
    ['admission_conflict', 'sessionUnavailable'],
    ['storage_unavailable', 'sessionUnavailable'],
    ['profile_mismatch', 'sessionUnavailable'],
    ['stale_epoch', 'sessionUnavailable'],
    ['stale_generation', 'sessionUnavailable'],
    ['runtime_draining', 'unavailable'],
    ['runtime_retired', 'unavailable'],
    ['runtime_coordination_required', 'unavailable'],
  ])('classifies %s as %s across RPC representations', (code, kind) => {
    for (const input of [{ code }, ...encodings.map((encode) => encode(code))]) {
      expect(mapOriaCoreComposerError(input)).toEqual({
        kind,
        messageKey: `oriaCore.composer.error.${kind}`,
        rawMessage: null,
      });
    }
  });

  it('recognizes session-not-found prose through all envelopes', () => {
    for (const encode of encodings) {
      expect(mapOriaCoreComposerError(encode('Session not found: abc'))).toMatchObject({
        kind: 'sessionUnavailable',
        rawMessage: null,
      });
    }
  });

  it.each([
    'permission_denied',
    'invalid_params',
    'internal_error',
    'queue_full',
    'session_busy',
    'session_read_only',
    'launch_credentials_unavailable',
    'new_unauthorized_conflict',
    'New_RPC_v2',
  ])('uses friendly unknown for %s', (code) => {
    for (const encode of encodings) {
      expect(mapOriaCoreComposerError(encode(code))).toEqual({
        kind: 'unknown',
        messageKey: 'oriaCore.composer.error.unknown',
        rawMessage: null,
      });
    }
  });
});

describe('mapOriaCoreComposerError — model catalog and unmapped runtime internals', () => {
  it('maps missing-identity catalog errors to friendly copy without a raw message', () => {
    const view = mapOriaCoreComposerError(
      'Oria Core model catalog current identity is missing from the catalog'
    );
    expect(view).toMatchObject({
      kind: 'modelCatalog',
      messageKey: 'oriaCore.composer.error.modelCatalog',
      rawMessage: null,
    });
  });

  it('maps invalid catalog authority (wrapped or unwrapped) to the same friendly kind', () => {
    const bare = mapOriaCoreComposerError('Oria Core returned an invalid model catalog authority');
    const wrapped = mapOriaCoreComposerError(
      wrap(
        'oria-engine:list-model-options',
        'Oria Core returned an invalid model catalog authority'
      )
    );
    expect(bare).toMatchObject({
      kind: 'modelCatalog',
      messageKey: 'oriaCore.composer.error.modelCatalog',
      rawMessage: null,
    });
    expect(wrapped).toMatchObject({
      kind: 'modelCatalog',
      messageKey: 'oriaCore.composer.error.modelCatalog',
      rawMessage: null,
    });
  });

  it('maps unmapped hermes-runtime internals to unknown without leaking the wrapper', () => {
    const view = mapOriaCoreComposerError(
      wrap('oria-engine:list-model-options', 'unexpected protocol digest')
    );
    expect(view).toMatchObject({
      kind: 'modelCatalog',
      messageKey: 'oriaCore.composer.error.modelCatalog',
      rawMessage: null,
    });
    const other = mapOriaCoreComposerError(
      "Error invoking remote method 'oria-engine:inspect-runtime': Error: internal digest"
    );
    expect(other).toMatchObject({
      kind: 'unknown',
      messageKey: 'oriaCore.composer.error.unknown',
      rawMessage: null,
    });
  });
});

describe('mapOriaCoreComposerError — internal error-class prefixes (R11-D07)', () => {
  it('strips OriaCoreJsonRpcError from authored business failures, keeping the text', () => {
    const view = mapOriaCoreComposerError(
      wrap(
        'oria-engine:send-message',
        'OriaCoreJsonRpcError: Revision conflict while saving the turn: the session moved on with 4 newer revisions'
      )
    );
    expect(view).toMatchObject({
      kind: 'business',
      rawMessage:
        'Revision conflict while saving the turn: the session moved on with 4 newer revisions',
    });
  });

  it('strips class-name prefixes from unwrapped failures too', () => {
    const view = mapOriaCoreComposerError(
      'OriaCoreJsonRpcError: Model refused the request: content policy'
    );
    expect(view).toMatchObject({
      kind: 'business',
      rawMessage: 'Model refused the request: content policy',
    });
  });

  it('loops away stacked Error/class prefixes without eating authored text', () => {
    const view = mapOriaCoreComposerError(
      'Error: OriaCoreJsonRpcError: quota exceeded for the day'
    );
    expect(view).toMatchObject({
      kind: 'business',
      rawMessage: 'quota exceeded for the day',
    });
    const intact = mapOriaCoreComposerError('Model refused the request: content policy');
    expect(intact).toMatchObject({
      kind: 'business',
      rawMessage: 'Model refused the request: content policy',
    });
  });
});

describe('mapOriaCoreComposerError — Node handler envelope (Codex P2 nit)', () => {
  const handlerWrap = (channel: string, inner: string) =>
    `Error occurred in handler for '${channel}': Error: ${inner}`;

  it('keeps authored business failures from the handler envelope, stripped', () => {
    const view = mapOriaCoreComposerError(
      handlerWrap(
        'oria-engine:send-message',
        'OriaCoreJsonRpcError: revision mismatch: expected 17, got 21'
      )
    );
    expect(view).toMatchObject({
      kind: 'business',
      rawMessage: 'revision mismatch: expected 17, got 21',
    });
  });

  it('maps unmapped handler payloads to friendly unknown, never the envelope', () => {
    const view = mapOriaCoreComposerError(
      handlerWrap('oria-engine:inspect-runtime', 'internal digest')
    );
    expect(view).toMatchObject({
      kind: 'unknown',
      messageKey: 'oriaCore.composer.error.unknown',
      rawMessage: null,
    });
  });

  it('maps handler-envelope queue reads to queueReadFailed', () => {
    const view = mapOriaCoreComposerError(
      handlerWrap('oria-engine:list-turn-queue', 'connection lost')
    );
    expect(view).toMatchObject({ kind: 'queueReadFailed', rawMessage: null });
  });

  it('leaves non-Hermes handler envelopes as authored business copy', () => {
    const input = handlerWrap('workspace:open-file', 'File no longer exists.');
    const view = mapOriaCoreComposerError(input);
    expect(view).toMatchObject({
      kind: 'business',
      rawMessage: input,
      messageKey: null,
    });
  });
});

describe('mapOriaCoreComposerError — wrapped policy text and nested envelopes (R12-D01/D02)', () => {
  const handlerWrap = (channel: string, inner: string) =>
    `Error occurred in handler for '${channel}': Error: ${inner}`;

  it('keeps authored content-policy text through an invoke envelope (R12-D01)', () => {
    const view = mapOriaCoreComposerError(
      wrap('oria-engine:send-message', 'Model refused the request: content policy')
    );
    expect(view).toMatchObject({
      kind: 'business',
      messageKey: null,
      rawMessage: 'Model refused the request: content policy',
    });
  });

  it('keeps authored content-policy text through a handler envelope (R12-D01)', () => {
    const view = mapOriaCoreComposerError(
      handlerWrap('oria-engine:send-message', 'Model refused the request: content policy')
    );
    expect(view).toMatchObject({
      kind: 'business',
      messageKey: null,
      rawMessage: 'Model refused the request: content policy',
    });
  });

  it('keeps authored content-policy text through nested invoke+handler envelopes (R12-D01)', () => {
    const nested = wrap(
      'oria-engine:send-message',
      handlerWrap(
        'oria-engine:send-message',
        'OriaCoreJsonRpcError: Model refused the request: content policy'
      )
    );
    const view = mapOriaCoreComposerError(nested);
    expect(view).toMatchObject({
      kind: 'business',
      messageKey: null,
      rawMessage: 'Model refused the request: content policy',
    });
  });

  it('still maps wrapped internals to friendly kinds, never authored passthrough (R12-D01 negative)', () => {
    const cases: Array<[unknown, string[]]> = [
      [wrap('oria-engine:inspect-runtime', 'internal digest'), ['unknown']],
      [handlerWrap('oria-engine:inspect-runtime', 'unexpected protocol digest'), ['unknown']],
      [
        wrap(
          'oria-engine:list-model-options',
          'Oria Core returned an invalid model catalog authority'
        ),
        ['modelCatalog'],
      ],
      ['Oria Core returned an invalid protocol response', ['unknown']],
      ["Error invoking remote method 'oria-engine:send-message'", ['unknown']],
    ];
    for (const [input, allowed] of cases) {
      const view = mapOriaCoreComposerError(input);
      expect(view.rawMessage, String(input)).toBeNull();
      expect(allowed, String(input)).toContain(view.kind);
    }
  });

  it('peels nested invoke+handler envelopes down to the authored authorization text (R12-D02)', () => {
    const nested = wrap(
      'oria-engine:send-message',
      handlerWrap(
        'oria-engine:send-message',
        'OriaCoreJsonRpcError: Renderer 3 is not authorized for Hermes session abc'
      )
    );
    const view = mapOriaCoreComposerError(nested);
    expect(view).toMatchObject({
      kind: 'business',
      messageKey: null,
      rawMessage: 'Renderer 3 is not authorized for Hermes session abc',
    });
  });

  it('peels nested invoke+handler envelopes down to the authored revision text (R12-D02)', () => {
    const nested = wrap(
      'oria-engine:send-message',
      handlerWrap(
        'oria-engine:send-message',
        'OriaCoreJsonRpcError: Revision conflict while saving the turn: the session moved on with 4 newer revisions'
      )
    );
    const view = mapOriaCoreComposerError(nested);
    expect(view).toMatchObject({
      kind: 'business',
      messageKey: null,
      rawMessage:
        'Revision conflict while saving the turn: the session moved on with 4 newer revisions',
    });
    expect(view.rawMessage).not.toContain('Error occurred in handler');
    expect(view.rawMessage).not.toContain('OriaCoreJsonRpcError');
  });

  it('caps pathological envelope nesting without looping or leaking (R12-D02)', () => {
    let nested = 'Model refused the request: content policy';
    for (let depth = 0; depth < 20; depth += 1) {
      nested = wrap('oria-engine:send-message', nested);
    }
    // Past the peel cap the leftover counts as an unmapped internal: friendly
    // unknown, never a partially peeled envelope or a wrapped rawMessage.
    expect(mapOriaCoreComposerError(nested)).toMatchObject({
      kind: 'unknown',
      messageKey: 'oriaCore.composer.error.unknown',
      rawMessage: null,
    });
  });

  it('still resolves authored text when the nest ends exactly at the peel cap (R12-D02)', () => {
    let nested = 'Model refused the request: content policy';
    for (let depth = 0; depth < 8; depth += 1) {
      nested = wrap('oria-engine:send-message', nested);
    }
    expect(mapOriaCoreComposerError(nested)).toMatchObject({
      kind: 'business',
      rawMessage: 'Model refused the request: content policy',
    });
  });

  it('does not peel envelope-shaped examples inside a wrapped authored conflict (Codex P2)', () => {
    const authored =
      "Revision conflict while saving. Diagnostic example: Error occurred in handler for 'oria-engine:send-message': Error: old payload";
    const view = mapOriaCoreComposerError(wrap('oria-engine:send-message', authored));
    expect(view).toMatchObject({
      kind: 'business',
      messageKey: null,
      rawMessage: authored,
    });
  });

  it('does not peel an embedded invoke example inside authored business text (Codex P2)', () => {
    const authored =
      "Revision conflict while saving. Diagnostic example: Error invoking remote method 'oria-engine:send-message': Error: old payload";
    const view = mapOriaCoreComposerError(wrap('oria-engine:send-message', authored));
    expect(view).toMatchObject({
      kind: 'business',
      messageKey: null,
      rawMessage: authored,
    });
  });

  it('leaves a non-Hermes handler envelope with an embedded Hermes example as authored copy (Codex P2)', () => {
    const authored =
      "Revision conflict while saving. Diagnostic example: Error occurred in handler for 'oria-engine:send-message': Error: old payload";
    const input = "Error occurred in handler for 'workspace:open-file': Error: " + authored;
    const view = mapOriaCoreComposerError(input);
    expect(view).toMatchObject({
      kind: 'business',
      messageKey: null,
      rawMessage: input,
    });
    expect(view.rawMessage).not.toBe('old payload');
  });

  it('still peels a genuine nested handler after a leading class-name prefix (Codex P2)', () => {
    const nested = wrap(
      'oria-engine:send-message',
      'OriaCoreJsonRpcError: ' +
        handlerWrap(
          'oria-engine:send-message',
          'OriaCoreJsonRpcError: Revision conflict while saving the turn: the session moved on with 4 newer revisions'
        )
    );
    expect(mapOriaCoreComposerError(nested)).toMatchObject({
      kind: 'business',
      rawMessage:
        'Revision conflict while saving the turn: the session moved on with 4 newer revisions',
    });
  });
});

describe('local gateway transport and operation feedback', () => {
  it.each([
    'Oria Engine WebSocket closed (code 1006): startup trace /private/file',
    'Oria Core JSON-RPC client is closed: Gateway socket is closed',
    'Gateway socket is closed',
    'ORIA_CORE_TRANSPORT_CLOSED',
  ])(
    'does not mistake connection loss for a process crash or an unknown failure (%s)',
    (reason) => {
      const envelope = wrap('oria-engine:list-sessions', reason);
      expect(mapOriaCoreComposerError(envelope).kind).toBe('connectionLost');
      expect(mapOriaCoreComposerError({ code: 'ORIA_CORE_TRANSPORT_CLOSED' }).kind).toBe(
        'connectionLost'
      );
      expect(formatOriaCoreComposerError(envelope, 'zh')).toMatch(/本地服务.*连接.*中断/);
      expect(formatOriaCoreComposerError(envelope, 'en')).not.toMatch(
        /1006|private|WebSocket|something went wrong/i
      );
    }
  );
  it('distinguishes a slow RPC from a provider timeout or quoted content', () => {
    const slow = wrap(
      'oria-engine:list-sessions',
      'OriaCoreRpcTimeoutError: Oria Core JSON-RPC request session.list timed out after 60000ms'
    );
    expect(mapOriaCoreComposerError(slow).kind).toBe('requestTimeout');
    expect(formatOriaCoreComposerError(slow, 'zh')).toContain('响应较慢');
    expect(mapOriaCoreComposerError('provider timed out').kind).toBe('business');
    expect(mapOriaCoreComposerError('Document Oria Engine WebSocket closed (code 1006)').kind).toBe(
      'business'
    );
  });
});

describe('desktop IPC failures for startup and session reads', () => {
  it.each([
    ['ERR_IPC_CHANNEL_CLOSED', 'connectionLost'],
    ['ECONNRESET', 'connectionLost'],
    ['EPIPE', 'connectionLost'],
    ['ETIMEDOUT', 'requestTimeout'],
    ['WebSocket closed (1006)', 'connectionLost'],
    ["No handler registered for 'oria-engine:list-sessions'", 'starting'],
  ])('recognizes an exact native transport failure without leaking it (%s)', (reason, kind) => {
    expect(mapOriaCoreComposerError(wrap('oria-engine:list-sessions', reason)).kind).toBe(kind);
    expect(mapOriaCoreComposerError(new Error(reason)).kind).toBe(kind);
    expect(formatOriaCoreComposerError(reason, 'zh')).not.toContain(reason);
  });
  it('keeps a diagnostic quoted in a provider or permission error out of transport recovery', () => {
    expect(mapOriaCoreComposerError('Permission denied for ERR_IPC_CHANNEL_CLOSED').kind).toBe(
      'business'
    );
    expect(mapOriaCoreComposerError('Provider failed with ETIMEDOUT').kind).toBe('business');
    expect(mapOriaCoreComposerError({ code: 'ERR_IPC_CHANNEL_CLOSED' }).kind).toBe(
      'connectionLost'
    );
  });
});
