import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentLoop, type TurnItem } from '@oria/agent-core';
import { NewCcModelClient } from '@electron/core/adapters/newcc-model-client';
import { bindDreamModel } from '@electron/modules/memory/dream-pair';
import { listDreamSparks, runDreamConsolidation } from '@electron/modules/memory/dream';
import { saveVaultNote } from '@electron/modules/memory/vault';
import { providerRegistryService } from '@electron/modules/provider-registry/service';

vi.mock('electron', () => ({ app: undefined }));

// Do not mock fetch or either provider. Exercise the HTTP body, SSE parser, core
// and tool host (or the actual Dream store) against a private, ephemeral socket.
interface Wire {
  model: string;
  messages: { role: string; content: string; reasoning_content?: string }[];
  tools?: unknown[];
}
type Reply = { status?: number; data: string };
const frame = (event: unknown) => 'data: ' + JSON.stringify(event) + '\n\n';
const delta = (value: unknown, finish_reason?: string) =>
  frame({ choices: [{ delta: value, finish_reason }] });
const complete = { data: delta({ content: 'verified' }, 'stop') };
const overflow = {
  status: 400,
  data: JSON.stringify({ error: { message: 'Reduce input', code: 'context_length_exceeded' } }),
};
const call = (index: number, args: string) => ({
  index,
  id: 'read-' + index,
  function: { name: 'read', arguments: args },
});
const oldLog = 'START ' + 'paragraph '.repeat(640) + ' END';
const history: TurnItem[] = [
  { type: 'user_message', id: 'u', text: 'Inspect the journal' },
  { type: 'assistant_text', id: 'a', text: '', reasoning: 'tool protocol field' },
  { type: 'tool_call', id: 'c', toolCallId: 'old', toolName: 'read', input: { line: 1 } },
  { type: 'tool_result', id: 't', toolCallId: 'old', toolName: 'read', output: oldLog },
  { type: 'assistant_text', id: 'b', text: 'Prior answer', reasoning: 'prior silent work' },
];

describe('model recovery over loopback HTTP', () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl: string;
  let requests: Wire[];
  let replies: Array<Reply | ((request: Wire) => Reply)>;
  beforeEach(async () => {
    requests = [];
    replies = [];
    server = createServer(async (req, res) => {
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) raw += chunk;
      const request = JSON.parse(raw) as Wire;
      requests.push(request);
      const reply = replies.shift() ?? { status: 400, data: 'unexpected request' };
      const { status = 200, data } = typeof reply === 'function' ? reply(request) : reply;
      res.writeHead(status, {
        'content-type': data.startsWith('data:') ? 'text/event-stream' : 'application/json',
      });
      res.end(data);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('missing loopback port');
    baseUrl = 'http://127.0.0.1:' + address.port + '/v1';
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function run(loaded: TurnItem[] = history, maxSteps = 6) {
    const config = { providerId: 'openai-compatible', modelId: 'primary', baseUrl };
    const execute = vi.fn(async () => ({ output: 'latest evidence' }));
    const saved: TurnItem[] = [];
    let id = 0;
    const result = await new AgentLoop({
      model: new NewCcModelClient(config, [{ ...config, modelId: 'standby' }]),
      maxSteps,
      toolHost: {
        listTools: async () => [
          {
            name: 'read',
            description: 'read a line',
            inputSchema: {
              type: 'object',
              required: ['line'],
              properties: { line: { type: 'integer' } },
            },
          },
        ],
        execute,
      },
      sessionStore: {
        loadItems: async () => loaded,
        appendItem: async (_, item) => {
          saved.push(item);
        },
        appendEvent: async () => {},
      },
      threadStore: { get: async () => undefined, ensure: async (t) => t },
      eventBus: { publish: () => {}, subscribe: () => () => {} },
      clock: { nowIso: () => '2026-12-10T00:00:00.000Z' },
      ids: { next: () => String(++id) },
    }).runTurn({ threadId: 'local', turnId: 'test', userMessage: 'Verify the last reading' });
    return { result, execute, saved };
  }

  it.each([
    ['HTTP', overflow],
    [
      'SSE',
      {
        data: frame({
          error: {
            type: 'invalid_request_error',
            message: 'prompt is too long: 9012 tokens > 8192',
          },
        }),
      },
    ],
    ['HTTP 413', { status: 413, data: 'Request Entity Too Large' }],
  ] as const)(
    'reduces only historical context on %s rejection and retains tool linkage',
    async (_, rejection) => {
      replies.push(
        rejection,
        { data: delta({ tool_calls: [call(0, '{"line":"4",}')] }, 'tool_calls') },
        complete
      );
      const { result, execute, saved } = await run();
      expect(result).toMatchObject({ status: 'completed', text: 'verified' });
      expect(requests.map((q) => q.model)).toEqual(['primary', 'primary', 'primary']);
      expect(requests[0].messages.find((m) => m.role === 'tool')?.content).toBe(oldLog);
      for (const req of requests.slice(1)) {
        const log = req.messages.find((m) => m.role === 'tool')?.content;
        expect(log).toMatch(/^START [\s\S]+ END$/);
        expect(log!.length).toBeLessThan(oldLog.length);
        expect(JSON.stringify(req.messages)).not.toContain('prior silent work');
        expect(JSON.stringify(req.messages)).toContain('tool protocol field');
        expect(req.messages).toContainEqual({ role: 'user', content: 'Verify the last reading' });
        expect(req.messages).toContainEqual({ role: 'assistant', content: 'Prior answer' });
      }
      expect(requests[2].messages.at(-1)?.content).toBe('latest evidence');
      expect(execute).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledWith(
        expect.objectContaining({ input: { line: 4 } }),
        expect.anything()
      );
      expect(saved.filter((i) => i.type === 'tool_result')).toHaveLength(1);
      expect(history[3]).toMatchObject({ output: oldLog });
    }
  );

  it.each([
    ['no reducible history', [], 4, overflow, 1],
    ['no remaining step', history, 1, overflow, 1],
    ['second rejection', history, 6, overflow, 2],
    ['schema error', history, 6, { status: 400, data: 'Invalid tool schema' }, 1],
    [
      'output limit parameter',
      history,
      6,
      { status: 400, data: 'max_tokens exceeds the maximum output token limit' },
      1,
    ],
    [
      'after text',
      history,
      6,
      {
        data: delta({ content: 'partial' }) + frame({ error: { code: 'context_length_exceeded' } }),
      },
      1,
    ],
    [
      'after tool fragment',
      history,
      6,
      {
        data:
          delta({ tool_calls: [call(0, '{')] }) +
          frame({ error: { code: 'context_length_exceeded' } }),
      },
      1,
    ],
  ] as const)('bounds context recovery with %s', async (_, loaded, maxSteps, rejection, count) => {
    replies.push(rejection, overflow, complete);
    const { result, execute } = await run([...loaded], maxSteps);
    expect(requests).toHaveLength(count);
    expect(result.status).toBe('failed');
    expect(execute).not.toHaveBeenCalled();
  });

  it('uses the actual responding route when only usage reveals hidden reasoning after stop', async () => {
    replies.push(
      { status: 403, data: 'quota exceeded' },
      {
        data:
          delta({}, 'stop') +
          frame({
            choices: [],
            usage: { completion_tokens: 93, completion_tokens_details: { reasoning_tokens: 93 } },
          }),
      },
      complete
    );
    const { result, execute } = await run([]);
    expect(requests.map((r) => r.model)).toEqual(['primary', 'standby', 'standby']);
    expect(requests.at(-1)?.tools).toBeUndefined();
    expect(result).toMatchObject({
      status: 'completed',
      text: 'verified',
      usage: { outputTokens: 93 },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['{}', '{"line":"3.14"}', '{"line":null}'])(
    'rejects an invalid second tool before dispatching either sibling (%s)',
    async (args) => {
      replies.push(
        { data: delta({ tool_calls: [call(0, '{"line":1}'), call(1, args)] }, 'tool_calls') },
        complete
      );
      const { result, execute } = await run([]);
      expect(execute).not.toHaveBeenCalled();
      expect(result.status).toBe('failed');
      expect(requests).toHaveLength(1);
    }
  );

  it.each([
    [{ index: 1 }],
    [{ native_finish_reason: 'MAX_TOKENS' }],
    [{ native_finish_reason: 'SAFETY' }],
    [{ error: { message: 'provider failed' } }],
    [{ index: 0 }, { index: 1, delta: { refusal: 'rejected' } }],
  ] as const)(
    'rejects conflicting or alternate streamed choices before execution (#%#)',
    async (fields, extra) => {
      const choice = {
        delta: { tool_calls: [call(0, '{"line":2}')] },
        finish_reason: 'tool_calls',
        ...fields,
      };
      replies.push({ data: frame({ choices: extra ? [choice, extra] : [choice] }) }, complete);
      const { result, execute } = await run([]);
      expect(execute).not.toHaveBeenCalled();
      expect(requests).toHaveLength(1);
      expect(result.status).toBe('failed');
    }
  );

  it.each([400, 200])(
    'does not persist provider credentials or echoed request fields (HTTP %i)',
    async (status) => {
      const error = {
        message: 'Invalid model for Bearer abcdefghijklmnop',
        request: { prompt: 'private sample' },
      };
      replies.push({ status, data: status === 400 ? JSON.stringify({ error }) : frame({ error }) });
      const { result, saved } = await run([]);
      expect(result.status).toBe('failed');
      expect(JSON.stringify([result, saved])).not.toMatch(/abcdefghijklmnop|private sample/);
      expect(result.error).toContain('Invalid model');
    }
  );

  it('keeps text from a closed stream but does not certify it for automatic goals', async () => {
    replies.push({ data: delta({ content: 'partial answer' }) });
    const { result } = await run([]);
    expect(result).toMatchObject({ text: 'partial answer', incomplete: true });
    expect(requests).toHaveLength(1);
  });

  it.each(['generated', 'model-empty', 'truncated'] as const)(
    'runs Dream recovery through the provider, source check and temporary vault (%s)',
    async (outcome) => {
      const dir = await mkdtemp(join(tmpdir(), 'oria-recovery-'));
      try {
        const notes = [
          {
            title: 'Release handoff',
            category: 'project',
            body: 'Publish a verification report with the signed installer.',
          },
          {
            title: 'Report style',
            category: 'preference',
            body: 'I prefer a one-line checksum and a download link.',
          },
        ] as const;
        for (const note of notes)
          await saveVaultNote(dir, {
            ...note,
            userCreated: true,
            tags: ['release', 'verification'],
          });
        replies.push(
          {
            data: JSON.stringify({
              choices: [
                {
                  message: { content: '', reasoning_content: 'discarded draft' },
                  finish_reason: 'length',
                },
              ],
            }),
          },
          (request) => {
            const [pair] = JSON.parse(request.messages.at(-1)!.content.split('\n').at(-1)!);
            const proposal = {
              id: pair.id,
              title: 'Verify the installer handoff',
              insight:
                'A one-line checksum beside the signed installer could prevent mismatched downloads.',
              actionPrompt: 'Review the installer checksum in Release handoff and Report style.',
              evidence: pair.notes.map((note: { summary: string }) => note.summary),
            };
            return {
              data: JSON.stringify({
                choices: [
                  {
                    message: {
                      content: outcome === 'model-empty' ? '[]' : JSON.stringify([proposal]),
                    },
                    finish_reason: outcome === 'truncated' ? 'length' : 'stop',
                  },
                ],
              }),
            };
          }
        );
        const provider = await providerRegistryService.createFromConfig({
          providerId: 'openai-compatible',
          baseUrl,
        });
        const result = await runDreamConsolidation(
          dir,
          'en',
          undefined,
          bindDreamModel({ mode: 'light-model' }, provider, 'local')
        );
        expect(result.runStatus).toMatchObject({ outcome, calls: 2, recoveries: 1, repairs: 0 });
        expect(requests).toHaveLength(2);
        expect(JSON.stringify(requests[1])).not.toContain('discarded draft');
        expect(requests[1].messages.at(-1)?.content.split('\n').at(-1)).toEqual(
          requests[0].messages.at(-1)?.content.split('\n').at(-1)
        );
        const published = await listDreamSparks(dir);
        expect(published).toHaveLength(outcome === 'generated' ? 1 : 0);
        expect(JSON.stringify(published)).not.toContain('discarded draft');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  );
});
