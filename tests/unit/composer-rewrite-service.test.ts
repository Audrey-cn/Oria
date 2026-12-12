import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createOriaCoreModelService } from '../../electron/modules/oria-engine/service-models';
import type { BotCliRunInput } from '../../electron/modules/cli-agent-bot/types';
import type { CliAgentBotSender } from '../../electron/modules/cli-agent-bot/service';
import type { RoutedCliService } from '../../electron/modules/cli-agent-bot/routed-run';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';

function serviceFixture(taskRouting?: RoutedCliService) {
  const request = vi.fn(async (method: string) =>
    method === 'model.options'
      ? {
          profile: 'research',
          provider: 'main-provider',
          model: 'main-model',
          session_current: { provider: 'session-provider', model: 'session-model' },
          deferred: null,
          providers: [
            {
              slug: 'openrouter',
              configured: true,
              models: ['vendor/fast-model'],
            },
          ],
          refreshed_at: new Date().toISOString(),
        }
      : { suggestion: 'Actual model suggestion' }
  );
  const service = createOriaCoreModelService({
    taskRouting,
    supervisor: { request } as unknown as OriaCoreSupervisorPort,
    hubRest: vi.fn(),
    requestVoid: vi.fn(),
    liveSessionTargets: new Map([
      ['public-session', { profile: 'research', storedSessionId: 'stored' }],
    ]),
    listedManagedOwners: new Map(),
    createdPublicToStoredSession: new Map(),
    sessionProfiles: new Map(),
    liveSessionId: () => 'live-session',
    resolveModelSession: vi.fn(),
  });
  return { service, request };
}

describe('composer rewrite model authority', () => {
  it('derives the Profile and active session main model from the canonical catalog', async () => {
    const { service, request } = serviceFixture();
    await expect(
      service.rewriteComposerPrompt({
        sessionId: 'public-session',
        requestId: 'request',
        input: 'draft',
        language: 'zh',
      })
    ).resolves.toEqual({ suggestion: 'Actual model suggestion' });
    expect(request).toHaveBeenLastCalledWith(
      'composer.rewrite',
      expect.objectContaining({
        profile: 'research',
        session_id: 'live-session',
        provider: 'session-provider',
        model: 'session-model',
      })
    );
    await service.cancelComposerRewrite({ sessionId: 'public-session', requestId: 'request' });
    expect(request).toHaveBeenLastCalledWith('composer.rewrite.cancel', {
      profile: 'research',
      request_id: 'request',
    });
  });
  it('rejects unknown session authority and returns no suggestion when offline', async () => {
    const { service, request } = serviceFixture();
    await expect(
      service.rewriteComposerPrompt({
        sessionId: 'foreign',
        requestId: 'request',
        input: 'draft',
        language: 'en',
      })
    ).rejects.toThrow('no durable model authority');
    request.mockRejectedValue(new Error('offline'));
    await expect(
      service.rewriteComposerPrompt({
        sessionId: 'public-session',
        requestId: 'request',
        input: 'draft',
        language: 'en',
      })
    ).resolves.toEqual({ suggestion: null, error: 'request_failed' });
  });
  it('forwards a configured Fast Utility override with the authorized session identity', async () => {
    const { service, request } = serviceFixture();
    await expect(
      service.rewriteComposerPrompt({
        sessionId: 'public-session',
        requestId: 'fast-rewrite',
        input: 'draft',
        language: 'en',
        mainModel: { provider: 'openrouter', model: 'vendor/fast-model' },
        preferMainModel: true,
      })
    ).resolves.toEqual({ suggestion: 'Actual model suggestion' });
    expect(request).toHaveBeenLastCalledWith('composer.rewrite', {
      profile: 'research',
      session_id: 'live-session',
      request_id: 'fast-rewrite',
      input: 'draft',
      language: 'en',
      provider: 'openrouter',
      model: 'vendor/fast-model',
      prefer_model: true,
    });
  });
  it.each([true, false])(
    'uses a routed CLI for rewrites and falls back on error (CLI succeeds: %s)',
    async (succeeded) => {
      const run = vi.fn(async (input: BotCliRunInput, sender: CliAgentBotSender) => {
        const event = { runId: 'rewrite', sessionKey: input.sessionKey, engine: input.engine };
        sender.send('cli-agent-bot:event', { ...event, type: 'delta', text: 'A revised draft' });
        sender.send('cli-agent-bot:event', { ...event, type: succeeded ? 'done' : 'error' });
        return { ok: true as const, runId: 'rewrite' };
      });
      const { service, request } = serviceFixture({
        resolveTaskRoute: () => ({ engine: 'claude-code', model: 'api:anthropic/claude-sonnet' }),
        run,
        stop: vi.fn(async () => {}),
      });
      await expect(
        service.rewriteComposerPrompt({
          sessionId: 'public-session',
          requestId: 'via-cli',
          input: 'Improve the draft',
          language: 'en',
        })
      ).resolves.toEqual({ suggestion: succeeded ? 'A revised draft' : 'Actual model suggestion' });
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'api:anthropic/claude-sonnet',
          profile: 'research',
          permissionMode: 'read-only',
        }),
        expect.anything(),
        expect.objectContaining({ isolatedWorkspace: true })
      );
      if (succeeded) expect(request).not.toHaveBeenCalled();
      else
        expect(request).toHaveBeenLastCalledWith(
          'composer.rewrite',
          expect.objectContaining({
            provider: 'session-provider',
            model: 'session-model',
          })
        );
    }
  );

  it('cancels during model preflight before sending the draft to the runtime', async () => {
    const { service, request } = serviceFixture();
    let finish!: (value: unknown) => void;
    const catalog = await request('model.options');
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const operation = service.rewriteComposerPrompt({
      profile: 'research',
      requestId: 'cancel-preflight',
      input: 'private draft',
      language: 'en',
    });
    await service.cancelComposerRewrite({ profile: 'research', requestId: 'cancel-preflight' });
    finish(catalog);
    await expect(operation).resolves.toEqual({ suggestion: null });
    expect(request).not.toHaveBeenCalledWith('composer.rewrite', expect.anything());
  });
  it('resolves a first-message draft against its selected Profile without inventing a session', async () => {
    const { service, request } = serviceFixture();
    await expect(
      service.rewriteComposerPrompt({
        profile: 'research',
        requestId: 'draft-request',
        input: 'draft',
        language: 'en',
      })
    ).resolves.toEqual({ suggestion: 'Actual model suggestion' });
    expect(request).toHaveBeenLastCalledWith(
      'composer.rewrite',
      expect.objectContaining({
        profile: 'research',
        provider: 'main-provider',
        model: 'main-model',
        session_id: undefined,
      })
    );
    await service.cancelComposerRewrite({ profile: 'research', requestId: 'draft-request' });
    expect(request).toHaveBeenLastCalledWith('composer.rewrite.cancel', {
      profile: 'research',
      request_id: 'draft-request',
    });
    request.mockClear();
    await expect(
      service.rewriteComposerPrompt({
        profile: 'research',
        mainModel: { provider: 'unknown', model: 'unknown' },
        requestId: 'bad-selection',
        input: 'draft',
        language: 'en',
      })
    ).resolves.toEqual({ suggestion: null, error: 'no_model' });
    expect(request).not.toHaveBeenCalledWith('composer.rewrite', expect.anything());
  });
  it('tries only auxiliary then main and cancels a pending provider call', () => {
    const source = path.resolve('runtime/oria-engine/tui_gateway/oria_composer.py');
    const script = `
import asyncio, importlib.util, sys, types, threading, time
spec = importlib.util.spec_from_file_location('composer', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
async def checks():
    calls = []
    async def call(**kw):
        calls.append(kw['route'])
        if kw['route']['provider'] == 'aux': raise RuntimeError('offline')
        return {'text': 'Polished by main'}
    main = {'provider': 'main', 'model': 'active', 'api_key':'main-key'}
    aux = {'provider': 'aux', 'model': 'lightweight', 'api_key':'aux-key', 'api_mode':'anthropic_messages'}
    result = await m.generate_rewrite('draft', 'en', main, aux, call, lambda r:r['text'])
    assert result == 'Polished by main'
    assert [(c['provider'], c['model']) for c in calls] == [('aux', 'lightweight'), ('main', 'active')]
    assert calls[0]['api_key'] == 'aux-key' and calls[1]['api_key'] == 'main-key'
    assert calls[0]['api_mode'] == 'anthropic_messages'
    calls.clear()
    assert await m.generate_rewrite('draft', 'en', {}, {}, call, lambda r:r['text']) is None
    assert not calls
    await m.generate_rewrite('draft','en',main,{'provider':'auto','model':'aux-model','base_url':'https://explicit.invalid/v1'},call,lambda r:r['text'])
    assert calls[0]['provider'] == 'custom' and calls[0]['base_url'] == 'https://explicit.invalid/v1'
    async def offline(**kw): raise RuntimeError('offline')
    assert await m.generate_rewrite('draft','en',main,{},offline,lambda r:r['text']) is None
asyncio.run(checks())
assert m._rewrite_text({'choices':[{'message':{'content':None, 'reasoning_content':'secret'}}]}) == ''
started = threading.Event()
cancelled = threading.Event()
def slow(route, messages, event):
    started.set()
    assert event.wait(2)
    cancelled.set()
    return None
client = types.ModuleType('agent.auxiliary_client')
client._get_auxiliary_task_config = lambda _: {}
sys.modules['agent'] = types.ModuleType('agent')
sys.modules['agent.auxiliary_client'] = client
m._complete_explicit = slow
m._sessions = {}
m._ok = lambda rid, result: result
params = {'request_id':'cancel-me', 'profile':'research', 'input':'draft', 'provider':'main','model':'active'}
results = []
worker = threading.Thread(target=lambda:results.append(m._composer_rewrite(1,params)))
worker.start()
assert started.wait(2)
m._composer_cancel(2,params)
worker.join(2)
assert not worker.is_alive()
assert results == [{'suggestion':None}] and cancelled.is_set()
print('auxiliary/main/offline/cancellation passed')
`;
    expect(
      execFileSync('python3', ['-B', '-c', script, source], { encoding: 'utf8', timeout: 5000 })
    ).toContain('auxiliary/main/offline/cancellation passed');
  });
  it('injects structured context into the system prompt and reports structured errors', () => {
    const source = path.resolve('runtime/oria-engine/tui_gateway/oria_composer.py');
    const script = `
import asyncio, importlib.util, sys, types
spec = importlib.util.spec_from_file_location('composer', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
notes = m._context_notes({
    'workspace_name': 'oria', 'git_branch': 'feat/tab-rewrite', 'bot_role': 'Chief',
    'attachments': ['spec.md', 'notes.txt'],
    'recent_turns': [{'role': 'user', 'summary': 'tighten the rewrite copy'}],
})
assert 'Workspace: oria' in notes and 'Git branch: feat/tab-rewrite' in notes, notes
assert 'Active Bot role: Chief' in notes and 'Attachments: spec.md, notes.txt' in notes, notes
assert 'tighten the rewrite copy' in notes and notes.count('Recent turns') == 1, notes
assert m._context_notes({'workspaceName': 'camel'}) == 'Workspace: camel'
async def checks():
    calls = []
    async def call(**kw):
        calls.append(kw['messages'])
        return {'choices': [{'message': {'content': 'Polished draft'}}]}
    main = {'provider': 'main', 'model': 'active'}
    result = await m.generate_rewrite('draft', 'en', main, {}, call, m._rewrite_text, notes)
    assert result == 'Polished draft'
    system, user = calls[0]
    assert system['role'] == 'system' and 'Workspace: oria' in system['content']
    assert 'feat/tab-rewrite' in system['content']
    assert user == {'role': 'user', 'content': 'draft'}, user
    async def echo(**kw):
        return {'choices': [{'message': {'content': 'draft'}}]}
    assert await m.generate_rewrite('draft', 'en', main, {}, echo, m._rewrite_text) is None
asyncio.run(checks())
client = types.ModuleType('agent.auxiliary_client')
client._get_auxiliary_task_config = lambda _: {}
sys.modules['agent'] = types.ModuleType('agent')
sys.modules['agent.auxiliary_client'] = client
assert m.rewrite_prompt({'request_id': 'short', 'input': 'x'}, {'provider': 'p', 'model': 'm'}) == {
    'suggestion': None, 'error': 'draft_too_short'}
assert m.rewrite_prompt({'request_id': 'empty', 'input': 'draft'}, {}) == {
    'suggestion': None, 'error': 'no_model'}
print('context injection and structured errors passed')
`;
    expect(
      execFileSync('python3', ['-B', '-c', script, source], { encoding: 'utf8', timeout: 5000 })
    ).toContain('context injection and structured errors passed');
  });
});
