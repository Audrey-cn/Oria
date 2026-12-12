import { describe, expect, it } from 'vitest';

import {
  formatOriaCoreComposerError,
  mapOriaCoreComposerError,
} from '../../src/shared/lib/oria-core/composer-errors';

const POLICY = 'Model refused the request: content policy';
const AUTH = 'Renderer 3 is not authorized for Hermes session abc';
const REVISION =
  'Revision conflict while saving the turn: the session moved on with 4 newer revisions';

const invoke = (channel: string, inner: string) =>
  `Error invoking remote method '${channel}': Error: ${inner}`;
const handler = (channel: string, inner: string) =>
  `Error occurred in handler for '${channel}': Error: ${inner}`;
const nested = (channel: string, inner: string) => invoke(channel, handler(channel, inner));

const SEND = 'oria-engine:send-message';

const UNKNOWN = {
  en: 'Something went wrong. Try again or run diagnostics.',
  zh: '操作失败，请重试或运行诊断。',
} as const;
const CATALOG = {
  en: 'The current model is not in the catalog. Choose another model or run diagnostics.',
  zh: '当前模型不在列表中，请另选一个模型或运行诊断。',
} as const;

function display(error: string, language: string): string {
  return formatOriaCoreComposerError(error, language);
}

const LEAKS = [
  'Error invoking remote method',
  'Error occurred in handler',
  'oria-engine:',
  'OriaCoreJsonRpcError:',
];

/**
 * r12 S7 controlled IPC matrix (14 rows = 7 types × en/zh).
 * Reconstructed from r12-evidence/DEFECTS.md and REPORT-APPEND.md
 * (the JSON matrices were not copied to the box).
 */
const S7_CASES: Array<{
  id: string;
  language: 'en' | 'zh';
  input: string;
  expected: string;
  kind: 'business' | 'unknown';
  r12: 'failed' | 'passed';
}> = (['en', 'zh'] as const).flatMap((language) => [
  {
    id: 'content-policy',
    language,
    input: invoke(SEND, POLICY),
    expected: POLICY,
    kind: 'business' as const,
    r12: 'failed' as const,
  },
  {
    id: 'handler-content-policy',
    language,
    input: handler(SEND, POLICY),
    expected: POLICY,
    kind: 'business' as const,
    r12: 'failed' as const,
  },
  {
    id: 'handler-auth',
    language,
    input: nested(SEND, `OriaCoreJsonRpcError: ${AUTH}`),
    expected: AUTH,
    kind: 'business' as const,
    r12: 'failed' as const,
  },
  {
    id: 'handler-revision',
    language,
    input: nested(SEND, `OriaCoreJsonRpcError: ${REVISION}`),
    expected: REVISION,
    kind: 'business' as const,
    r12: 'failed' as const,
  },
  {
    id: 'invoke-auth',
    language,
    input: invoke(SEND, AUTH),
    expected: AUTH,
    kind: 'business' as const,
    r12: 'passed' as const,
  },
  {
    id: 'long-revision',
    language,
    input: invoke(SEND, `OriaCoreJsonRpcError: ${REVISION}`),
    expected: REVISION,
    kind: 'business' as const,
    r12: 'passed' as const,
  },
  {
    id: 'handler-digest',
    language,
    input: handler('oria-engine:inspect-runtime', 'internal digest'),
    expected: UNKNOWN[language],
    kind: 'unknown' as const,
    r12: 'passed' as const,
  },
]);

describe('r12 S7 controlled IPC error-copy matrix (14 cases, en+zh)', () => {
  it('has exactly 14 cases (7 types × en/zh)', () => {
    expect(S7_CASES).toHaveLength(14);
    expect(S7_CASES.filter((row) => row.r12 === 'failed')).toHaveLength(8);
    expect(S7_CASES.filter((row) => row.r12 === 'passed')).toHaveLength(6);
  });

  it.each(S7_CASES)('$id ($language) [r12 $r12]', ({ language, input, expected, kind }) => {
    const view = mapOriaCoreComposerError(input);
    expect(view.kind).toBe(kind);
    if (kind === 'business') {
      expect(view.rawMessage).toBe(expected);
      expect(view.messageKey).toBeNull();
    } else {
      expect(view.rawMessage).toBeNull();
      expect(view.messageKey).toBe('oriaCore.composer.error.unknown');
    }
    const text = display(input, language);
    expect(text).toBe(expected);
    for (const leak of LEAKS) {
      expect(text, `leaked ${leak}`).not.toContain(leak);
    }
    expect(text).not.toContain('internal digest');
  });

  it('R3 / D02-2 / D02-4: long revision has no class prefix in en or zh body or title', () => {
    const input = invoke(SEND, `OriaCoreJsonRpcError: ${REVISION}`);
    for (const language of ['en', 'zh'] as const) {
      const text = display(input, language);
      expect(text).toBe(REVISION);
      expect(text).not.toContain('OriaCoreJsonRpcError:');
      for (const leak of LEAKS) {
        expect(text).not.toContain(leak);
      }
    }
  });

  it('D02-2 / D02-4: catalog failures use friendly en and zh copy, never raw internals', () => {
    const inputs = [
      'Oria Core model catalog current identity is missing from the catalog',
      'Oria Core returned an invalid model catalog authority',
      invoke(
        'oria-engine:list-model-options',
        'Oria Core returned an invalid model catalog authority'
      ),
    ];
    for (const input of inputs) {
      const view = mapOriaCoreComposerError(input);
      expect(view).toMatchObject({
        kind: 'modelCatalog',
        messageKey: 'oriaCore.composer.error.modelCatalog',
        rawMessage: null,
      });
      expect(display(input, 'en')).toBe(CATALOG.en);
      expect(display(input, 'zh')).toBe(CATALOG.zh);
      for (const language of ['en', 'zh'] as const) {
        const text = display(input, language);
        expect(text).not.toContain('Oria Core model catalog');
        expect(text).not.toContain('invalid model catalog authority');
        expect(text).not.toContain('list-model-options');
        for (const leak of LEAKS) {
          expect(text).not.toContain(leak);
        }
      }
    }
  });
});
