import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindDreamModel, generateDreamPair } from '../../electron/modules/memory/dream-pair';
import { providerCircuitBreaker } from '../../electron/modules/provider-registry/circuit-breaker';
import { providerRegistryService } from '../../electron/modules/provider-registry/service';

const pair: Parameters<typeof generateDreamPair>[0] = {
  id: 'one',
  notes: [
    { title: 'Release', category: 'project', summary: 'Publish a signed installer.' },
    { title: 'Report', category: 'preference', summary: 'Show a one-line checksum.' },
  ],
};
const idea = {
  id: pair.id,
  title: 'Verify the installer',
  insight: 'A checksum beside the installer could prevent mismatched downloads.',
  actionPrompt: 'Review the installer checksum before the release.',
  evidence: pair.notes.map(({ summary }) => summary),
};
const json = JSON.stringify([idea]);
const ok = { message: { content: json }, finish_reason: 'stop' };
const thought = { message: { reasoning: 'private' }, finish_reason: 'length' };
const gemini = { content: { parts: [{ text: json }] }, finishReason: 'STOP' };
const error = { code: 403, message: 'private response excerpt' };

async function generate(providerId: string, payload: unknown) {
  const fetchMock = vi.fn(async () => Response.json(payload));
  vi.stubGlobal('fetch', fetchMock);
  const provider = await providerRegistryService.createFromConfig({
    providerId,
    baseUrl: 'https://provider.example/api',
  });
  const generation = bindDreamModel({ mode: 'light-model' }, provider, 'selected');
  const result = await generateDreamPair(pair, 'en', generation, undefined, async () => undefined);
  expect(fetchMock).toHaveBeenCalledOnce();
  return result;
}

describe('Dream publication boundary', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    providerCircuitBreaker.reset();
  });

  it.each([
    ['openai', { choices: [ok], error }],
    ['openrouter', { choices: [{ ...thought, error }] }],
    ['gemini', { candidates: [gemini], error }],
    ['anthropic', { type: 'error', content: [{ type: 'text', text: json }], error }],
    ['ollama', { message: ok.message, error: 'private response excerpt' }],
  ] as const)(
    'rejects an HTTP 200 error from %s even with content or thoughts',
    async (id, payload) => {
      expect(await generate(id, payload)).toMatchObject({ outcome: 'model-call', proposals: 0 });
    }
  );

  it.each([
    ['openrouter', { choices: [{ ...ok, native_finish_reason: 'MAX_TOKENS' }] }, 'truncated'],
    ['openai', { choices: [{ ...ok, finish_reason: null }] }, 'invalid-response'],
    ['openai', { choices: [{ ...ok, finish_reason: ' ' }] }, 'invalid-response'],
    ['openai', { choices: [ok], status: 'incomplete' }, 'invalid-response'],
    [
      'openai',
      { choices: [{ ...ok, message: { ...ok.message, type: 'tool_use' } }] },
      'invalid-response',
    ],
    ['openai', { choices: [{ ...thought, native_finish_reason: 'ERROR' }] }, 'invalid-response'],
    ['openai', { choices: [{ ...ok, index: 1 }] }, 'invalid-response'],
    ['openai', { choices: [{ ...ok, tool_calls: [{}] }] }, 'invalid-response'],
    ['openai', { choices: [{ ...thought, message: 'broken' }] }, 'invalid-response'],
    [
      'gemini',
      { candidates: [{ content: 'broken', finishReason: 'MAX_TOKENS' }] },
      'invalid-response',
    ],
    ['openai', { choices: [thought, ok] }, 'invalid-response'],
    ['openai', { choices: [ok, { message: { refusal: 'no' } }] }, 'blocked'],
    ['openai', { choices: [{ message: { ...ok.message, role: 'user' } }] }, 'invalid-response'],
    ['openai', { choices: [{ ...ok, refusal: 'no' }] }, 'blocked'],
    [
      'openai',
      { choices: [{ message: { content: {}, reasoning: 'private' } }] },
      'invalid-response',
    ],
    [
      'openai',
      { choices: [{ message: { content: [{ type: 'text', text: json }, null] } }] },
      'invalid-response',
    ],
    [
      'openai',
      { choices: [{ message: { content: [{ type: 'text', text: json, reasoning: 'private' }] } }] },
      'invalid-response',
    ],
    ['gemini', { candidates: [gemini, { finishReason: 'SAFETY' }] }, 'blocked'],
    [
      'gemini',
      { candidates: [gemini, { content: { parts: [{ functionCall: {} }] } }] },
      'invalid-response',
    ],
    [
      'gemini',
      { candidates: [{ content: { parts: json }, finishReason: 'STOP' }] },
      'invalid-response',
    ],
    ['gemini', { candidates: [], usageMetadata: { thoughtsTokenCount: 2 } }, 'invalid-response'],
    ['anthropic', { content: [{ type: 'text', text: json }], refusal: 'no' }, 'blocked'],
    ['ollama', { message: ok.message, done: false }, 'invalid-response'],
  ] as const)('does not publish or recover unsafe %s reply %#', async (id, payload, outcome) => {
    expect(await generate(id, payload)).toMatchObject({ outcome, calls: 1, proposals: 0 });
  });

  it.each([
    json.slice(0, -1),
    json.replace('"id":', '"id":"different-pair","id":'),
    json.replace('"evidence":', '"evid\\u0065nce":[],"evidence":'),
    json + ' {',
    JSON.stringify([idea, null]),
    JSON.stringify({ error: { suggestions: [idea] } }),
    JSON.stringify([{ ...idea, refusal: 'no' }]),
    '[{"title": "unfinished}, ' + JSON.stringify(idea) + ']',
    '[' + JSON.stringify({ ...idea, evidence: undefined }),
    '[,]',
  ])('rejects incomplete or ambiguous JSON %# without even an evidence repair', async (content) => {
    expect(await generate('openai', { choices: [{ ...ok, message: { content } }] })).toMatchObject({
      outcome: 'invalid-response',
      proposals: 0,
    });
  });

  it.each([
    json,
    JSON.stringify(idea),
    JSON.stringify({ sparks: [idea] }),
    '```json\n' + json + '\n```',
    '<think>private</think>\n' + json.replace('}]', '},]'),
  ])('retains both ordered quotes from complete JSON %#', async (content) => {
    expect(
      await generate('openai', { choices: [{ ...ok, message: { content } }], error: null })
    ).toMatchObject({ outcome: 'qualified', content: idea, calls: 1 });
  });

  it('leaves intentional abstention alone', async () => {
    expect(
      await generate('openai', { choices: [{ ...ok, message: { content: '[]' } }] })
    ).toMatchObject({ outcome: 'model-empty', calls: 1, proposals: 0 });
  });

  it.each([
    ['openai', { choices: [thought] }, { choices: [ok] }],
    ['openrouter', { choices: [thought] }, { choices: [ok] }],
    [
      'gemini',
      {
        candidates: [
          { content: { parts: [{ thought: true, text: 'private' }] }, finishReason: 'MAX_TOKENS' },
        ],
      },
      { candidates: [gemini] },
    ],
    [
      'anthropic',
      {
        content: [{ type: 'thinking', thinking: 'private' }],
        stop_reason: 'max_tokens',
      },
      { content: [{ type: 'text', text: json }], stop_reason: 'end_turn' },
    ],
    [
      'ollama',
      { message: { thinking: 'private' }, done: true, done_reason: 'length' },
      { message: ok.message, done: true, done_reason: 'stop' },
    ],
  ] as const)(
    'permits one clean recovery after genuine %s reasoning',
    async (providerId, first, second) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(Response.json(first))
        .mockResolvedValueOnce(Response.json(second));
      vi.stubGlobal('fetch', fetchMock);
      const provider = await providerRegistryService.createFromConfig({
        providerId,
        baseUrl: 'https://provider.example/api',
      });
      const generation = bindDreamModel({ mode: 'light-model' }, provider, 'selected');
      const recheck = vi.fn(async () => undefined);
      const result = await generateDreamPair(pair, 'en', generation, undefined, recheck);
      expect(result).toMatchObject({
        outcome: 'qualified',
        content: idea,
        calls: 2,
        retry: 'recover',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(recheck).toHaveBeenCalledTimes(2);
      const body = fetchMock.mock.calls[1][1].body;
      expect(body).toContain('Return the final JSON directly');
      expect(body).not.toContain('private');
    }
  );
});
