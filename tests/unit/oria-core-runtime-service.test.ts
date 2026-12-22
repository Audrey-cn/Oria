import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  OriaCoreGatewayEvent,
  OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';
import * as localPreviewServer from '../../electron/modules/oria-engine/local-preview-server';
import { promptSubmitSchema } from '../../electron/modules/oria-engine/ipc-schemas';
import { OriaCoreJsonRpcError } from '../../electron/modules/oria-engine/json-rpc-client';
import { OriaCoreOwnerReleasedError } from '../../electron/modules/oria-engine/owner-release';
import { OriaCoreShutdownError } from '../../electron/modules/oria-engine/shutdown-error';
import {
  createOriaCoreRuntimeService as createOriaCoreRuntimeServiceImpl,
  createInvalidOriaCoreRuntimeService,
} from '../../electron/modules/oria-engine/service';
import {
  resetLocalAttachmentStoreForTests,
  storeLocalAttachmentBytes,
} from '../../electron/modules/attachments';
import { startDesktopDreamScheduler } from '../../electron/modules/memory/dream-scheduler';

const previewTempDirs: string[] = [];
const createOriaCoreRuntimeService = createOriaCoreRuntimeServiceImpl;
const runtimeIdentity = { version: 'fixture-version', commit: 'fixture-commit' };
const formattingServices: ReturnType<typeof createOriaCoreRuntimeService>[] = [];

function richProfilesList(...names: string[]) {
  return {
    profiles: names.map((name) => ({
      name,
      path: `/profiles/${name}`,
      is_default: name === 'default',
      model: null,
      provider: null,
      description: '',
      display_name: '',
      skill_count: 0,
      has_avatar: false,
      ui_meta_revisions: {},
      last_session: null,
      worker_session: null,
    })),
    bot_mode_protocol: true,
  };
}

afterEach(async () => {
  await Promise.all(formattingServices.splice(0).map((service) => service.shutdown()));
  resetLocalAttachmentStoreForTests();
  vi.unstubAllEnvs();
  await Promise.all(
    previewTempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

async function useIsolatedAttachmentStore() {
  const root = await mkdtemp(path.join(tmpdir(), 'oria-core-handoff-attachments-'));
  previewTempDirs.push(root);
  vi.stubEnv('NEW_CC_E2E', '1');
  vi.stubEnv('NEW_CC_E2E_ATTACHMENT_STORE_ROOT', root);
  resetLocalAttachmentStoreForTests();
  return root;
}

it('preloads compact Workbench formatting through a skill without modifying the user prompt', async () => {
  const root = await useIsolatedAttachmentStore();
  const stub = stubSupervisor();
  const service = createOriaCoreRuntimeService(stub.port, undefined, undefined, root);
  formattingServices.push(service);
  await service.createSession(7, { workspaceKind: 'projectless', workbenchStyle: true });
  expect(stub.requests.find(({ method }) => method === 'session.create')?.params).toMatchObject({
    skills: ['oria-workbench-formatting-v2', 'oria-web-tool-routing-v1'],
  });
  const skill = await readFile(
    path.join(root, 'skills', 'oria-workbench-formatting-v2', 'SKILL.md'),
    'utf8'
  );
  expect(skill).toContain('Lead with the answer or the actual outcome');
  expect(skill).toContain('place evidence near the claim');
  expect(skill).toContain('fenced mermaid');
  await service.submitPrompt(7, { sessionId: 's1', text: 'Compare these options' });
  expect(stub.requests.find(({ method }) => method === 'prompt.submit')?.params.text).toBe(
    'Compare these options'
  );
});

it.each(['unknown', 'terminal', 'completed', 'refused'])(
  'handles a %s Workbench admission without starting a fresh turn',
  async (kind) => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    formattingServices.push(service);
    await service.createSession(7, { workspaceKind: 'projectless' });
    stub.port.request.mockResolvedValueOnce(
      kind === 'refused'
        ? { accepted: false }
        : {
            admission_id: 'admission-1',
            status: kind === 'unknown' ? 'unknown' : 'terminal',
            outcome: kind === 'completed' ? 'completed' : 'cancelled',
          }
    );
    const request = service.submitPrompt(7, {
      sessionId: 's1',
      submissionId: 'stable-1',
      text: 'hello',
      workbenchContext: true,
    });
    if (kind === 'completed')
      await expect(request).resolves.toMatchObject({
        accepted: true,
        admissionId: 'admission-1',
        receipt: { status: 'terminal', outcome: 'completed' },
      });
    else
      await expect(request).rejects.toThrow(
        kind === 'unknown'
          ? 'ORIA_CORE_ADMISSION_UNKNOWN'
          : kind === 'refused'
            ? 'did not accept'
            : 'ORIA_CORE_ADMISSION_ENDED'
      );
    expect(stub.port.request).toHaveBeenLastCalledWith(
      'prompt.submit',
      expect.objectContaining({ submission_id: 'stable-1' })
    );
  }
);

it('sends desktop context separately for marked Workbench turns only', async () => {
  const stub = stubSupervisor();
  const getWorkbenchContext = vi.fn(async () => 'Desktop capabilities\n\nMemory Starmap index');
  const service = createOriaCoreRuntimeService(
    stub.port,
    undefined,
    undefined,
    undefined,
    undefined,
    getWorkbenchContext
  );
  formattingServices.push(service);
  await service.createSession(7, { workspaceKind: 'projectless' });
  await service.submitPrompt(7, {
    sessionId: 's1',
    text: 'Workbench message',
    workbenchContext: true,
  });
  await service.submitPrompt(7, { sessionId: 's1', text: 'Bot message' });

  const [workbench, bot] = stub.requests.filter(({ method }) => method === 'prompt.submit');
  expect(workbench.params).toMatchObject({
    text: 'Workbench message',
    oria_workbench_context: 'Desktop capabilities\n\nMemory Starmap index',
  });
  expect(bot.params.text).toBe('Bot message');
  expect(bot.params).not.toHaveProperty('oria_workbench_context');
  expect(getWorkbenchContext).toHaveBeenCalledTimes(1);
});

it.each(['same live session', 'new live id', 'new cwd'] as const)(
  'checks the logical prompt target when a model selection resumes the %s',
  async (change) => {
    const stub = stubSupervisor();
    const request = stub.port.request.getMockImplementation()!;
    let stale = true;
    stub.port.request.mockImplementation(async (method, params) => {
      if (method === 'model.set') {
        if (stale) {
          stale = false;
          throw new OriaCoreJsonRpcError(4001, 'session not found');
        }
        return { ...params, deferred: false, confirmation_required: false };
      }
      if (method === 'session.resume') {
        return {
          session_id: change === 'new live id' ? 's2' : 's1',
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          info: { cwd: change === 'new cwd' ? path.dirname(process.cwd()) : process.cwd() },
        };
      }
      return request(method, params);
    });
    let finish!: (text: string) => void;
    const service = createOriaCoreRuntimeService(
      stub.port,
      undefined,
      undefined,
      undefined,
      undefined,
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        })
    );
    formattingServices.push(service);
    await service.createSession(7, { workspaceKind: 'projectless' });
    const submission = service.submitPrompt(7, {
      sessionId: 's1',
      text: 'Review',
      workbenchContext: true,
    });
    await service.setModel({
      sessionId: 's1',
      profile: null,
      scope: 'once',
      provider: 'fixture',
      model: 'local',
    });
    finish('Workbench context');
    if (change === 'same live session') {
      await expect(submission).resolves.toMatchObject({ accepted: true });
      expect(stub.requests.filter(({ method }) => method === 'prompt.submit')).toHaveLength(1);
    } else {
      await expect(submission).rejects.toThrow('session changed');
      expect(stub.requests.some(({ method }) => method === 'prompt.submit')).toBe(false);
    }
  }
);

it.each(['profile', 'stored id', 'owner release', 'shutdown'] as const)(
  'refuses a prepared Workbench prompt after a change to %s',
  async (change) => {
    const stub = stubSupervisor();
    let finish!: (text: string) => void;
    const service = createOriaCoreRuntimeService(
      stub.port,
      undefined,
      undefined,
      undefined,
      undefined,
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        })
    );
    formattingServices.push(service);
    await service.createSession(7, { workspaceKind: 'projectless' });
    const submission = service.submitPrompt(7, {
      sessionId: 's1',
      text: 'Review',
      workbenchContext: true,
    });
    if (change === 'shutdown') await service.shutdown();
    else {
      if (change === 'owner release') await service.releaseOwner(7);
      stub.port.request.mockResolvedValueOnce({
        session_id: 's1',
        stored_session_id: change === 'stored id' ? 's2' : 's1',
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        info: { cwd: process.cwd(), profile_name: change === 'profile' ? 'writer' : 'default' },
      });
      await service.createSession(7, { workspaceKind: 'projectless' });
    }
    finish('Workbench context');
    await expect(submission).rejects.toThrow();
    expect(stub.requests.some(({ method }) => method === 'prompt.submit')).toBe(false);
  }
);

it('accepts only engineering intent from the renderer and sets the log limit for one turn', async () => {
  const plain = { sessionId: 's1', text: 'Review my changes' };
  for (const extra of [
    { engineeringStrictMode: false },
    { engineeringStrictMode: 'true' },
    { engineeringStrictMode: 4000 },
    { oria_strict_log_limit: 4000 },
  ]) {
    expect(promptSubmitSchema.safeParse({ ...plain, ...extra }).success).toBe(false);
  }
  const strict = promptSubmitSchema.parse({ ...plain, engineeringStrictMode: true });
  const stub = stubSupervisor();
  const config = { command: 'python3', args: ['-I'], env: {} };
  const getMcpServerConfig = vi.fn().mockResolvedValue(null);
  const service = createOriaCoreRuntimeService(
    stub.port,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => ({ getMcpServerConfig, adoptMcpTask: vi.fn() })
  );
  formattingServices.push(service);
  await service.createSession(7, { workspaceKind: 'projectless' });
  await service.submitPrompt(7, strict);
  await service.submitPrompt(7, promptSubmitSchema.parse(plain));
  const calls = stub.requests.filter(({ method }) => method === 'prompt.submit');
  expect(calls).toHaveLength(2);
  expect(calls[0].params).toMatchObject({ text: plain.text, oria_strict_log_limit: 4000 });
  expect(calls[0].params).not.toHaveProperty('engineeringStrictMode');
  expect(calls[0].params).not.toHaveProperty('oria_workbench_context');
  expect(calls[1].params).not.toHaveProperty('oria_strict_log_limit');

  // Only the optional RPE field may be omitted on an older gateway.
  getMcpServerConfig.mockResolvedValue(config);
  stub.port.request.mockRejectedValueOnce(
    new OriaCoreJsonRpcError(4001, 'invalid_params', { fields: ['oria_rpe_stdio'] })
  );
  await service.submitPrompt(7, strict);
  const fallback = stub.port.request.mock.calls.at(-1)?.[1];
  expect(fallback).toMatchObject({ text: plain.text, oria_strict_log_limit: 4000 });
  expect(fallback).not.toHaveProperty('oria_rpe_stdio');

  const unsupported = new OriaCoreJsonRpcError(4001, 'invalid_params', {
    fields: ['oria_strict_log_limit'],
  });
  stub.port.request.mockRejectedValueOnce(unsupported);
  const before = stub.port.request.mock.calls.length;
  await expect(service.submitPrompt(7, strict)).rejects.toBe(unsupported);
  expect(stub.port.request.mock.calls.slice(before)).toEqual([
    ['prompt.submit', expect.objectContaining({ oria_strict_log_limit: 4000 })],
  ]);
});

it('composes RPE for the owned session and forwards a matching MCP tool receipt to the Host adapter', async () => {
  const stub = stubSupervisor();
  const config = {
    key: { sourceKind: 'connector' as const, sourceId: 'oria-rpe-harness' },
    displayName: 'RPE Harness',
    trustedBuiltin: true as const,
    type: 'stdio' as const,
    command: '/managed/python',
    args: ['-I', '-B', '-X', 'utf8', '-m', 'rpe_harness', 'mcp'],
    env: { PYTHONDONTWRITEBYTECODE: '1' },
    workflowRules: ['file: Verify the output before using it.'],
  };
  const getMcpServerConfig = vi.fn().mockResolvedValueOnce(config).mockResolvedValue(null);
  const adoptMcpTask = vi.fn(async () => null);
  const service = createOriaCoreRuntimeService(
    stub.port,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => ({ getMcpServerConfig, adoptMcpTask })
  );
  formattingServices.push(service);
  await service.createSession(7, { workspaceKind: 'projectless' });
  await service.submitPrompt(7, { sessionId: 's1', text: 'Draft a workflow' });
  await service.submitPrompt(7, { sessionId: 's1', text: 'With RPE disabled' });
  const [enabled, disabled] = stub.requests.filter(({ method }) => method === 'prompt.submit');
  expect(getMcpServerConfig).toHaveBeenCalledWith(7, 's1', process.cwd(), {
    profile: 'default',
    text: 'Draft a workflow',
  });
  expect(enabled.params.oria_rpe_stdio).toEqual({
    command: config.command,
    args: config.args,
    env: config.env,
    rules: config.workflowRules,
  });
  expect(disabled.params).not.toHaveProperty('oria_rpe_stdio');

  getMcpServerConfig
    .mockResolvedValueOnce({ ...config, clarify: 'json-style' })
    .mockResolvedValueOnce(config);
  await service.submitPrompt(7, { sessionId: 's1', text: 'If missing, ask me first' });
  await service.submitPrompt(7, { sessionId: 's1', text: 'Use indented JSON' });
  const [ask, answered] = stub.requests
    .filter(({ method }) => method === 'prompt.submit')
    .slice(-2);
  expect(ask.params.oria_rpe_stdio).toEqual({
    ...(enabled.params.oria_rpe_stdio as Record<string, unknown>),
    clarify: 'json-style',
  });
  expect(answered.params.oria_rpe_stdio).toEqual(enabled.params.oria_rpe_stdio);

  getMcpServerConfig.mockResolvedValueOnce(config);
  stub.port.request.mockRejectedValueOnce(
    new OriaCoreJsonRpcError(4001, 'invalid_params', { fields: ['oria_rpe_stdio'] })
  );
  await service.submitPrompt(7, { sessionId: 's1', text: 'Through a detached older owner' });
  const compat = stub.requests.find(
    ({ params }) => params.text === 'Through a detached older owner'
  );
  expect(compat?.params).not.toHaveProperty('oria_rpe_stdio');

  stub.emitEvent({
    type: 'tool.complete',
    session_id: 's1',
    payload: {
      name: 'mcp__oria_rpe_harness__rpe_start_task',
      result: JSON.stringify({ result: JSON.stringify({ operation_id: 'op-reviewed' }) }),
    },
  });
  await vi.waitFor(() =>
    expect(adoptMcpTask).toHaveBeenCalledExactlyOnceWith(7, {
      operationId: 'op-reviewed',
      profile: 'default',
      sessionId: 's1',
      workspace: process.cwd(),
    })
  );
});

it('composes queue context only at dispatch and rejects stale or revoked ownership', async () => {
  const stub = stubSupervisor();
  type Request = import('../../electron/modules/oria-engine/json-rpc-client').OriaCoreServerRequest;
  let peer!: (request: Request) => boolean;
  const record = vi.fn(async () => {});
  const workbench = vi.fn(async () => ({ text: 'fresh memory', record }));
  const config = { command: 'python3', args: ['-I'], env: { LANG: 'private-example' } };
  const getMcpServerConfig = vi.fn().mockResolvedValueOnce(config).mockResolvedValue(null);
  const service = createOriaCoreRuntimeService(
    {
      ...stub.port,
      onServerRequest(handler) {
        peer = handler;
        return () => {};
      },
    },
    undefined,
    undefined,
    undefined,
    undefined,
    workbench,
    undefined,
    () => ({ getMcpServerConfig, adoptMcpTask: vi.fn() })
  );
  formattingServices.push(service);
  await service.createSession(7, { workspaceKind: 'projectless' });
  const queue = {
    profile: 'default',
    stored_session_id: 's1',
    state: 'active',
    revision: 1,
    pause_reason: null,
    items: [],
  };
  for (const strict of [false, true]) {
    stub.port.request.mockResolvedValueOnce({ queue });
    await service.enqueueTurn(7, {
      sessionId: 's1',
      text: 'queued words',
      expectedRevision: 0,
      idempotencyKey: 'key-' + strict,
      ...(strict ? { engineeringStrictMode: true } : {}),
    });
    expect(stub.port.request).toHaveBeenLastCalledWith('session.queue.enqueue', {
      session_id: 's1',
      profile: 'default',
      text: 'queued words',
      expected_revision: 0,
      idempotency_key: 'key-' + strict,
      oria_queue_context: strict ? 'engineering' : 'workbench',
      oria_queue_window: expect.any(String),
    });
  }
  const windowId = stub.port.request.mock.lastCall![1].oria_queue_window;
  await service.activateSession(8, 's1');
  expect(workbench).not.toHaveBeenCalled();
  expect(getMcpServerConfig).not.toHaveBeenCalled();
  const ask = (params: Record<string, unknown> = {}) =>
    new Promise((resolve) => {
      expect(
        peer({
          id: 'srq-abcd12341234',
          method: 'oria.queue.context',
          params: {
            session_id: 's1',
            profile: 'default',
            admission_id: 'q1',
            cwd: process.cwd(),
            context: 'workbench',
            window_id: windowId,
            ...params,
          },
          respond: (result) => {
            resolve(result);
            return true;
          },
        })
      ).toBe(true);
    });
  for (const params of [
    { profile: 'other' },
    { session_id: 'other' },
    { cwd: '/unbound' },
    { context: 'bogus' },
    { window_id: 'unknown' },
    { window_id: undefined },
  ])
    await expect(ask(params)).resolves.toEqual({ ok: false });
  expect(getMcpServerConfig).not.toHaveBeenCalled();
  await expect(ask()).resolves.toEqual({
    ok: true,
    oria_workbench_context: 'fresh memory',
    oria_rpe_stdio: config,
  });
  expect(getMcpServerConfig).toHaveBeenCalledWith(7, 's1', process.cwd(), {
    profile: 'default',
    text: undefined,
  });
  expect(record).not.toHaveBeenCalled();
  stub.emitEvent({
    type: 'message.complete',
    session_id: 's1',
    payload: { admission_id: 'q1', status: 'complete' },
  });
  expect(record).toHaveBeenCalledOnce();
  await expect(ask({ context: 'engineering', admission_id: 'q2' })).resolves.toEqual({
    ok: true,
    oria_strict_log_limit: 4000,
  });
  expect(workbench).toHaveBeenCalledOnce();
  let finish!: () => void;
  getMcpServerConfig.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(config);
      })
  );
  const delayed = ask({ admission_id: 'q3' });
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  await service.releaseOwner(7);
  finish();
  await expect(delayed).resolves.toEqual({ ok: false });
  await expect(ask()).resolves.toEqual({ ok: false });
});

it('records Workbench memory only after the matching successful model turn', async () => {
  const stub = stubSupervisor();
  const record = vi.fn(async () => {});
  const request = stub.port.request.getMockImplementation()!;
  stub.port.request.mockImplementation(async (method, params) =>
    method === 'prompt.submit' ? { admission_id: params.submission_id } : request(method, params)
  );
  const service = createOriaCoreRuntimeService(
    stub.port,
    undefined,
    undefined,
    undefined,
    undefined,
    async () => ({ text: 'Recorded model context', record })
  );
  formattingServices.push(service);
  await service.createSession(7, { workspaceKind: 'projectless' });
  await service.submitPrompt(7, {
    sessionId: 's1',
    text: 'Queued',
    workbenchContext: true,
    submissionId: 'turn-1',
  });
  expect(record).not.toHaveBeenCalled();
  stub.emitEvent({
    type: 'message.complete',
    session_id: 's1',
    payload: { admission_id: 'other', status: 'complete' },
  });
  expect(record).not.toHaveBeenCalled();
  stub.emitEvent({
    type: 'message.complete',
    session_id: 's1',
    payload: { admission_id: 'turn-1', status: 'complete', usage: { context_used: 12000 } },
  });
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ turnId: 'turn-1', contextTokens: 12000 })
  );
  await service.submitPrompt(7, {
    sessionId: 's1',
    text: 'Cancelled',
    workbenchContext: true,
    submissionId: 'turn-2',
  });
  stub.emitEvent({
    type: 'message.complete',
    session_id: 's1',
    payload: { admission_id: 'turn-2', outcome: 'cancelled' },
  });
  expect(record).toHaveBeenCalledTimes(1);
});

it('keeps Dream idle until a tracked Oria Core turn completes', async () => {
  vi.useFakeTimers();
  const stub = stubSupervisor();
  const service = createOriaCoreRuntimeService(stub.port);
  const runDream = vi.fn();
  const scheduler = startDesktopDreamScheduler({
    getEnabled: () => true,
    getSettings: () => ({ dreamConsolidationMode: 'light-model' }),
    countNewMemories: () => 5,
    runDream,
    idleMs: 100,
  });
  try {
    await service.createSession(7, { workspaceKind: 'projectless' });
    await service.submitPrompt(7, { sessionId: 's1', text: 'Start work.' });
    stub.emitEvent({ type: 'message.start', session_id: 's1', execution_generation: 2 });
    stub.emitEvent({ type: 'message.complete', session_id: 's1', execution_generation: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(runDream).not.toHaveBeenCalled();
    stub.emitEvent({ type: 'message.complete', session_id: 's1', execution_generation: 2 });
    await vi.advanceTimersByTimeAsync(100);
    expect(runDream).toHaveBeenCalledTimes(1);
  } finally {
    scheduler.dispose();
    vi.useRealTimers();
    await service.shutdown();
  }
});

it('keeps Bot and unmarked sessions free of Workbench guidance', async () => {
  const root = await useIsolatedAttachmentStore();
  for (const options of [{}, { title: 'Bot Chat' }, { workbenchStyle: false }]) {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port, undefined, undefined, root);
    formattingServices.push(service);
    await service.createSession(7, { workspaceKind: 'projectless', ...options });
    expect(
      stub.requests.find(({ method }) => method === 'session.create')?.params.skills
    ).toBeUndefined();
  }
  await expect(
    readFile(path.join(root, 'skills', 'oria-workbench-formatting-v2', 'SKILL.md'))
  ).rejects.toMatchObject({ code: 'ENOENT' });
});

it('passes curated skill guidance into the actual Workbench session instruction preload', async () => {
  const root = await useIsolatedAttachmentStore();
  const stub = stubSupervisor();
  const service = createOriaCoreRuntimeService(stub.port, undefined, undefined, root);
  formattingServices.push(service);
  await service.createSession(7, {
    workspaceKind: 'projectless',
    workbenchStyle: true,
    skillCreationMode: 'curated',
  });
  expect(stub.requests.find(({ method }) => method === 'session.create')?.params.skills).toEqual([
    'oria-workbench-formatting-v2',
    'oria-web-tool-routing-v1',
    'oria-curated-skill-creation-v1',
  ]);
  expect(
    await readFile(path.join(root, 'skills', 'oria-curated-skill-creation-v1', 'SKILL.md'), 'utf8')
  ).toContain('proposal card');
});

it('appends Workbench guidance to existing preloaded skills in the owning profile', async () => {
  const root = await useIsolatedAttachmentStore();
  await mkdir(path.join(root, 'profiles', 'writer'), { recursive: true });
  const stub = stubSupervisor();
  const service = createOriaCoreRuntimeService(stub.port, undefined, undefined, root);
  formattingServices.push(service);
  await service.createSession(7, {
    workspaceKind: 'projectless',
    profile: 'writer',
    workbenchStyle: true,
    skills: ['research', 'oria-workbench-formatting-v2'],
  });
  expect(stub.requests.find(({ method }) => method === 'session.create')?.params.skills).toEqual([
    'research',
    'oria-workbench-formatting-v2',
    'oria-web-tool-routing-v1',
  ]);
  expect(
    await readFile(
      path.join(root, 'profiles', 'writer', 'skills', 'oria-workbench-formatting-v2', 'SKILL.md'),
      'utf8'
    )
  ).toContain('Workbench formatting:');
});

it.each(['auto', 'curated'] as const)(
  'preloads %s Workbench guidance for an authorized managed worktree session',
  async (mode) => {
    const root = await useIsolatedAttachmentStore();
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port, undefined, undefined, root);
    formattingServices.push(service);
    await service.createManagedSession(7, {
      cwd: process.cwd(),
      gitCommonDir: process.cwd(),
      projectId: 'p-managed-style',
      workbenchStyle: true,
      skillCreationMode: mode,
      skills: ['research'],
    });
    expect(stub.requests.find(({ method }) => method === 'session.create')?.params).toMatchObject({
      skills: [
        'research',
        'oria-workbench-formatting-v2',
        'oria-web-tool-routing-v1',
        ...(mode === 'curated' ? ['oria-curated-skill-creation-v1'] : []),
      ],
      managed_worktree_authorization: { signature: 'main-owned-signature' },
    });
  }
);

it('resolves a bare document reference only against a single stored attachment', async () => {
  const root = await useIsolatedAttachmentStore();
  const bytes = await readFile('tests/fixtures/oria-core/text-and-jpeg2000.pdf');
  const pdf = await storeLocalAttachmentBytes(bytes, 'receipt.pdf');
  const json = await storeLocalAttachmentBytes(new TextEncoder().encode('{}'), 'draft.json');
  const stub = stubSupervisor();
  const getMcpServerConfig = vi.fn().mockResolvedValue(null);
  const service = createOriaCoreRuntimeService(
    stub.port,
    undefined,
    undefined,
    root,
    undefined,
    undefined,
    undefined,
    () => ({ getMcpServerConfig, adoptMcpTask: async () => null })
  );
  formattingServices.push(service);
  await service.createSession(7, { workspaceKind: 'projectless' });
  const send = (attachmentIds: string[], text = '看看这个文件') =>
    service.submitPrompt(7, { sessionId: 's1', text, attachmentIds });
  for (const ids of [[], [json.id], [pdf.id, json.id]])
    await expect(send(ids)).rejects.toThrow('请明确文件名');
  await expect(send([pdf.id], '预览 draft.json')).rejects.toThrow('单独提交');
  await expect(send([pdf.id], '把 a.json 格式化另存为 b.json')).rejects.toThrow('单独提交');
  await send([pdf.id]);
  const sent = stub.requests.filter(({ method }) => method === 'prompt.submit');
  expect(sent).toHaveLength(1);
  expect(sent[0].params.text).toContain('Oria PDF receipt');
  expect(getMcpServerConfig).not.toHaveBeenCalled();
});

it('extracts PDF attachment text into the submitted prompt', async () => {
  const warnings = vi.spyOn(console, 'warn');
  try {
    const root = await useIsolatedAttachmentStore();
    const bytes = await readFile('tests/fixtures/oria-core/text-and-jpeg2000.pdf');
    const ref = await storeLocalAttachmentBytes(bytes, 'receipt.pdf');
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port, undefined, undefined, root);
    formattingServices.push(service);
    await service.createSession(7, { workspaceKind: 'projectless' });
    await service.submitPrompt(7, {
      sessionId: 's1',
      text: 'Review the attachment',
      attachmentIds: [ref.id],
    });
    expect(stub.requests.find(({ method }) => method === 'prompt.submit')?.params.text).toContain(
      'File "receipt.pdf":\nOria PDF receipt\nEnd of file "receipt.pdf"'
    );
    expect(warnings.mock.calls.flat().join(' ')).not.toMatch(
      /standardFontDataUrl|Unable to load font data/
    );
  } finally {
    warnings.mockRestore();
  }
});

it('submits stored image bytes through the owning Hermes image cache and removes staging', async () => {
  const root = await realpath(await useIsolatedAttachmentStore());
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ipkQAAAAASUVORK5CYII=',
    'base64'
  );
  const ref = await storeLocalAttachmentBytes(png, 'receipt.png');
  const stub = stubSupervisor();
  const request = stub.port.request.getMockImplementation()!;
  let staged: string | undefined;
  stub.port.request.mockImplementation(async (method, params) => {
    if (method === 'prompt.submit') {
      const attachments = params.attachments as Array<{ mime: string; path: string }>;
      expect(attachments).toEqual([{ mime: 'image/png', path: expect.any(String) }]);
      staged = attachments[0].path;
      expect(path.dirname(staged)).toBe(path.join(root, 'cache', 'images'));
      expect(await readFile(staged)).toEqual(png);
    }
    return request(method, params);
  });
  const service = createOriaCoreRuntimeService(stub.port, undefined, undefined, root);
  await service.createSession(7, { workspaceKind: 'projectless' });
  await expect(
    service.submitPrompt(7, {
      sessionId: 's1',
      text: 'Look at the receipt',
      attachmentIds: [ref.id],
    })
  ).resolves.toEqual({ accepted: true });
  expect(staged).toBeTruthy();
  await expect(readFile(staged!)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('preserves terminal history errors and falls back to stored history for an ordinary live failure', async () => {
  const stub = stubSupervisor();
  const resolveEndpoint = vi.fn(async () => ({
    baseUrl: 'http://127.0.0.1:24100',
    token: 'test-token',
  }));
  const service = createOriaCoreRuntimeService(stub.port, { resolveEndpoint, stop: vi.fn() });
  await service.activateSession(7, 'saved-1');
  const shutdown = new OriaCoreShutdownError('Shutdown during history cursor lookup');
  stub.port.request.mockRejectedValueOnce(shutdown);
  const fetchPage = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      profile: 'default',
      messages: [{ id: 1, role: 'user', content: 'Stored' }],
    })
  );
  vi.stubGlobal('fetch', fetchPage);
  try {
    await expect(service.prefetchHistoryWindow(7, { sessionId: 'saved-1' })).rejects.toBe(shutdown);
    expect(resolveEndpoint).not.toHaveBeenCalled();
    stub.port.request.mockRejectedValueOnce(new Error('Live handle closed'));
    await expect(service.prefetchHistoryWindow(7, { sessionId: 'saved-1' })).resolves.toEqual({
      messages: [{ rowId: 1, role: 'user', content: 'Stored' }],
      previousCursor: null,
    });
    expect(resolveEndpoint).toHaveBeenCalledExactlyOnceWith('default');
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  ['prefetchHistoryWindow', 'Live handle closed', undefined],
  ['prefetchHistoryWindow', 'Invalid history cursor', undefined],
  ['getHistoryWindow', 'Invalid history cursor', 10],
] as const)(
  'fences %s fallback after owner ID reuse on %s',
  async (method, message, beforeRowId) => {
    const stub = stubSupervisor();
    const resolveEndpoint = vi.fn();
    const service = createOriaCoreRuntimeService(stub.port, { resolveEndpoint, stop: vi.fn() });
    const sessionId = 'saved-1';
    await service.activateSession(7, sessionId);
    const read = Promise.withResolvers<never>();
    stub.port.request.mockImplementationOnce(() => read.promise);
    const pending = service[method](7, { sessionId, beforeRowId });
    await service.releaseOwner(7);
    await service.activateSession(7, sessionId);
    read.reject(new Error(message));
    await expect(pending).rejects.toBeInstanceOf(OriaCoreOwnerReleasedError);
    expect(stub.port.request.mock.calls.filter(([rpc]) => rpc === 'session.history')).toHaveLength(
      1
    );
    expect(resolveEndpoint).not.toHaveBeenCalled();
  }
);

it('binds history pages to an owned stored session and rejects foreign profiles', async () => {
  const stub = stubSupervisor();
  const fetchPage = vi.fn<typeof fetch>();
  const service = createOriaCoreRuntimeService(stub.port, {
    resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:24100', token: 'test-token' }),
    stop: async () => undefined,
  });
  vi.stubGlobal('fetch', fetchPage);
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  try {
    const [listed] = await service.listSessions(7);
    const sessionId = listed.sessionId;
    await expect(service.getHistoryTimeline(6, { sessionId, afterRowId: 0 })).rejects.toThrow(
      /does not own/
    );
    expect(fetchPage).not.toHaveBeenCalled();
    fetchPage.mockResolvedValueOnce(
      json({
        session_id: 's1',
        profile: 'default',
        entries: [{ row_id: 4, preview: '📚'.repeat(120), timestamp: 100 }],
        pagination: { after_row_id: 0, has_more: true, next_cursor: 2 },
      })
    );
    await expect(service.getHistoryTimeline(7, { sessionId, afterRowId: 0 })).resolves.toEqual({
      entries: [{ rowId: 4, preview: '📚'.repeat(120), timestamp: '1970-01-01T00:01:40.000Z' }],
      nextCursor: 2,
    });
    expect(fetchPage.mock.calls[0][0].toString()).toBe(
      'http://127.0.0.1:24100/api/sessions/s1/timeline?limit=100&after_row_id=0&profile=default'
    );
    const anchored = {
      session_id: 's1',
      profile: 'default',
      messages: [
        { id: 4, role: 'user', content: 'raw', display_content: 'visible' },
        { id: 5, role: 'assistant', content: 'hidden', display_kind: 'hidden' },
      ],
      pagination: { row_id: 4, has_older: true, has_newer: false },
    };
    fetchPage.mockResolvedValueOnce(json(anchored));
    await expect(service.getAnchoredHistory(7, { sessionId, rowId: 4 })).resolves.toEqual({
      messages: [{ rowId: 4, role: 'user', content: 'visible' }],
      hasOlder: true,
      hasNewer: false,
    });
    fetchPage.mockResolvedValueOnce(json({ ...anchored, profile: 'work' }));
    await expect(service.getAnchoredHistory(7, { sessionId, rowId: 4 })).rejects.toThrow(
      /mismatched history anchor/
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

function stubSupervisor() {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const eventListeners = new Set<(event: OriaCoreGatewayEvent) => void>();
  const statusListeners = new Set<(status: OriaCoreRuntimeStatus) => void>();
  return {
    requests,
    port: {
      start: vi.fn(async () => ({
        state: 'ready' as const,
        ...runtimeIdentity,
      })),
      getStatus: vi.fn(() => ({
        state: 'ready' as const,
        ...runtimeIdentity,
      })),
      request: vi.fn(async (method: string, params: Record<string, unknown>) => {
        requests.push({ method, params });
        if (method === 'session.create') {
          const project = params.workspace_kind === 'project';
          return {
            session_id: 's1',
            stored_session_id: 's1',
            workspace_kind: project ? 'project' : 'projectless',
            project_id: project ? params.project_id : null,
            cwd: project ? params.cwd : null,
            info: { cwd: project ? params.cwd : process.cwd() },
          };
        }
        if (method === 'session.list')
          return {
            sessions: [
              {
                session_id: 's1',
                title: 'One',
                started_at: 1_786_407_600,
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
              },
            ],
          };
        if (method === 'session.resume') {
          return {
            session_id: 'live-1',
            resumed: 'saved-1',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
          };
        }
        if (method === 'session.history') {
          return {
            messages: [
              {
                role: 'user',
                text: 'hello',
                row_id: 42,
                display_metadata: {
                  reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
                },
              },
            ],
          };
        }
        if (method === 'approval.list') {
          return {
            approvals: [
              {
                approval_id: 'approval-1',
                command: 'redacted command',
                description: 'dangerous operation',
                choices: ['once', 'session', 'always', 'deny'],
                created_at: 1,
                expires_at: 2,
                status: 'pending',
              },
            ],
          };
        }
        if (method === 'secret.respond') return { status: 'ok' };
        if (method === 'approval.respond') {
          return {
            resolved: params.approval_id === 'approval-stale' ? 0 : 1,
            approval_id: params.approval_id,
            choice: params.choice,
          };
        }
        return { accepted: true };
      }),
      authorizeManagedWorktree: vi.fn(
        async (input: {
          cwd: string;
          gitCommonDir: string;
          profile: string | null;
          projectId: string;
        }) => ({
          version: 1 as const,
          nonce: 'main-owned-nonce',
          expiresAt: 1_786_407_630_000,
          profile: input.profile,
          projectId: input.projectId,
          cwd: input.cwd,
          gitCommonDir: input.gitCommonDir,
          signature: 'main-owned-signature',
        })
      ),
      stop: vi.fn(async () => undefined),
      onGatewayEvent(listener: (event: OriaCoreGatewayEvent) => void) {
        eventListeners.add(listener);
        return () => eventListeners.delete(listener);
      },
      onStatus(listener: (status: OriaCoreRuntimeStatus) => void) {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    },
    emitEvent(event: OriaCoreGatewayEvent) {
      for (const listener of eventListeners) listener(event);
    },
    emitStatus(status: OriaCoreRuntimeStatus) {
      for (const listener of statusListeners) listener(status);
    },
  };
}

describe('OriaCoreRuntimeService', () => {
  const authoritativeTurnQueue = {
    profile: 'work',
    stored_session_id: 'stored-work',
    state: 'paused-by-stop',
    revision: 8,
    pause_reason: 'user-stopped',
    items: [
      {
        queue_item_id: 'queue-1',
        position: 0,
        text: 'next task',
        status: 'dispatching',
        dispatch_token: 'dispatch-1',
        turn_id: 'turn-1',
        created_at: 1_786_407_600.25,
        updated_at: 1_786_407_601.5,
      },
    ],
  } as const;

  async function listNamedProfileTurnQueueSession(
    service: ReturnType<typeof createOriaCoreRuntimeService>
  ) {
    await service.listSessions(7, { profile: 'work' });
    const sessionId = 'oria-core-profile:work:shared-public';
    await service.activateSession(7, sessionId);
    return sessionId;
  }

  it('resolves a listed projectless session and moves it with backend-authoritative project fields', async () => {
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'newcc-project-move-'));
    previewTempDirs.push(projectRoot);
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                id: 'stored-projectless',
                stored_session_id: 'stored-projectless',
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'projects.resolve') {
          return {
            project_id: 'p_target',
            profile: 'work',
            root: projectRoot,
            is_auto: false,
          };
        }
        if (method === 'session.workspace.move') {
          return {
            workspace_kind: 'project',
            project_id: 'p_target',
            cwd: projectRoot,
            branch: null,
            git_repo_root: null,
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(7, { profile: 'work' });

    await expect(
      service.reassignSessionWorkspace(7, {
        sessionId: listed!.sessionId,
        target: {
          workspaceKind: 'project',
          project: { id: 'p_target', path: '/renderer/stale', profile: 'work', isAuto: false },
        },
      })
    ).resolves.toEqual({
      sessionId: listed!.sessionId,
      storedSessionId: 'stored-projectless',
      workspaceKind: 'project',
      projectId: 'p_target',
      cwd: projectRoot,
      profile: 'work',
    });

    expect(stub.requests).toEqual([
      { method: 'session.list', params: { profile: 'work' } },
      { method: 'profiles.list', params: {} },
      {
        method: 'projects.resolve',
        params: { id: 'p_target', path: '/renderer/stale', profile: 'work', is_auto: false },
      },
      {
        method: 'session.workspace.move',
        params: {
          session_key: 'stored-projectless',
          workspace_kind: 'project',
          project_id: 'p_target',
          project_is_auto: false,
          cwd: projectRoot,
          profile: 'work',
        },
      },
    ]);
  });

  it('moves a project-bound session back to the backend-managed recent workspace', async () => {
    const recentRoot = await mkdtemp(path.join(tmpdir(), 'newcc-recent-move-'));
    previewTempDirs.push(recentRoot);
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                id: 'stored-project',
                workspace_kind: 'project',
                project_id: 'p_source',
                cwd: process.cwd(),
                profile: null,
              },
            ],
          };
        }
        if (method === 'session.workspace.move') {
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: recentRoot,
            projectless_output_directory: path.join(recentRoot, 'outputs'),
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(7);

    await expect(
      service.reassignSessionWorkspace(7, {
        sessionId: listed!.sessionId,
        target: { workspaceKind: 'projectless' },
      })
    ).resolves.toEqual({
      sessionId: listed!.sessionId,
      storedSessionId: 'stored-project',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: recentRoot,
      profile: null,
    });
    expect(stub.requests).toEqual([
      { method: 'session.list', params: {} },
      { method: 'profiles.list', params: {} },
      {
        method: 'session.workspace.move',
        params: { session_key: 'stored-project', workspace_kind: 'projectless' },
      },
    ]);
  });

  it('creates a projectless session without forwarding cwd and keeps Hermes cwd private', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            session_id: 'projectless-session',
            stored_session_id: 'projectless-stored',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd(), profile_name: 'default' },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.createSession(7, { workspaceKind: 'projectless' })).resolves.toEqual({
      sessionId: 'projectless-session',
      storedSessionId: 'projectless-stored',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      profile: 'default',
    });

    expect(stub.requests).toContainEqual({
      method: 'session.create',
      params: { source: 'desktop', workspace_kind: 'projectless' },
    });
    expect(service.getOwnedSessionCwd(7, 'projectless-session')).toBe(process.cwd());
    expect(() => service.getOwnedProjectSessionCwd(7, 'projectless-session')).toThrow(
      /project workspace/i
    );
  });

  it('branches an owned projectless session through Hermes and keeps its private cwd out of the public result', async () => {
    const privateCwd = path.join(process.cwd(), 'managed-projectless', 'work');
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            session_id: 'parent-live',
            stored_session_id: 'parent-stored',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: privateCwd, profile_name: 'work' },
          };
        }
        if (method === 'session.branch') {
          return {
            session_id: 'branch-live',
            stored_session_id: 'branch-stored',
            parent: 'parent-stored',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: privateCwd, profile_name: 'work' },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeServiceImpl(stub.port);
    await service.createSession(7, { workspaceKind: 'projectless', profile: 'work' });

    await expect(service.branchSession(7, 'parent-live')).resolves.toEqual({
      sessionId: 'branch-live',
      storedSessionId: 'branch-stored',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      profile: 'work',
    });

    expect(stub.requests).toContainEqual({
      method: 'session.branch',
      params: { session_id: 'parent-live' },
    });
    expect(service.getOwnedSessionCwd(7, 'branch-live')).toBe(privateCwd);
  });

  it('resumes a listed inactive conversation before branching it', async () => {
    const stub = stubSupervisor();
    const privateCwd = process.cwd();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                id: 'parent-stored',
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.resume') {
          return {
            session_id: 'parent-resumed',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: privateCwd, profile_name: 'work' },
          };
        }
        if (method === 'session.branch') {
          return {
            session_id: 'branch-live',
            stored_session_id: 'branch-stored',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: privateCwd, profile_name: 'work' },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeServiceImpl(stub.port);
    const [listed] = await service.listSessions(7, { profile: 'work' });

    await expect(service.branchSession(7, listed!.sessionId)).resolves.toMatchObject({
      sessionId: 'branch-live',
      workspaceKind: 'projectless',
      profile: 'work',
    });
    expect(stub.requests).toContainEqual({
      method: 'session.resume',
      params: {
        session_id: 'parent-stored',
        omit_messages: true,
        source: 'desktop',
        profile: 'work',
      },
    });
    expect(stub.requests).toContainEqual({
      method: 'session.branch',
      params: { session_id: 'parent-resumed' },
    });
  });

  it.each([
    {
      name: 'workspace kind',
      parentInput: { workspaceKind: 'projectless' as const, profile: 'work' },
      parentCwd: '/managed/parent/work',
      branch: {
        workspace_kind: 'project',
        project_id: 'p-other',
        cwd: '/repo/other',
        info: { cwd: '/repo/other', profile_name: 'work' },
      },
      error: /workspace_kind/i,
    },
    {
      name: 'project identity',
      parentInput: {
        workspaceKind: 'project' as const,
        projectId: 'p-parent',
        cwd: process.cwd(),
        profile: 'work',
      },
      parentCwd: process.cwd(),
      branch: {
        workspace_kind: 'project',
        project_id: 'p-other',
        cwd: process.cwd(),
        info: { cwd: process.cwd(), profile_name: 'work' },
      },
      error: /project identity/i,
    },
    {
      name: 'Profile identity',
      parentInput: { workspaceKind: 'projectless' as const, profile: 'work' },
      parentCwd: '/managed/parent/work',
      branch: {
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        info: { cwd: '/managed/parent/work', profile_name: 'research' },
      },
      error: /Profile identity/i,
    },
    {
      name: 'project effective cwd',
      parentInput: {
        workspaceKind: 'project' as const,
        projectId: 'p-parent',
        cwd: process.cwd(),
        profile: 'work',
      },
      parentCwd: process.cwd(),
      branch: {
        workspace_kind: 'project',
        project_id: 'p-parent',
        cwd: path.dirname(process.cwd()),
        info: { cwd: path.dirname(process.cwd()), profile_name: 'work' },
      },
      error: /effective cwd/i,
    },
    {
      name: 'projectless effective cwd',
      parentInput: { workspaceKind: 'projectless' as const, profile: 'work' },
      parentCwd: '/managed/parent/work',
      branch: {
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        info: { cwd: '/managed/other/work', profile_name: 'work' },
      },
      error: /effective cwd/i,
    },
    {
      name: 'stored session id',
      parentInput: { workspaceKind: 'projectless' as const, profile: 'work' },
      parentCwd: '/managed/parent/work',
      branch: {
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        info: { cwd: '/managed/parent/work', profile_name: 'work' },
      },
      error: /stored_session_id/i,
    },
    {
      name: 'workspace fields',
      parentInput: { workspaceKind: 'projectless' as const, profile: 'work' },
      parentCwd: '/managed/parent/work',
      branch: {
        info: { cwd: '/managed/parent/work', profile_name: 'work' },
      },
      error: /workspace_kind/i,
    },
    {
      name: 'effective cwd field',
      parentInput: { workspaceKind: 'projectless' as const, profile: 'work' },
      parentCwd: '/managed/parent/work',
      branch: {
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        info: { profile_name: 'work' },
      },
      error: /effective session cwd/i,
    },
  ])('atomically discards a durable branch with invalid $name', async (testCase) => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          const project = testCase.parentInput.workspaceKind === 'project';
          return {
            session_id: 'parent-live',
            stored_session_id: 'parent-stored',
            workspace_kind: testCase.parentInput.workspaceKind,
            project_id: project ? testCase.parentInput.projectId : null,
            cwd: project ? testCase.parentInput.cwd : null,
            info: { cwd: testCase.parentCwd, profile_name: 'work' },
          };
        }
        if (method === 'session.branch') {
          return {
            session_id: 'rejected-branch-live',
            ...(testCase.name === 'stored session id'
              ? {}
              : { stored_session_id: 'rejected-branch-stored' }),
            ...testCase.branch,
          };
        }
        return { discarded: true };
      }
    );
    const service = createOriaCoreRuntimeServiceImpl(stub.port);
    await service.createSession(7, testCase.parentInput);

    await expect(service.branchSession(7, 'parent-live')).rejects.toThrow(testCase.error);

    expect(stub.requests).toContainEqual({
      method: 'session.branch.discard',
      params: { session_id: 'rejected-branch-live' },
    });
    expect(() => service.getOwnedSessionCwd(7, 'rejected-branch-live')).toThrow(/does not own/i);
  });

  it('discards a malformed named-Profile branch by stored id when Hermes omits its live id', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            session_id: 'parent-live',
            stored_session_id: 'parent-stored',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: '/managed/parent/work', profile_name: 'work' },
          };
        }
        if (method === 'session.branch') {
          return {
            stored_session_id: 'rejected-branch-stored',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: '/managed/parent/work', profile_name: 'work' },
          };
        }
        return { discarded: true };
      }
    );
    const service = createOriaCoreRuntimeServiceImpl(stub.port);
    await service.createSession(7, { workspaceKind: 'projectless', profile: 'work' });

    await expect(service.branchSession(7, 'parent-live')).rejects.toThrow(/session_id/i);

    expect(stub.requests).toContainEqual({
      method: 'session.branch.discard',
      params: { stored_session_id: 'rejected-branch-stored', profile: 'work' },
    });
  });

  it.each([
    {
      name: 'project',
      listed: {
        id: 'project-parent-stored',
        workspace_kind: 'project',
        project_id: 'p-parent',
        cwd: process.cwd(),
        profile: 'work',
      },
      resumedCwd: process.cwd(),
      branchCwd: path.dirname(process.cwd()),
    },
    {
      name: 'projectless',
      listed: {
        id: 'projectless-parent-stored',
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        profile: 'work',
      },
      resumedCwd: '/managed/parent/work',
      branchCwd: '/managed/other/work',
    },
  ])('rejects a cold-listed $name branch that changes effective cwd', async (testCase) => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') return { sessions: [testCase.listed] };
        if (method === 'session.resume') {
          return {
            session_id: `${testCase.name}-parent-live`,
            workspace_kind: testCase.listed.workspace_kind,
            project_id: testCase.listed.project_id,
            cwd: testCase.listed.cwd,
            info: { cwd: testCase.resumedCwd, profile_name: 'work' },
          };
        }
        if (method === 'session.branch') {
          return {
            session_id: `${testCase.name}-branch-live`,
            stored_session_id: `${testCase.name}-branch-stored`,
            workspace_kind: testCase.listed.workspace_kind,
            project_id: testCase.listed.project_id,
            cwd: testCase.listed.workspace_kind === 'project' ? testCase.branchCwd : null,
            info: { cwd: testCase.branchCwd, profile_name: 'work' },
          };
        }
        return { discarded: true };
      }
    );
    const service = createOriaCoreRuntimeServiceImpl(stub.port);
    const [listed] = await service.listSessions(7, { profile: 'work' });

    await expect(service.branchSession(7, listed!.sessionId)).rejects.toThrow(/effective cwd/i);
    expect(stub.requests).toContainEqual({
      method: 'session.branch.discard',
      params: { session_id: `${testCase.name}-branch-live` },
    });
  });

  it('closes a live Hermes session when its create response is malformed before ownership mutation', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            session_id: 'orphan-live',
            info: { cwd: process.cwd() },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.createSession(7, { workspaceKind: 'projectless' })).rejects.toThrow(
      /stored_session_id/i
    );

    expect(stub.requests).toContainEqual({
      method: 'session.close',
      params: { session_id: 'orphan-live' },
    });
    await expect(service.getHistory(7, 'orphan-live')).rejects.toThrow(/does not own/i);
  });

  it('closes a live managed Hermes session when its create response is malformed', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create')
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'managed-orphan-live',
          };
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.createManagedSession(7, {
        cwd: process.cwd(),
        gitCommonDir: process.cwd(),
        projectId: 'p_repo',
      })
    ).rejects.toThrow(/stored_session_id/i);

    expect(stub.requests).toContainEqual({
      method: 'session.close',
      params: { session_id: 'managed-orphan-live' },
    });
    await expect(service.getHistory(7, 'managed-orphan-live')).rejects.toThrow(/does not own/i);
  });

  it('closes a created session when Hermes contradicts the requested public workspace kind', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            session_id: 'mismatched-live',
            stored_session_id: 'mismatched-stored',
            workspace_kind: 'project',
            cwd: process.cwd(),
            info: { cwd: process.cwd() },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.createSession(7, { workspaceKind: 'projectless' })).rejects.toThrow(
      /mismatched workspace_kind/i
    );

    expect(stub.requests).toContainEqual({
      method: 'session.close',
      params: { session_id: 'mismatched-live' },
    });
    await expect(service.getHistory(7, 'mismatched-live')).rejects.toThrow(/does not own/i);
  });

  it('closes a created project session when Hermes contradicts its durable project identity', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            session_id: 'mismatched-project-live',
            stored_session_id: 'mismatched-project-stored',
            workspace_kind: 'project',
            project_id: 'wrong-project',
            cwd: process.cwd(),
            info: { cwd: process.cwd() },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.createSession(7, {
        workspaceKind: 'project',
        projectId: 'expected-project',
        cwd: process.cwd(),
      })
    ).rejects.toThrow(/project identity/i);

    expect(stub.requests).toContainEqual({
      method: 'session.close',
      params: { session_id: 'mismatched-project-live' },
    });
    await expect(service.getHistory(7, 'mismatched-project-live')).rejects.toThrow(/does not own/i);
  });

  it.each([
    {
      label: 'missing workspace kind',
      session: { id: 'missing-kind', cwd: process.cwd(), project_id: 'p_repo' },
    },
    {
      label: 'project missing durable project identity',
      session: { id: 'missing-project', workspace_kind: 'project', cwd: process.cwd() },
    },
    {
      label: 'projectless session exposing a public cwd',
      session: {
        id: 'projectless-cwd',
        workspace_kind: 'projectless',
        project_id: null,
        cwd: process.cwd(),
      },
    },
    {
      label: 'projectless session exposing a project identity',
      session: {
        id: 'projectless-project',
        workspace_kind: 'projectless',
        project_id: 'p_repo',
        cwd: null,
      },
    },
  ])(
    'rejects an out-of-date $label list row instead of inferring its scope',
    async ({ session }) => {
      const stub = stubSupervisor();
      stub.port.request.mockResolvedValue({ sessions: [session] });
      const service = createOriaCoreRuntimeServiceImpl(stub.port);

      await expect(service.listSessions(7)).rejects.toThrow(/out of date|repair/i);
    }
  );

  it('recovers project and projectless kinds authoritatively after an Electron service restart', async () => {
    const stub = stubSupervisor();
    const effectiveProjectlessCwd = process.cwd();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                id: 'stored-project',
                stored_session_id: 'stored-project',
                title: 'Project',
                workspace_kind: 'project',
                project_id: 'p_repo',
                cwd: process.cwd(),
              },
              {
                id: 'stored-projectless',
                stored_session_id: 'stored-projectless',
                title: 'Projectless',
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
              },
            ],
          };
        }
        if (method === 'session.resume') {
          const project = params.session_id === 'stored-project';
          return {
            session_id: project ? 'live-project' : 'live-projectless',
            workspace_kind: project ? 'project' : 'projectless',
            project_id: project ? 'p_repo' : null,
            cwd: project ? process.cwd() : null,
            info: { cwd: project ? process.cwd() : effectiveProjectlessCwd },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listSessions(11)).resolves.toEqual([
      expect.objectContaining({
        sessionId: 'stored-project',
        workspaceKind: 'project',
        projectId: 'p_repo',
        cwd: process.cwd(),
      }),
      expect.objectContaining({
        sessionId: 'stored-projectless',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
      }),
    ]);

    await service.activateSession(11, 'stored-project');
    expect(service.getOwnedProjectSessionCwd(11, 'stored-project')).toBe(process.cwd());
    await service.activateSession(11, 'stored-projectless');
    expect(service.getOwnedSessionCwd(11, 'stored-projectless')).toBe(effectiveProjectlessCwd);
    expect(() => service.getOwnedProjectSessionCwd(11, 'stored-projectless')).toThrow(
      /project workspace/i
    );
  });

  it('closes a resumed live session before rejecting a mismatched durable project identity', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                session_id: 'stored-project',
                workspace_kind: 'project',
                project_id: 'p_expected',
                cwd: process.cwd(),
              },
            ],
          };
        }
        if (method === 'session.resume') {
          return {
            session_id: 'resumed-wrong-project',
            workspace_kind: 'project',
            project_id: 'p_wrong',
            cwd: process.cwd(),
            info: { cwd: process.cwd() },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeServiceImpl(stub.port);

    await service.listSessions(12);
    await expect(service.activateSession(12, 'stored-project')).rejects.toThrow(
      /project identity/i
    );

    expect(stub.requests).toContainEqual({
      method: 'session.close',
      params: { session_id: 'resumed-wrong-project' },
    });
    await expect(service.getHistory(12, 'stored-project')).rejects.toThrow(/does not own/i);
  });

  it('never infers a public project kind from a private resumed fallback cwd', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.resume') {
          return {
            project_id: null,
            cwd: null,
            session_id: 'live-projectless',
            workspace_kind: 'projectless',
            info: { cwd: process.cwd() },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await service.activateSession(12, 'stored-projectless');

    expect(service.getOwnedSessionCwd(12, 'stored-projectless')).toBe(process.cwd());
    expect(() => service.getOwnedProjectSessionCwd(12, 'stored-projectless')).toThrow(
      /project workspace/i
    );
    await expect(
      service.resolvePreviewTarget(12, { sessionId: 'stored-projectless', target: '.' })
    ).rejects.toThrow(/outside.*session workspace|authorized products/i);
    await expect(
      service.resolvePreviewTarget(12, { sessionId: 'stored-projectless', target: './again.md' })
    ).rejects.toThrow(/outside.*session workspace|authorized products/i);
    await expect(
      service.resolvePreviewTarget(12, { sessionId: 'stored-projectless', target: './third.md' })
    ).rejects.toThrow(/outside.*session workspace|authorized products/i);
  });

  it('resolves http(s) URL targets for projectless sessions without a project workspace（B1 宿主化）', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.resume') {
          return {
            project_id: null,
            cwd: null,
            session_id: 'live-projectless',
            workspace_kind: 'projectless',
            info: { cwd: process.cwd() },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await service.activateSession(12, 'stored-projectless');

    await expect(
      service.resolvePreviewTarget(12, {
        sessionId: 'stored-projectless',
        target: 'https://example.com',
      })
    ).resolves.toMatchObject({ kind: 'url', url: 'https://example.com/' });
  });

  it.each(['close', 'release'] as const)(
    'keeps a projectless session projectless after %s and resume',
    async (action) => {
      const stub = stubSupervisor();
      const effectiveCwd = process.cwd();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.create') {
            return {
              workspace_kind: params.workspace_kind,
              project_id: params.workspace_kind === 'project' ? params.project_id : null,
              cwd: params.workspace_kind === 'project' ? params.cwd : null,
              session_id: 'projectless-live',
              stored_session_id: 'projectless-stored',
              info: { cwd: effectiveCwd },
            };
          }
          if (method === 'session.resume') {
            return {
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              session_id: 'projectless-resumed',
              info: { cwd: effectiveCwd },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await service.createSession(7, { workspaceKind: 'projectless' });
      if (action === 'close') await service.closeSession(7, 'projectless-live');
      else await service.releaseOwner(7);
      await service.activateSession(8, 'projectless-live');

      expect(service.getOwnedSessionCwd(8, 'projectless-live')).toBe(effectiveCwd);
      expect(() => service.getOwnedProjectSessionCwd(8, 'projectless-live')).toThrow(
        /project workspace/i
      );
    }
  );

  it('turn queue maps the complete authoritative snapshot and exact durable identity', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'shared-public',
                stored_session_id: 'stored-work',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
            session_id: 'live-work',
          };
        if (method.startsWith('session.queue.')) return { queue: authoritativeTurnQueue };
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const sessionId = await listNamedProfileTurnQueueSession(service);

    await expect(service.listTurnQueue(7, sessionId)).resolves.toEqual({
      profile: 'work',
      storedSessionId: 'stored-work',
      state: 'paused-by-stop',
      revision: 8,
      pauseReason: 'user-stopped',
      items: [
        {
          queueItemId: 'queue-1',
          position: 0,
          text: 'next task',
          status: 'dispatching',
          dispatchToken: 'dispatch-1',
          turnId: 'turn-1',
          createdAt: 1_786_407_600.25,
          updatedAt: 1_786_407_601.5,
        },
      ],
    });
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.queue.list',
      params: { session_id: 'live-work', profile: 'work' },
    });
  });

  it('hydrates a listed inactive durable queue without activating or dispatching', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'stored-work',
                stored_session_id: 'stored-work',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.queue.list') {
          if (params.stored_session_id !== 'stored-work' || params.profile !== 'work') {
            throw new OriaCoreJsonRpcError(4404, 'durable queue owner is missing');
          }
          return { queue: authoritativeTurnQueue };
        }
        throw new Error(`inactive hydration must not call ${method}`);
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(7, { profile: 'work' });

    await expect(service.listTurnQueue(7, listed!.sessionId)).resolves.toEqual(
      expect.objectContaining({
        profile: 'work',
        storedSessionId: 'stored-work',
        state: 'paused-by-stop',
      })
    );
    expect(stub.requests).toEqual([
      { method: 'session.list', params: { profile: 'work' } },
      { method: 'profiles.list', params: {} },
      {
        method: 'session.queue.list',
        params: { stored_session_id: 'stored-work', profile: 'work' },
      },
    ]);
  });

  it('hydrates a listed inactive default-Profile queue with its durable runtime owner', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'stored-default',
                stored_session_id: 'stored-default',
                profile: 'default',
              },
            ],
          };
        }
        if (method === 'session.queue.list') {
          return {
            queue: {
              ...authoritativeTurnQueue,
              profile: 'default',
              stored_session_id: 'stored-default',
            },
          };
        }
        throw new Error(`inactive hydration must not call ${method}`);
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(7);

    await expect(service.listTurnQueue(7, listed!.sessionId)).resolves.toEqual(
      expect.objectContaining({
        profile: 'default',
        storedSessionId: 'stored-default',
        state: 'paused-by-stop',
      })
    );
    expect(stub.requests).toEqual([
      { method: 'session.list', params: {} },
      { method: 'profiles.list', params: {} },
      {
        method: 'session.queue.list',
        params: { stored_session_id: 'stored-default', profile: 'default' },
      },
    ]);
  });

  it('turn queue routes through the live Gateway owner while validating the durable owner', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'stored-work',
                stored_session_id: 'stored-work',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
            session_id: 'live-work',
          };
        if (method === 'session.queue.list') {
          if (params.session_id !== 'live-work') {
            throw new OriaCoreJsonRpcError(4404, 'queue public session owner is missing');
          }
          return { queue: authoritativeTurnQueue };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(7, { profile: 'work' });
    await service.activateSession(7, listed!.sessionId);

    await expect(service.listTurnQueue(7, listed!.sessionId)).resolves.toEqual(
      expect.objectContaining({ profile: 'work', storedSessionId: 'stored-work' })
    );
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.queue.list',
      params: { session_id: 'live-work', profile: 'work' },
    });
  });

  it('routes a just-created stored queue lookup back through its live owner', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            session_id: 'created-public',
            stored_session_id: 'created-stored',
            info: { cwd: process.cwd(), profile_name: 'default' },
          };
        }
        if (method === 'session.queue.list') {
          if (params.session_id !== 'created-public' || params.profile !== 'default') {
            throw new OriaCoreJsonRpcError(4404, 'unknown stored session');
          }
          return {
            queue: {
              ...authoritativeTurnQueue,
              profile: 'default',
              stored_session_id: 'created-stored',
            },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const created = await service.createSession(7, { workspaceKind: 'projectless' });

    await expect(service.listTurnQueue(7, created.storedSessionId)).resolves.toEqual(
      expect.objectContaining({
        profile: 'default',
        storedSessionId: 'created-stored',
      })
    );
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.queue.list',
      params: { session_id: 'created-public', profile: 'default' },
    });
  });

  it('turn queue routes every mutation through the listed durable owner', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'shared-public',
                stored_session_id: 'stored-work',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
            session_id: 'live-work',
          };
        if (method.startsWith('session.queue.')) return { queue: authoritativeTurnQueue };
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const sessionId = await listNamedProfileTurnQueueSession(service);

    await service.enqueueTurn(7, {
      sessionId,
      text: 'next',
      idempotencyKey: 'request-1',
      expectedRevision: 0,
    });
    await service.editQueuedTurn(7, {
      sessionId,
      queueItemId: 'queue-1',
      text: 'edited',
      expectedRevision: 1,
    });
    await service.moveQueuedTurn(7, {
      sessionId,
      queueItemId: 'queue-1',
      direction: 'up',
      expectedRevision: 2,
    });
    await service.removeQueuedTurn(7, {
      sessionId,
      queueItemId: 'queue-1',
      expectedRevision: 3,
    });
    await service.sendQueuedTurnNow(7, {
      sessionId,
      queueItemId: 'queue-1',
      expectedRevision: 4,
    });
    await service.pauseTurnQueue(7, { sessionId, expectedRevision: 5 });
    await service.resumeTurnQueue(7, { sessionId, expectedRevision: 6 });

    expect(stub.requests.slice(-7)).toEqual([
      {
        method: 'session.queue.enqueue',
        params: {
          session_id: 'live-work',
          profile: 'work',
          text: 'next',
          idempotency_key: 'request-1',
          expected_revision: 0,
        },
      },
      {
        method: 'session.queue.edit',
        params: {
          session_id: 'live-work',
          profile: 'work',
          queue_item_id: 'queue-1',
          text: 'edited',
          expected_revision: 1,
        },
      },
      {
        method: 'session.queue.move',
        params: {
          session_id: 'live-work',
          profile: 'work',
          queue_item_id: 'queue-1',
          direction: 'up',
          expected_revision: 2,
        },
      },
      {
        method: 'session.queue.remove',
        params: {
          session_id: 'live-work',
          profile: 'work',
          queue_item_id: 'queue-1',
          expected_revision: 3,
        },
      },
      {
        method: 'session.queue.send_now',
        params: {
          session_id: 'live-work',
          profile: 'work',
          queue_item_id: 'queue-1',
          expected_revision: 4,
        },
      },
      {
        method: 'session.queue.pause',
        params: { session_id: 'live-work', profile: 'work', expected_revision: 5 },
      },
      {
        method: 'session.queue.resume',
        params: { session_id: 'live-work', profile: 'work', expected_revision: 6 },
      },
    ]);
  });

  it('turn queue rejects a renderer without listed or live ownership', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listTurnQueue(99, 'unrelated-session')).rejects.toThrow(/does not own/i);
    expect(stub.requests).toHaveLength(0);
  });

  it('turn queue rejects conflicting listed durable identities', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method !== 'session.list') return { queue: authoritativeTurnQueue };
        return {
          sessions: [
            {
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              session_id: 'ambiguous',
              stored_session_id: params.archived === 'only' ? 'stored-b' : 'stored-a',
              profile: null,
            },
          ],
        };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.listSessions(7);
    await service.listSessions(7, { archived: 'only' });

    await expect(service.listTurnQueue(7, 'ambiguous')).rejects.toThrow(/conflicting/i);
    expect(stub.requests.map(({ method }) => method)).toEqual([
      'session.list',
      'profiles.list',
      'session.list',
      'profiles.list',
    ]);
  });

  it('turn queue rejects a malformed authoritative snapshot', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'shared-public',
                stored_session_id: 'stored-work',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
            session_id: 'live-work',
          };
        return { queue: { ...authoritativeTurnQueue, revision: -1 } };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const sessionId = await listNamedProfileTurnQueueSession(service);

    await expect(service.listTurnQueue(7, sessionId)).rejects.toThrow(/invalid.*queue/i);
  });

  it.each([
    ['named Profile mismatch', { profile: 'other', stored_session_id: 'stored-work' }],
    ['stored session mismatch', { profile: 'work', stored_session_id: 'stored-other' }],
  ])(
    'turn queue rejects a snapshot returned for a different durable owner: %s',
    async (_, owner) => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'shared-public',
                  stored_session_id: 'stored-work',
                  profile: 'work',
                },
              ],
            };
          }
          if (method === 'session.resume')
            return {
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              info: { cwd: process.cwd() },
              session_id: 'live-work',
            };
          return { queue: { ...authoritativeTurnQueue, ...owner } };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      const sessionId = await listNamedProfileTurnQueueSession(service);

      await expect(service.listTurnQueue(7, sessionId)).rejects.toThrow(/owner/i);
    }
  );

  it('turn queue revision conflicts expose the validated latest camelCase snapshot', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'shared-public',
                stored_session_id: 'stored-work',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
            session_id: 'live-work',
          };
        throw new OriaCoreJsonRpcError(4409, 'queue revision changed', {
          kind: 'turn_queue_revision_conflict',
          queue: authoritativeTurnQueue,
        });
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const sessionId = await listNamedProfileTurnQueueSession(service);

    await expect(
      service.enqueueTurn(7, {
        sessionId,
        text: 'next',
        idempotencyKey: 'request-1',
        expectedRevision: 7,
      })
    ).rejects.toMatchObject({
      name: 'OriaCoreTurnQueueConflictError',
      kind: 'turn_queue_revision_conflict',
      queue: {
        profile: 'work',
        storedSessionId: 'stored-work',
        state: 'paused-by-stop',
        revision: 8,
        pauseReason: 'user-stopped',
        items: [expect.objectContaining({ queueItemId: 'queue-1', dispatchToken: 'dispatch-1' })],
      },
    });
  });

  it('turn queue revision conflicts accept the durable default Profile for a public default owner', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'stored-default',
                stored_session_id: 'stored-default',
                profile: 'default',
              },
            ],
          };
        }
        throw new OriaCoreJsonRpcError(4409, 'queue revision changed', {
          kind: 'turn_queue_revision_conflict',
          queue: {
            ...authoritativeTurnQueue,
            profile: 'default',
            stored_session_id: 'stored-default',
          },
        });
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(7);

    await expect(
      service.pauseTurnQueue(7, { sessionId: listed!.sessionId, expectedRevision: 7 })
    ).rejects.toMatchObject({
      name: 'OriaCoreTurnQueueConflictError',
      kind: 'turn_queue_revision_conflict',
      queue: {
        profile: 'default',
        storedSessionId: 'stored-default',
      },
    });
  });

  it('turn queue revision conflicts reject a latest snapshot from another durable owner', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'shared-public',
                stored_session_id: 'stored-work',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
            session_id: 'live-work',
          };
        throw new OriaCoreJsonRpcError(4409, 'queue revision changed', {
          kind: 'turn_queue_revision_conflict',
          queue: { ...authoritativeTurnQueue, stored_session_id: 'stored-other' },
        });
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const sessionId = await listNamedProfileTurnQueueSession(service);

    await expect(service.pauseTurnQueue(7, { sessionId, expectedRevision: 7 })).rejects.toThrow(
      /different durable owner/i
    );
  });

  it('steer receipt preserves accepted and rejected Hermes outcomes', async () => {
    const stub = stubSupervisor();
    let accepted = true;
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create')
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 's1',
            stored_session_id: 's1',
          };
        if (method === 'session.steer') {
          return { status: accepted ? 'queued' : 'rejected', text: params.text };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.steer(7, { sessionId: 's1', text: 'correct it' })).resolves.toEqual({
      accepted: true,
      status: 'queued',
    });
    accepted = false;
    await expect(service.steer(7, { sessionId: 's1', text: 'try again' })).resolves.toEqual({
      accepted: false,
      status: 'rejected',
      reason: expect.any(String),
    });
  });

  it('interrupt receipt preserves the authoritative paused queue snapshot', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create')
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 's1',
            stored_session_id: 's1',
          };
        if (method === 'session.interrupt') {
          return {
            status: 'interrupted',
            queue: {
              ...authoritativeTurnQueue,
              profile: null,
              stored_session_id: 's1',
            },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.interrupt(7, 's1')).resolves.toEqual({
      accepted: true,
      status: 'interrupted',
      queue: expect.objectContaining({
        profile: null,
        storedSessionId: 's1',
        state: 'paused-by-stop',
        revision: 8,
      }),
    });
  });

  it('fences the standard Gateway interrupt to the execution observed by the desktop', async () => {
    const stub = stubSupervisor();
    const defaultRequest = stub.port.request.getMockImplementation()!;
    stub.port.request.mockImplementation(async (method, params) => {
      if (method !== 'session.interrupt') return defaultRequest(method, params);
      stub.requests.push({ method, params });
      return {
        ref: { profile_id: 'fixture-profile', session_id: 's1' },
        execution_generation: 9,
        execution_state: 'running',
      };
    });
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(7, { workspaceKind: 'projectless' });
    const forwardedEvents: Array<{ execution_generation?: number }> = [];
    service.onEvent((event) => forwardedEvents.push(event));
    stub.emitEvent({
      type: 'message.start',
      session_id: 's1',
      execution_generation: 9,
      payload: {},
    });
    expect(forwardedEvents.at(-1)?.execution_generation).toBe(9);
    await expect(service.interrupt(7, 's1')).resolves.toMatchObject({
      accepted: true,
      status: 'interrupted',
    });
    expect(stub.requests.at(-1)).toMatchObject({
      method: 'session.interrupt',
      params: { session_id: 's1', execution_generation: 9, pause_desktop_queue: true },
    });
  });

  it('fresh launch-profile interrupt accepts the Gateway canonical default queue owner', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            session_id: 'fresh-live',
            stored_session_id: 'fresh-stored',
            info: { profile_name: 'default' },
          };
        }
        if (method === 'session.interrupt') {
          return {
            status: 'interrupted',
            queue: {
              ...authoritativeTurnQueue,
              profile: 'default',
              stored_session_id: 'fresh-stored',
            },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.interrupt(7, 'fresh-live')).resolves.toEqual({
      accepted: true,
      status: 'interrupted',
      queue: expect.objectContaining({
        profile: 'default',
        storedSessionId: 'fresh-stored',
        revision: 8,
      }),
    });
  });

  it('turn queue events expose only the validated camelCase authoritative snapshot', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: unknown[] = [];
    service.onEvent((event) => events.push(event));
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    stub.emitEvent({
      type: 'session.queue.updated',
      session_id: 's1',
      payload: { ...authoritativeTurnQueue, profile: null, stored_session_id: 's1' },
    });

    expect(events).toEqual([
      expect.objectContaining({
        ownerId: 7,
        type: 'session.queue.updated',
        session_id: 's1',
        payload: expect.objectContaining({
          profile: null,
          storedSessionId: 's1',
          state: 'paused-by-stop',
          revision: 8,
          pauseReason: 'user-stopped',
          items: [expect.objectContaining({ queueItemId: 'queue-1', dispatchToken: 'dispatch-1' })],
        }),
      }),
    ]);
  });

  it('matches default queue event aliases without admitting another Profile or durable session', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: unknown[] = [];
    service.onEvent((event) => events.push(event));
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });
    for (const [profile, storedSessionId] of [
      ['review', 's1'],
      ['default', 'foreign'],
      ['default', 's1'],
    ]) {
      stub.emitEvent({
        type: 'session.queue.updated',
        session_id: 's1',
        payload: { ...authoritativeTurnQueue, profile, stored_session_id: storedSessionId },
      });
    }
    expect(events).toEqual([
      expect.objectContaining({
        ownerId: 7,
        type: 'session.queue.updated',
        session_id: 's1',
        payload: expect.objectContaining({
          profile: 'default',
          storedSessionId: 's1',
          revision: 8,
        }),
      }),
    ]);
  });

  it('fresh launch-profile queue events use the Gateway canonical default owner before listing', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            session_id: 'fresh-live',
            stored_session_id: 'fresh-stored',
            info: { profile_name: 'default' },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const events: unknown[] = [];
    service.onEvent((event) => events.push(event));
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    stub.emitEvent({
      type: 'session.queue.updated',
      session_id: 'fresh-live',
      payload: {
        ...authoritativeTurnQueue,
        profile: 'default',
        stored_session_id: 'fresh-stored',
      },
    });

    expect(events).toEqual([
      expect.objectContaining({
        ownerId: 7,
        type: 'session.queue.updated',
        session_id: 'fresh-live',
        payload: expect.objectContaining({
          profile: 'default',
          storedSessionId: 'fresh-stored',
        }),
      }),
    ]);
  });

  it('resolves a recovered durable owner from the same renderer authoritative session list', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, _params: Record<string, unknown>) => {
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                id: 'fake-stored-3',
                stored_session_id: 'fake-stored-3',
                profile: null,
                title: 'Recovered worktree task',
              },
            ],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await service.listSessions(1);

    await expect(service.resolveManagedSessionOwner(1, 'fake-stored-3')).resolves.toEqual({
      profile: null,
      storedSessionId: 'fake-stored-3',
    });
    await expect(service.resolveManagedSessionOwner(2, 'fake-stored-3')).rejects.toThrow(
      /does not own/i
    );
    await expect(service.resolveManagedSessionOwner(1, 'unrelated-stored')).rejects.toThrow(
      /does not own/i
    );
  });

  it('preserves the authoritative recovered profile and stored identity exactly', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(async (method: string) => {
      if (method === 'session.list') {
        return {
          sessions: [
            {
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              id: 'work-stored-3',
              stored_session_id: 'work-stored-3',
              profile: 'work',
            },
          ],
        };
      }
      return { accepted: true };
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await service.listSessions(1, { profile: 'work' });

    await expect(
      service.resolveManagedSessionOwner(1, 'oria-core-profile:work:work-stored-3')
    ).resolves.toEqual({
      profile: 'work',
      storedSessionId: 'work-stored-3',
    });
  });

  it('retains active recovered authority when archived-only refreshes empty', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (method !== 'session.list') return { accepted: true };
        if (params.archived === 'only') return { sessions: [] };
        return {
          sessions: [
            {
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              id: 'fake-stored-3',
              stored_session_id: 'fake-stored-3',
              profile: null,
            },
          ],
        };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await service.listSessions(1, { archived: 'exclude' });
    await service.listSessions(1, { archived: 'only' });

    await expect(service.resolveManagedSessionOwner(1, 'fake-stored-3')).resolves.toEqual({
      profile: null,
      storedSessionId: 'fake-stored-3',
    });
  });

  it('keeps default, named-profile, and archived views in independent authority scopes', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (method !== 'session.list') return { accepted: true };
        if (params.profile === 'work') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                id: 'work-stored',
                stored_session_id: 'work-stored',
                profile: 'work',
              },
            ],
          };
        }
        if (params.archived === 'only') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                id: 'archived-default',
                stored_session_id: 'archived-default',
                profile: null,
              },
            ],
          };
        }
        return {
          sessions: [
            {
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              id: 'active-default',
              stored_session_id: 'active-default',
              profile: null,
            },
          ],
        };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await service.listSessions(1);
    await service.listSessions(1, { profile: 'work' });
    await service.listSessions(1, { archived: 'only' });

    await expect(service.resolveManagedSessionOwner(1, 'active-default')).resolves.toEqual({
      profile: null,
      storedSessionId: 'active-default',
    });
    await expect(
      service.resolveManagedSessionOwner(1, 'oria-core-profile:work:work-stored')
    ).resolves.toEqual({
      profile: 'work',
      storedSessionId: 'work-stored',
    });
    await expect(service.resolveManagedSessionOwner(1, 'archived-default')).resolves.toEqual({
      profile: null,
      storedSessionId: 'archived-default',
    });
  });

  it('searches semantic archives with exact durable ids grouped by authoritative profile', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'public-launch',
            stored_session_id: 'stored-launch',
          };
        }
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'shared-public',
                stored_session_id: 'stored-shared',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.semantic_archive.search') {
          return {
            matches: [
              {
                archive_id: 'archive-shared',
                logical_session_id: 'stored-shared',
                searchable_text: 'provider migration',
                generated_at: 1_786_407_600,
              },
              {
                archive_id: 'archive-unrequested',
                logical_session_id: 'not-requested',
                searchable_text: 'provider migration',
                generated_at: 1_786_407_601,
              },
            ],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await service.createSession(41, {
      projectId: 'fixture-project',
      workspaceKind: 'project',
      cwd: process.cwd(),
      profile: 'work',
    });
    await service.listSessions(41, { archived: 'only' });

    await expect(
      service.searchSemanticArchives(41, {
        query: 'provider migration',
        sessionIds: ['public-launch', 'oria-core-profile:work:shared-public'],
      })
    ).resolves.toEqual({
      matchedSessionIds: ['oria-core-profile:work:shared-public'],
      failed: [],
    });
    expect(stub.requests).toContainEqual({
      method: 'session.semantic_archive.search',
      params: {
        query: 'provider migration',
        limit: 2,
        profile: 'work',
        session_ids: ['stored-launch', 'stored-shared'],
      },
    });
  });

  it('filters semantic archive candidates before the Gateway result limit', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'candidate-public',
                stored_session_id: 'candidate-stored',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.semantic_archive.search') {
          return {
            matches: params.session_ids
              ? [
                  {
                    archive_id: 'candidate-archive',
                    logical_session_id: 'candidate-stored',
                    searchable_text: 'provider migration candidate',
                    generated_at: 1,
                  },
                ]
              : [
                  {
                    archive_id: 'newer-distractor',
                    logical_session_id: 'not-requested',
                    searchable_text: 'provider migration distractor',
                    generated_at: 2,
                  },
                ],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.listSessions(41, { archived: 'only', profile: 'work' });

    await expect(
      service.searchSemanticArchives(41, {
        query: 'provider migration',
        sessionIds: ['oria-core-profile:work:candidate-public'],
      })
    ).resolves.toEqual({
      matchedSessionIds: ['oria-core-profile:work:candidate-public'],
      failed: [],
    });
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.semantic_archive.search',
      params: {
        query: 'provider migration',
        limit: 1,
        profile: 'work',
        session_ids: ['candidate-stored'],
      },
    });
  });

  it('preserves healthy profile matches and reports failed profile candidates', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return params.profile === 'offline'
            ? {
                sessions: [
                  {
                    workspace_kind: 'projectless',
                    project_id: null,
                    cwd: null,
                    session_id: 'offline-public',
                    stored_session_id: 'offline-stored',
                    profile: 'offline',
                  },
                ],
              }
            : {
                sessions: [
                  {
                    workspace_kind: 'projectless',
                    project_id: null,
                    cwd: null,
                    session_id: 'healthy-public',
                    stored_session_id: 'healthy-stored',
                    profile: null,
                  },
                ],
              };
        }
        if (method === 'session.semantic_archive.search') {
          if (params.profile === 'offline') {
            throw new OriaCoreJsonRpcError(4007, 'profile unavailable');
          }
          return {
            matches: [
              {
                archive_id: 'healthy-archive',
                logical_session_id: 'healthy-stored',
                searchable_text: 'provider migration',
                generated_at: 1,
              },
            ],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.listSessions(41, { archived: 'only' });
    await service.listSessions(41, { archived: 'only', profile: 'offline' });

    await expect(
      service.searchSemanticArchives(41, {
        query: 'provider migration',
        sessionIds: ['healthy-public', 'oria-core-profile:offline:offline-public'],
      })
    ).resolves.toEqual({
      matchedSessionIds: ['healthy-public'],
      failed: [
        {
          profile: 'offline',
          sessionIds: ['oria-core-profile:offline:offline-public'],
          error: 'profile unavailable',
        },
      ],
    });
  });

  it('searches semantic archives fail closed before Gateway access for unowned public ids', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'known',
                stored_session_id: 'stored-known',
                profile: 'work',
              },
            ],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.listSessions(41, { archived: 'only' });
    const before = stub.requests.length;

    await expect(
      service.searchSemanticArchives(42, {
        query: 'provider migration',
        sessionIds: ['oria-core-profile:work:known'],
      })
    ).rejects.toThrow(/does not own/i);
    await expect(
      service.searchSemanticArchives(41, {
        query: 'provider migration',
        sessionIds: ['unknown-public'],
      })
    ).rejects.toThrow(/does not own/i);
    expect(stub.requests).toHaveLength(before);
  });

  it('searches semantic archives without leaking same durable ids across profiles', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return params.profile === 'work'
            ? {
                sessions: [
                  {
                    workspace_kind: 'projectless',
                    project_id: null,
                    cwd: null,
                    session_id: 'shared',
                    stored_session_id: 'shared',
                    profile: 'work',
                  },
                ],
              }
            : {
                sessions: [
                  {
                    workspace_kind: 'projectless',
                    project_id: null,
                    cwd: null,
                    session_id: 'shared',
                    stored_session_id: 'shared',
                    profile: null,
                  },
                ],
              };
        }
        if (method === 'session.semantic_archive.search') {
          return {
            matches:
              params.profile === 'work'
                ? [
                    {
                      archive_id: 'archive-work',
                      logical_session_id: 'shared',
                      searchable_text: 'provider migration',
                      generated_at: 1_786_407_600,
                    },
                  ]
                : [],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.listSessions(41, { archived: 'only' });
    await service.listSessions(41, { archived: 'only', profile: 'work' });

    await expect(
      service.searchSemanticArchives(41, {
        query: 'provider migration',
        sessionIds: ['shared', 'oria-core-profile:work:shared'],
      })
    ).resolves.toEqual({
      matchedSessionIds: ['oria-core-profile:work:shared'],
      failed: [],
    });
    expect(stub.requests.slice(-2)).toEqual([
      {
        method: 'session.semantic_archive.search',
        params: { query: 'provider migration', limit: 1, session_ids: ['shared'] },
      },
      {
        method: 'session.semantic_archive.search',
        params: {
          query: 'provider migration',
          limit: 1,
          profile: 'work',
          session_ids: ['shared'],
        },
      },
    ]);
  });

  it('preserves live search profile after another renderer lists the same id in launch', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'shared',
            stored_session_id: 'shared',
          };
        }
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'shared',
                stored_session_id: 'shared',
                profile: null,
              },
            ],
          };
        }
        if (method === 'session.semantic_archive.search') {
          return {
            matches: [
              {
                archive_id: 'archive-work',
                logical_session_id: 'shared',
                searchable_text: 'provider migration',
                generated_at: 1_786_407_600,
              },
            ],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(41, {
      projectId: 'fixture-project',
      workspaceKind: 'project',
      cwd: process.cwd(),
      profile: 'work',
    });
    await service.listSessions(42, { archived: 'only' });

    await expect(
      service.searchSemanticArchives(41, {
        query: 'provider migration',
        sessionIds: ['shared'],
      })
    ).resolves.toEqual({ matchedSessionIds: ['shared'], failed: [] });
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.semantic_archive.search',
      params: {
        query: 'provider migration',
        limit: 1,
        profile: 'work',
        session_ids: ['shared'],
      },
    });
  });

  it('revokes a disappeared recovered row only when its own query scope refreshes', async () => {
    const stub = stubSupervisor();
    let activeRows = [
      {
        id: 'stale-active',
        stored_session_id: 'stale-active',
        profile: null,
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
      },
    ];
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (method !== 'session.list') return { accepted: true };
        if (params.archived === 'only') return { sessions: [] };
        return { sessions: activeRows };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await service.listSessions(1, { archived: 'exclude' });
    await service.listSessions(1, { archived: 'only' });
    await expect(service.resolveManagedSessionOwner(1, 'stale-active')).resolves.toBeDefined();

    activeRows = [];
    await service.listSessions(1, { archived: 'exclude' });

    await expect(service.resolveManagedSessionOwner(1, 'stale-active')).rejects.toThrow(
      /does not own/i
    );
  });

  it('does not restore a released owner from a late cross-profile session listing', async () => {
    const stub = stubSupervisor();
    let finish!: (value: unknown) => void;
    const delayed = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (method === 'profiles.list') return richProfilesList('default', 'work');
        if (method === 'session.list' && params.profile === 'work') {
          markStarted();
          return delayed;
        }
        return { sessions: [] };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const pending = service.listSessions(5);
    await started;
    await service.releaseOwner(5);
    finish({
      sessions: [
        {
          id: 'private',
          stored_session_id: 'private',
          profile: 'work',
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
        },
      ],
    });
    await expect(pending).rejects.toThrow(/invalidated after release/);
    await expect(
      service.resolveManagedSessionOwner(5, 'oria-core-profile:work:private')
    ).rejects.toThrow(/does not own/i);
  });

  it('releaseOwner clears recovered authority from every query scope', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (method !== 'session.list') return { accepted: true };
        return {
          sessions: [
            params.profile === 'work'
              ? {
                  id: 'work-stored',
                  stored_session_id: 'work-stored',
                  profile: 'work',
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                }
              : {
                  id: 'default-stored',
                  stored_session_id: 'default-stored',
                  profile: null,
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                },
          ],
        };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.listSessions(1);
    await service.listSessions(1, { profile: 'work' });

    await service.releaseOwner(1);

    await expect(service.resolveManagedSessionOwner(1, 'default-stored')).rejects.toThrow(
      /does not own/i
    );
    await expect(service.resolveManagedSessionOwner(1, 'work-stored')).rejects.toThrow(
      /does not own/i
    );
  });

  it('maps the authoritative profile catalog without treating default as a named profile', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue(richProfilesList('default', 'work', 'research'));
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listProfiles(7)).resolves.toEqual(['work', 'research']);
    expect(stub.port.request).toHaveBeenCalledWith('profiles.list', {});
  });

  it('projects active profile context from Hermes profile authority', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'profiles.list') return richProfilesList('default', 'work', 'research');
        if (method === 'newcc.profiles.active.get') return { active: 'work' };
        return {};
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.getProfileContext(7)).resolves.toEqual({
      activeProfile: 'work',
      profiles: [
        { name: 'Default', profile: null, isDefault: true },
        { name: 'work', profile: 'work', isDefault: false },
        { name: 'research', profile: 'research', isDefault: false },
      ],
    });
    expect(stub.requests).toEqual([
      { method: 'profiles.list', params: {} },
      { method: 'newcc.profiles.active.get', params: {} },
    ]);
  });

  it('sets the active profile through runtime default normalization and validates the ack', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'newcc.profiles.active.set') return { active: 'default' };
        if (method === 'profiles.list') return richProfilesList('default', 'work');
        if (method === 'newcc.profiles.active.get') return { active: 'default' };
        return {};
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.setActiveProfile(7, { profile: null })).resolves.toEqual({
      activeProfile: null,
      profiles: [
        { name: 'Default', profile: null, isDefault: true },
        { name: 'work', profile: 'work', isDefault: false },
      ],
    });
    expect(stub.requests[0]).toEqual({
      method: 'newcc.profiles.active.set',
      params: { profile: 'default' },
    });
  });

  it('rejects malformed profile context rows and mismatched set acknowledgements', async () => {
    const malformed = stubSupervisor();
    malformed.port.request.mockImplementation(async (method: string) => {
      if (method === 'profiles.list') return richProfilesList('default', 'work', 'work');
      if (method === 'newcc.profiles.active.get') return { active: 'work' };
      return {};
    });
    await expect(createOriaCoreRuntimeService(malformed.port).getProfileContext(7)).rejects.toThrow(
      /profiles\[2\]\.name.*duplicate/i
    );

    const mismatched = stubSupervisor();
    mismatched.port.request.mockImplementation(async (method: string) => {
      if (method === 'newcc.profiles.active.set') return { active: 'work' };
      return {};
    });
    await expect(
      createOriaCoreRuntimeService(mismatched.port).setActiveProfile(7, { profile: null })
    ).rejects.toThrow(/active profile acknowledgement/i);
  });

  it('reads the default page once for a scoped refresh and keeps aggregate fan-out for Bots', async () => {
    const stub = stubSupervisor();
    const queries: unknown[] = [];
    stub.port.request.mockImplementation(async (method, params) => {
      if (method === 'profiles.list') return richProfilesList('default', 'work');
      if (method === 'session.list') queries.push(params);
      return { sessions: [] };
    });
    const service = createOriaCoreRuntimeService(stub.port);
    await service.listSessions(7, { archived: 'exclude', profile: null });
    await service.listSessions(7, { archived: 'exclude', profile: 'work' });
    expect(queries).toEqual([{ archived: 'exclude' }, { archived: 'exclude', profile: 'work' }]);
    queries.length = 0;
    await service.listSessions(7, { archived: 'include' });
    expect(queries).toEqual([{ archived: 'include' }, { archived: 'include', profile: 'work' }]);
  });

  it('normalizes runtime default in the strict Profile catalog', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, _params: Record<string, unknown>) => {
        if (method === 'newcc.profiles.catalog') {
          return {
            profiles: [
              {
                name: 'default',
                path: '/profiles/default',
                is_default: true,
                gateway_running: false,
                model: null,
                provider: null,
                skill_count: 0,
                description: '',
                description_auto: false,
              },
              {
                name: 'work',
                path: '/profiles/work',
                is_default: false,
                gateway_running: true,
                model: 'claude-sonnet',
                provider: 'anthropic',
                skill_count: 3,
                description: 'Build software',
                description_auto: true,
              },
            ],
          };
        }
        if (method === 'newcc.profiles.active.get') return { active: 'default' };
        return {};
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.getProfileCatalog(7)).resolves.toEqual({
      activeProfile: null,
      profiles: [
        {
          name: 'Default',
          profile: null,
          isDefault: true,
          path: '/profiles/default',
          gatewayRunning: false,
          model: null,
          provider: null,
          skillCount: 0,
          description: '',
          descriptionAuto: false,
        },
        {
          name: 'work',
          profile: 'work',
          isDefault: false,
          path: '/profiles/work',
          gatewayRunning: true,
          model: 'claude-sonnet',
          provider: 'anthropic',
          skillCount: 3,
          description: 'Build software',
          descriptionAuto: true,
        },
      ],
    });
  });

  it('maps the strict secret-free messaging inventory and normalizes runtime Default', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: 'default',
      pending_pairing_count: 2,
      platforms: [
        {
          id: 'feishu',
          name: 'Feishu / Lark',
          enabled: true,
          configured: true,
          state: 'connected',
          gateway_running: true,
          error_message: null,
          restart_generation: null,
          fields: [
            {
              key: 'app_secret',
              label: 'App secret',
              description: 'See https://example.invalid/help',
              required: true,
              advanced: false,
              is_set: true,
            },
          ],
        },
      ],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listMessagingPlatforms(7, { profile: null })).resolves.toEqual({
      profile: null,
      pendingPairingCount: 2,
      platforms: [
        {
          id: 'feishu',
          name: 'Feishu / Lark',
          enabled: true,
          configured: true,
          state: 'connected',
          gatewayRunning: true,
          errorMessage: null,
          restartGeneration: null,
          fields: [
            {
              key: 'app_secret',
              label: 'App secret',
              description: 'See https://example.invalid/help',
              required: true,
              advanced: false,
              isSet: true,
            },
          ],
        },
      ],
    });
    expect(stub.port.request).toHaveBeenCalledWith('messaging.platforms.list', {
      profile: 'default',
    });
  });

  it.each([
    {
      label: 'catalog field',
      mutate: (value: Record<string, any>) => ({ ...value, secret: 'must-not-cross' }),
    },
    {
      label: 'platform field',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [{ ...value.platforms[0], docs_url: 'https://example.invalid' }],
      }),
    },
    {
      label: 'credential value',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          {
            ...value.platforms[0],
            fields: [{ ...value.platforms[0].fields[0], value: 'secret' }],
          },
        ],
      }),
    },
    {
      label: 'raw env field key',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          {
            ...value.platforms[0],
            fields: [{ ...value.platforms[0].fields[0], key: 'FEISHU_APP_SECRET' }],
          },
        ],
      }),
    },
    {
      label: 'sensitive runtime error',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          {
            ...value.platforms[0],
            error_message: 'failed reading /tmp/profiles/work/.env: token=private',
          },
        ],
      }),
    },
    {
      label: 'delimited runtime path',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          { ...value.platforms[0], error_message: 'open(/tmp/profiles/work/.env) failed' },
        ],
      }),
    },
    {
      label: 'UNC runtime path',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          {
            ...value.platforms[0],
            error_message: String.raw`path:\\server\share\profiles\work\.env`,
          },
        ],
      }),
    },
    {
      label: 'credential-shaped runtime error',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          { ...value.platforms[0], error_message: 'connection rejected for xoxb-private-value' },
        ],
      }),
    },
    {
      label: 'raw env field description',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          {
            ...value.platforms[0],
            fields: [{ ...value.platforms[0].fields[0], description: 'Use MATRIX_ACCESS_TOKEN' }],
          },
        ],
      }),
    },
    {
      label: 'filesystem path field description',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          {
            ...value.platforms[0],
            fields: [{ ...value.platforms[0].fields[0], description: 'Read ~/private/token' }],
          },
        ],
      }),
    },
    {
      label: 'UNC field description',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          {
            ...value.platforms[0],
            fields: [
              {
                ...value.platforms[0].fields[0],
                description: String.raw`path:\\server\share\private\token`,
              },
            ],
          },
        ],
      }),
    },
    {
      label: 'credential-shaped field description',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [
          {
            ...value.platforms[0],
            fields: [
              {
                ...value.platforms[0].fields[0],
                description: 'Paste xoxb-private-value here',
              },
            ],
          },
        ],
      }),
    },
    {
      label: 'noncanonical runtime state',
      mutate: (value: Record<string, any>) => ({
        ...value,
        platforms: [{ ...value.platforms[0], state: '/tmp/private-state' }],
      }),
    },
  ])('rejects an unexpected messaging $label', async ({ mutate }) => {
    const valid = {
      profile: 'work',
      pending_pairing_count: 0,
      platforms: [
        {
          id: 'feishu',
          name: 'Feishu / Lark',
          enabled: true,
          configured: true,
          state: null,
          gateway_running: false,
          error_message: null,
          restart_generation: null,
          fields: [
            {
              key: 'app_secret',
              label: 'App secret',
              description: '',
              required: true,
              advanced: false,
              is_set: true,
            },
          ],
        },
      ],
    };
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue(mutate(valid));

    await expect(
      createOriaCoreRuntimeService(stub.port).listMessagingPlatforms(7, { profile: 'work' })
    ).rejects.toThrow(/invalid messaging/i);
  });

  it('forwards only fixed Profile-scoped messaging mutations and maps exact identities', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(async (method, params) => {
      stub.requests.push({ method, params });
      if (method === 'messaging.platforms.update') {
        return {
          ok: true,
          profile: 'work',
          platform: 'feishu',
          generation: '0123456789abcdef',
        };
      }
      if (method === 'messaging.gateway.restart') {
        return {
          ok: true,
          profile: 'work',
          platform: 'feishu',
          generation: '0123456789abcdef',
        };
      }
      if (method === 'messaging.platforms.test') {
        return {
          ok: true,
          profile: 'work',
          platform: 'feishu',
          state: 'connected',
          message: 'Channel is connected.',
        };
      }
      if (method === 'messaging.pairing.list') {
        return {
          profile: 'work',
          pending: [
            {
              platform: 'feishu',
              request_id: 'a1b2c3d4e5f60718',
              user_id: 'work-user',
              user_name: 'Bee',
            },
          ],
          approved: [],
        };
      }
      if (method === 'messaging.pairing.approve') {
        return {
          ok: true,
          profile: 'work',
          platform: 'feishu',
          request_id: 'a1b2c3d4e5f60718',
          user_id: 'work-user',
        };
      }
      return { ok: true, profile: 'work', platform: 'feishu', user_id: 'work-user' };
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const request = {
      profile: 'work',
      platform: 'feishu',
      requestId: 'a1b2c3d4e5f60718',
      userId: 'work-user',
      userName: 'Bee',
    } as const;

    await expect(
      service.updateMessagingPlatform(7, {
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: { app_secret: 'service-secret-sentinel' },
        clearFields: [],
      })
    ).resolves.toEqual({
      ok: true,
      profile: 'work',
      platformId: 'feishu',
      generation: '0123456789abcdef',
    });
    await expect(
      service.restartMessagingPlatform(7, {
        profile: 'work',
        platformId: 'feishu',
        generation: '0123456789abcdef',
      })
    ).resolves.toEqual({
      ok: true,
      profile: 'work',
      platformId: 'feishu',
      generation: '0123456789abcdef',
    });
    await expect(
      service.testMessagingPlatform(7, { profile: 'work', platformId: 'feishu' })
    ).resolves.toEqual({
      ok: true,
      profile: 'work',
      platformId: 'feishu',
      state: 'connected',
      message: 'Channel is connected.',
    });
    await expect(service.listMessagingPairings(7, { profile: 'work' })).resolves.toEqual({
      profile: 'work',
      pending: [request],
      approved: [],
    });
    await expect(service.approveMessagingPairing(7, request)).resolves.toEqual({
      ok: true,
      profile: 'work',
      platform: 'feishu',
      requestId: request.requestId,
      userId: request.userId,
    });
    await expect(service.revokeMessagingPairing(7, request)).resolves.toEqual({
      ok: true,
      profile: 'work',
      platform: 'feishu',
      userId: request.userId,
    });

    expect(stub.requests).toEqual([
      {
        method: 'messaging.platforms.update',
        params: {
          profile: 'work',
          platform_id: 'feishu',
          enabled: null,
          fields: { app_secret: 'service-secret-sentinel' },
          clear_fields: [],
        },
      },
      {
        method: 'messaging.gateway.restart',
        params: {
          profile: 'work',
          platform_id: 'feishu',
          generation: '0123456789abcdef',
        },
      },
      {
        method: 'messaging.platforms.test',
        params: { profile: 'work', platform_id: 'feishu' },
      },
      { method: 'messaging.pairing.list', params: { profile: 'work' } },
      {
        method: 'messaging.pairing.approve',
        params: {
          profile: 'work',
          platform: 'feishu',
          request_id: 'a1b2c3d4e5f60718',
          user_id: 'work-user',
        },
      },
      {
        method: 'messaging.pairing.revoke',
        params: { profile: 'work', platform: 'feishu', user_id: 'work-user' },
      },
    ]);
  });

  it('rejects malformed, mismatched, extra, and value-bearing messaging mutation receipts', async () => {
    const request = {
      profile: 'work',
      platform: 'feishu',
      requestId: 'a1b2c3d4e5f60718',
      userId: 'work-user',
      userName: 'Bee',
    } as const;
    const cases = [
      {
        call: (service: ReturnType<typeof createOriaCoreRuntimeService>) =>
          service.updateMessagingPlatform(7, {
            profile: 'work',
            platformId: 'feishu',
            enabled: null,
            fields: {},
            clearFields: [],
          }),
        response: { ok: true, profile: 'work', platform: 'slack' },
      },
      {
        call: (service: ReturnType<typeof createOriaCoreRuntimeService>) =>
          service.updateMessagingPlatform(7, {
            profile: 'work',
            platformId: 'feishu',
            enabled: null,
            fields: {},
            clearFields: [],
          }),
        response: {
          ok: true,
          profile: 'work',
          platform: 'feishu',
          value: 'must-not-cross',
        },
      },
      {
        call: (service: ReturnType<typeof createOriaCoreRuntimeService>) =>
          service.testMessagingPlatform(7, { profile: 'work', platformId: 'feishu' }),
        response: {
          ok: false,
          profile: 'work',
          platform: 'feishu',
          state: 'error',
          message: 'token=must-not-cross',
        },
      },
      {
        call: (service: ReturnType<typeof createOriaCoreRuntimeService>) =>
          service.listMessagingPairings(7, { profile: 'work' }),
        response: {
          profile: 'work',
          pending: [
            {
              platform: 'feishu',
              request_id: request.requestId,
              user_id: request.userId,
              user_name: request.userName,
              code: 'must-not-cross',
            },
          ],
          approved: [],
        },
      },
      {
        call: (service: ReturnType<typeof createOriaCoreRuntimeService>) =>
          service.approveMessagingPairing(7, request),
        response: {
          ok: true,
          profile: 'research',
          platform: 'feishu',
          request_id: request.requestId,
          user_id: request.userId,
        },
      },
    ];

    for (const item of cases) {
      const stub = stubSupervisor();
      stub.port.request.mockResolvedValue(item.response);
      await expect(item.call(createOriaCoreRuntimeService(stub.port))).rejects.toThrow(
        /invalid messaging/i
      );
    }
  });

  it('rejects raw, duplicate, overlapping, and extra messaging update inputs before RPC', async () => {
    const invalidInputs = [
      {
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: { FEISHU_APP_SECRET: 'secret' },
        clearFields: [],
      },
      {
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: {},
        clearFields: ['app_secret', 'app_secret'],
      },
      {
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: { app_secret: 'secret' },
        clearFields: ['app_secret'],
      },
      {
        profile: 'work',
        platformId: 'feishu',
        enabled: null,
        fields: {},
        clearFields: [],
        extra: true,
      },
    ];

    for (const input of invalidInputs) {
      const stub = stubSupervisor();
      const service = createOriaCoreRuntimeService(stub.port);
      await expect(service.updateMessagingPlatform(7, input as never)).rejects.toThrow(
        /invalid messaging/i
      );
      expect(stub.port.request).not.toHaveBeenCalled();
    }
  });

  it('does not expose messaging transport details to the renderer boundary', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockRejectedValue(
      new Error('connect /tmp/hermes/work.sock failed with token=private')
    );

    await expect(
      createOriaCoreRuntimeService(stub.port).listMessagingPlatforms(7, { profile: 'work' })
    ).rejects.toThrow('Could not load Agent channel inventory');
  });

  it('rejects unknown Profile catalog response fields and mismatched rename acknowledgements', async () => {
    const malformed = stubSupervisor();
    malformed.port.request.mockResolvedValueOnce({
      profiles: [
        {
          name: 'default',
          path: '/profiles/default',
          is_default: true,
          gateway_running: false,
          model: null,
          provider: null,
          skill_count: 0,
          description: '',
          description_auto: false,
          unexpected: true,
        },
      ],
    });
    await expect(createOriaCoreRuntimeService(malformed.port).getProfileCatalog(7)).rejects.toThrow(
      /invalid Profile catalog entry/i
    );

    const noncanonical = stubSupervisor();
    noncanonical.port.request.mockResolvedValueOnce({
      profiles: [
        {
          name: ' work ',
          path: '/profiles/work',
          is_default: false,
          gateway_running: false,
          model: null,
          provider: null,
          skill_count: 0,
          description: '',
          description_auto: false,
        },
      ],
    });
    await expect(
      createOriaCoreRuntimeService(noncanonical.port).getProfileCatalog(7)
    ).rejects.toThrow(/invalid Profile catalog name/i);

    const mismatched = stubSupervisor();
    mismatched.port.request.mockResolvedValueOnce({
      profile: {
        name: 'other',
        path: '/profiles/other',
        is_default: false,
        gateway_running: false,
        model: null,
        provider: null,
        skill_count: 0,
        description: '',
        description_auto: false,
      },
    });
    await expect(
      createOriaCoreRuntimeService(mismatched.port).renameProfile(7, {
        profile: 'work',
        newName: 'research',
      })
    ).rejects.toThrow('mismatched Profile rename acknowledgement');
    expect(mismatched.port.request).toHaveBeenCalledTimes(1);
  });

  it('accepts the exact committed rename receipt without a fallible second catalog read', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(async (method) => {
      if (method === 'newcc.profiles.rename') {
        return {
          profile: {
            name: 'research',
            path: '/profiles/research',
            is_default: false,
            gateway_running: false,
            model: null,
            provider: null,
            skill_count: 0,
            description: 'Renamed Agent',
            description_auto: false,
          },
        };
      }
      throw new Error('catalog offline after committed rename');
    });

    await expect(
      createOriaCoreRuntimeService(stub.port).renameProfile(7, {
        profile: 'work',
        newName: 'research',
      })
    ).resolves.toMatchObject({
      profile: 'research',
      path: '/profiles/research',
      description: 'Renamed Agent',
    });
    expect(stub.port.request).toHaveBeenCalledTimes(1);
  });

  it('serializes overlapping Profile lifecycle mutations before sending RPC side effects', async () => {
    let releaseCreate!: () => void;
    const createPending = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const order: string[] = [];
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(async (method, params) => {
      order.push(`${method}:${String(params.name ?? params.new_name ?? '')}`);
      if (method === 'profiles.create') {
        await createPending;
        return { ok: true, name: 'first', path: '/profiles/first' };
      }
      if (method === 'newcc.profiles.catalog') {
        return {
          profiles: [
            {
              name: 'first',
              path: '/profiles/first',
              is_default: false,
              gateway_running: false,
              model: null,
              provider: null,
              skill_count: 0,
              description: '',
              description_auto: false,
            },
          ],
        };
      }
      if (method === 'newcc.profiles.rename') {
        return {
          profile: {
            name: 'research',
            path: '/profiles/research',
            is_default: false,
            gateway_running: false,
            model: null,
            provider: null,
            skill_count: 0,
            description: '',
            description_auto: false,
          },
        };
      }
      throw new Error(`unexpected ${method}`);
    });
    const service = createOriaCoreRuntimeService(stub.port);

    const creating = service.createProfile(7, {
      name: 'first',
      cloneSource: { kind: 'none' },
    });
    const renaming = service.renameProfile(8, {
      profile: 'work',
      newName: 'research',
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['profiles.create:first']);

    releaseCreate();
    await expect(creating).resolves.toMatchObject({ profile: 'first' });
    await expect(renaming).resolves.toMatchObject({ profile: 'research' });
    expect(order).toEqual([
      'profiles.create:first',
      'newcc.profiles.catalog:',
      'newcc.profiles.rename:research',
    ]);
  });

  it('uses exact lifecycle RPC parameters and validates acknowledgements', async () => {
    const stub = stubSupervisor();
    const work = {
      name: 'work',
      path: '/profiles/work',
      is_default: false,
      gateway_running: false,
      model: null,
      provider: null,
      skill_count: 0,
      description: '',
      description_auto: false,
    };
    const research = { ...work, name: 'research', path: '/profiles/research' };
    let lastCreatedName = '';
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'profiles.create') {
          lastCreatedName = String(params.name);
          return { ok: true, name: lastCreatedName, path: `/profiles/${lastCreatedName}` };
        }
        if (method === 'newcc.profiles.catalog') {
          return {
            profiles: [{ ...work, name: lastCreatedName, path: `/profiles/${lastCreatedName}` }],
          };
        }
        if (method === 'newcc.profiles.rename') {
          return { profile: research };
        }
        if (method === 'newcc.profiles.delete') {
          return { name: 'research', path: '/profiles/research' };
        }
        if (method === 'newcc.profiles.soul.get') {
          return { profile: 'default', content: '', exists: true };
        }
        if (method === 'newcc.profiles.soul.set') {
          return { profile: 'default', content: '# New soul' };
        }
        if (method === 'newcc.profiles.export') return { path: '/tmp/default.tar.gz' };
        if (method === 'newcc.profiles.import') return { profile: work };
        return {};
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.createProfile(7, { name: 'blank', cloneSource: { kind: 'none' } })
    ).resolves.toEqual(expect.objectContaining({ profile: 'blank', path: '/profiles/blank' }));
    await expect(
      service.createProfile(7, {
        name: 'from-default',
        cloneSource: { kind: 'profile', profile: null },
      })
    ).resolves.toEqual(
      expect.objectContaining({ profile: 'from-default', path: '/profiles/from-default' })
    );
    await expect(
      service.createProfile(7, {
        name: 'from-work',
        cloneSource: { kind: 'profile', profile: 'work' },
      })
    ).resolves.toEqual(
      expect.objectContaining({ profile: 'from-work', path: '/profiles/from-work' })
    );
    await expect(
      service.renameProfile(7, { profile: 'work', newName: 'research' })
    ).resolves.toEqual(
      expect.objectContaining({ profile: 'research', path: '/profiles/research' })
    );
    await expect(service.deleteProfile(7, { profile: 'research' })).resolves.toEqual({
      deletedProfile: 'research',
    });
    await expect(service.getProfileSoul(7, { profile: null })).resolves.toEqual({
      content: '',
      exists: true,
    });
    await expect(
      service.setProfileSoul(7, { profile: null, content: '# New soul' })
    ).resolves.toEqual({ ok: true });
    await expect(
      service.exportProfile(7, { profile: null, outputPath: '/tmp/default.tar.gz' })
    ).resolves.toEqual({ filePath: '/tmp/default.tar.gz' });
    await expect(service.importProfile(7, '/tmp/work.tar.gz')).resolves.toEqual(
      expect.objectContaining({ profile: 'work', path: '/profiles/work' })
    );

    expect(stub.requests).toEqual([
      { method: 'profiles.create', params: { name: 'blank', clone_from: null } },
      { method: 'newcc.profiles.catalog', params: {} },
      { method: 'profiles.create', params: { name: 'from-default', clone_from: 'default' } },
      { method: 'newcc.profiles.catalog', params: {} },
      { method: 'profiles.create', params: { name: 'from-work', clone_from: 'work' } },
      { method: 'newcc.profiles.catalog', params: {} },
      { method: 'newcc.profiles.rename', params: { profile: 'work', new_name: 'research' } },
      { method: 'newcc.profiles.delete', params: { profile: 'research' } },
      { method: 'newcc.profiles.soul.get', params: { profile: 'default' } },
      {
        method: 'newcc.profiles.soul.set',
        params: { profile: 'default', content: '# New soul' },
      },
      {
        method: 'newcc.profiles.export',
        params: { profile: 'default', output_path: '/tmp/default.tar.gz' },
      },
      {
        method: 'newcc.profiles.import',
        params: { archive_path: '/tmp/work.tar.gz', name: null },
      },
    ]);
  });

  it.each([
    {
      label: 'missing receipt name',
      receipt: { ok: true, path: '/profiles/work' },
      catalog: { profiles: [] },
      error: /create receipt\.name/i,
    },
    {
      label: 'mismatched receipt name',
      receipt: { ok: true, name: 'other', path: '/profiles/other' },
      catalog: { profiles: [] },
      error: /mismatched Profile create receipt/i,
    },
    {
      label: 'missing catalog match',
      receipt: { ok: true, name: 'work', path: '/profiles/work' },
      catalog: { profiles: [] },
      error: /catalog.*missing.*work/i,
    },
    {
      label: 'duplicate catalog match',
      receipt: { ok: true, name: 'work', path: '/profiles/work' },
      catalog: {
        profiles: [
          {
            name: 'work',
            path: '/profiles/work',
            is_default: false,
            gateway_running: false,
            model: null,
            provider: null,
            skill_count: 0,
            description: '',
            description_auto: false,
          },
          {
            name: 'work',
            path: '/profiles/work-copy',
            is_default: false,
            gateway_running: false,
            model: null,
            provider: null,
            skill_count: 0,
            description: '',
            description_auto: false,
          },
        ],
      },
      error: /catalog.*duplicate.*work/i,
    },
    {
      label: 'catalog path disagreement',
      receipt: { ok: true, name: 'work', path: '/profiles/work' },
      catalog: {
        profiles: [
          {
            name: 'work',
            path: '/profiles/other-location',
            is_default: false,
            gateway_running: false,
            model: null,
            provider: null,
            skill_count: 0,
            description: '',
            description_auto: false,
          },
        ],
      },
      error: /catalog.*disagrees.*path/i,
    },
  ])('rejects a $label after upstream Profile creation', async ({ receipt, catalog, error }) => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(async (method) => {
      if (method === 'profiles.create') return receipt;
      if (method === 'newcc.profiles.catalog') return catalog;
      throw new Error(`unexpected ${method}`);
    });

    await expect(
      createOriaCoreRuntimeService(stub.port).createProfile(7, {
        name: 'work',
        cloneSource: { kind: 'none' },
      })
    ).rejects.toThrow(error);
  });

  it('rejects malformed direct Profile create inputs before a Gateway request', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const invalidInputs = [
      { name: 'default', cloneSource: { kind: 'none' } },
      { name: ' work ', cloneSource: { kind: 'none' } },
      { name: 'copy', cloneSource: { kind: 'profile', profile: 'default' } },
      { name: 'copy', cloneSource: { kind: 'profile', profile: ' work ' } },
      { name: 'copy', cloneSource: { kind: 'profile', profile: 'Work' } },
      { name: 'copy', cloneSource: { kind: 'profile' } },
      { name: 'copy', cloneSource: { kind: 'none', profile: null } },
      {
        name: 'copy',
        cloneSource: { kind: 'profile', profile: null, unexpected: true },
      },
      { name: 'copy', cloneFrom: null },
      { name: 'copy', cloneSource: null },
      { name: 'copy', cloneSource: {} },
      { name: 'copy', cloneSource: { kind: 'none' }, unexpected: true },
    ];

    for (const input of invalidInputs) {
      await expect(service.createProfile(7, input as never)).rejects.toThrow(
        /invalid Profile create input/i
      );
    }
    expect(stub.port.request).not.toHaveBeenCalled();
  });

  it('maps durable and parent session identity from the authoritative session list', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      sessions: [
        {
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          id: 'stored-child',
          stored_session_id: 'stored-child',
          parent_session_id: 'stored-root',
          profile: 'work',
          title: 'Child',
        },
      ],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listSessions(7)).resolves.toEqual([
      expect.objectContaining({
        sessionId: 'oria-core-profile:work:stored-child',
        storedSessionId: 'stored-child',
        parentSessionId: 'oria-core-profile:work:stored-root',
        profile: 'work',
      }),
    ]);
  });
  it('projects authoritative Profile handoff metadata from the session list', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      sessions: [
        {
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          id: 'stored-target',
          stored_session_id: 'stored-target',
          profile: 'compliance',
          title: 'Review claims',
          workflow_id: 'workflow-1',
          handoff_id: 'handoff-1',
          handoff_from: { profile: null, stored_session_id: 'stored-source' },
          handoff_ordinal: 2,
          handoff_context: {
            schema_version: 1,
            objective: 'Review claims',
            original_request: 'Check the claim for policy compliance',
            facts: ['The claim was submitted'],
            decisions: ['Require supporting evidence'],
            completed: ['Collected the source record'],
            remaining: ['Verify the evidence'],
            risks: ['The deadline is tomorrow'],
            workspace: null,
            attachments: [{ id: `sha256:${'a'.repeat(64)}`, filename: 'claim.pdf' }],
          },
        },
      ],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listSessions(7, { profile: 'compliance' })).resolves.toEqual([
      {
        sessionId: 'oria-core-profile:compliance:stored-target',
        storedSessionId: 'stored-target',
        parentSessionId: null,
        title: 'Review claims',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
        profile: 'compliance',
        updatedAt: null,
        pinned: false,
        source: null,
        archived: false,
        semanticArchive: null,
        workflowId: 'workflow-1',
        handoffId: 'handoff-1',
        handoffFrom: { profile: null, storedSessionId: 'stored-source' },
        handoffOrdinal: 2,
        handoffContext: {
          schemaVersion: 1,
          objective: 'Review claims',
          originalRequest: 'Check the claim for policy compliance',
          facts: ['The claim was submitted'],
          decisions: ['Require supporting evidence'],
          completed: ['Collected the source record'],
          remaining: ['Verify the evidence'],
          risks: ['The deadline is tomorrow'],
          workspace: null,
          attachments: [{ id: `sha256:${'a'.repeat(64)}`, filename: 'claim.pdf' }],
        },
      },
    ]);
  });
  it('preserves the authoritative workflow root ordinal from the session list', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      sessions: [
        {
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          id: 'stored-root',
          stored_session_id: 'stored-root',
          profile: null,
          title: 'Claims workflow',
          workflow_id: 'workflow-1',
          handoff_ordinal: 0,
        },
      ],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listSessions(7)).resolves.toEqual([
      expect.objectContaining({
        sessionId: 'stored-root',
        workflowId: 'workflow-1',
        handoffOrdinal: 0,
      }),
    ]);
  });
  it('omits malformed optional handoff metadata without changing ordinary session summaries', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      sessions: [
        {
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          id: 'ordinary',
          title: 'Ordinary',
          workflow_id: 42,
          handoff_id: '',
          handoff_from: { profile: 42, stored_session_id: 'stored-source' },
          handoff_ordinal: 1.5,
          handoff_context: { schema_version: 2 },
          future_handoff_metadata: { additive: true },
        },
        {
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          id: 'negative-ordinal',
          title: 'Negative ordinal',
          handoff_ordinal: -1,
        },
        {
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          id: 'missing-profile',
          title: 'Missing Profile',
          handoff_from: { stored_session_id: 'stored-source' },
        },
      ],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listSessions(7)).resolves.toEqual([
      {
        sessionId: 'ordinary',
        storedSessionId: 'ordinary',
        parentSessionId: null,
        title: 'Ordinary',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
        profile: null,
        updatedAt: null,
        pinned: false,
        source: null,
        archived: false,
        semanticArchive: null,
      },
      {
        sessionId: 'negative-ordinal',
        storedSessionId: 'negative-ordinal',
        parentSessionId: null,
        title: 'Negative ordinal',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
        profile: null,
        updatedAt: null,
        pinned: false,
        source: null,
        archived: false,
        semanticArchive: null,
      },
      {
        sessionId: 'missing-profile',
        storedSessionId: 'missing-profile',
        parentSessionId: null,
        title: 'Missing Profile',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
        profile: null,
        updatedAt: null,
        pinned: false,
        source: null,
        archived: false,
        semanticArchive: null,
      },
    ]);
  });
  it('creates a managed session only when Hermes returns public and durable identities', async () => {
    const stub = stubSupervisor();
    let createCount = 0;
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          createCount += 1;
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: `public-${createCount}`,
            stored_session_id: `stored-${createCount}`,
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.createManagedSession(41, {
        cwd: process.cwd(),
        gitCommonDir: process.cwd(),
        projectId: 'p_repo',
        profile: 'work',
      })
    ).resolves.toEqual({ publicSessionId: 'public-1', storedSessionId: 'stored-1' });
    expect(stub.requests).toContainEqual({
      method: 'session.create',
      params: {
        cwd: process.cwd(),
        source: 'desktop',
        workspace_kind: 'project',
        project_id: 'p_repo',
        managed_worktree_authorization: {
          version: 1,
          nonce: 'main-owned-nonce',
          expiresAt: 1_786_407_630_000,
          profile: 'work',
          projectId: 'p_repo',
          cwd: process.cwd(),
          gitCommonDir: process.cwd(),
          signature: 'main-owned-signature',
        },
        profile: 'work',
      },
    });
    expect(stub.port.authorizeManagedWorktree).toHaveBeenCalledWith({
      cwd: process.cwd(),
      gitCommonDir: process.cwd(),
      profile: 'work',
      projectId: 'p_repo',
    });
    await expect(service.getHistory(41, 'public-1')).resolves.toBeDefined();
    await service.createManagedSession(41, {
      cwd: process.cwd(),
      gitCommonDir: process.cwd(),
      projectId: 'p_repo',
      profile: 'work',
    });
    await expect(service.resolveManagedSessionOwner(41, 'public-1')).resolves.toEqual({
      profile: 'work',
      storedSessionId: 'stored-1',
    });
    await expect(service.resolveManagedSessionOwner(99, 'public-2')).rejects.toThrow(
      /does not own/i
    );
  });

  it('fails managed session creation when Hermes omits its durable identity', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({ session_id: 's1' });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.createManagedSession(41, {
        cwd: process.cwd(),
        gitCommonDir: process.cwd(),
        projectId: 'p_repo',
      })
    ).rejects.toThrow('stored_session_id');
  });

  it('checks and deletes durable sessions with the exact profile-scoped identity', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.activity.tree')
          return { active: true, reasons: ['live-descendant'] };
        return { deleted: 'stored-1' };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const owner = { profile: 'work', storedSessionId: 'stored-1' };

    await expect(service.durableSessionExists(owner)).resolves.toBe(true);
    await expect(service.hasActiveSessionTree(owner)).resolves.toBe(true);
    await service.deleteDurableSession(41, owner);

    expect(stub.requests).toContainEqual({
      method: 'session.activity.tree',
      params: { stored_session_id: 'stored-1', profile: 'work' },
    });
    expect(stub.requests).toContainEqual({
      method: 'session.delete',
      params: { session_id: 'stored-1', profile: 'work' },
    });
  });

  it('returns false only for an exact durable-session not-found RPC error', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockRejectedValue(new OriaCoreJsonRpcError(4007, 'session not found'));
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.durableSessionExists({ profile: 'work', storedSessionId: 'stored-missing' })
    ).resolves.toBe(false);

    stub.port.request.mockRejectedValue(new OriaCoreJsonRpcError(5036, 'database locked'));
    await expect(
      service.durableSessionExists({ profile: 'work', storedSessionId: 'stored-unknown' })
    ).rejects.toThrow('database locked');
  });

  it('treats every activity-tree RPC failure as a blocking failure', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockRejectedValue(new Error('lookup exploded'));
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.hasActiveSessionTree({ profile: null, storedSessionId: 'stored-1' })
    ).rejects.toThrow('lookup exploded');
  });

  it('preserves native structured tool history for the renderer', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (method === 'session.create')
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 's1',
            stored_session_id: 's1',
          };
        if (method === 'session.history') {
          return {
            messages: [
              {
                role: 'tool',
                tool_id: 'call-1',
                name: 'terminal',
                context: 'npm test',
                args: { command: 'npm test' },
                result: { exitCode: 0 },
                status: 'complete',
              },
            ],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.getHistory(7, 's1')).resolves.toContainEqual({
      role: 'tool',
      content: 'npm test',
      toolId: 'call-1',
      toolName: 'terminal',
      toolContext: 'npm test',
      toolArgs: { command: 'npm test' },
      toolResult: { exitCode: 0 },
      toolStatus: 'complete',
    });
  });

  it('maps native sessions one-to-one and enforces window ownership', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.initialize();

    await expect(service.listSessions(1)).resolves.toEqual([
      {
        sessionId: 's1',
        storedSessionId: 's1',
        parentSessionId: null,
        title: 'One',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
        profile: null,
        updatedAt: '2026-08-11T00:20:00.000Z',
        pinned: false,
        source: null,
        archived: false,
        semanticArchive: null,
      },
    ]);
    await expect(
      service.createSession(1, {
        workspaceKind: 'project',
        projectId: 'fixture-project',
        cwd: process.cwd(),
      })
    ).resolves.toEqual({
      sessionId: 's1',
      storedSessionId: 's1',
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
      profile: null,
    });
    await expect(service.getHistory(2, 's1')).rejects.toThrow(/does not own/i);
    await expect(service.getHistory(1, 's1')).resolves.toEqual([
      {
        role: 'user',
        content: 'hello',
        rowId: 42,
        reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
      },
    ]);
    await service.submitPrompt(1, { sessionId: 's1', text: 'go' });
    expect(stub.requests.at(-1)).toEqual({
      method: 'prompt.submit',
      params: { session_id: 's1', text: 'go' },
    });
  });

  describe('goal controls', () => {
    it('sets a goal through the exact live Hermes session and returns kickoff prompt', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'live-1',
                  stored_session_id: 'stored-1',
                  profile: null,
                },
              ],
            };
          }
          if (method === 'session.resume') {
            return {
              project_id: null,
              cwd: null,
              session_id: 'live-1',
              workspace_kind: 'projectless',
              info: { cwd: process.cwd() },
            };
          }
          if (method === 'command.dispatch') {
            return {
              type: 'send',
              notice: 'Goal set',
              message: 'ship it',
              goal: {
                session_id: 'live-1',
                objective: 'ship it',
                status: 'active',
                turns_used: 0,
                max_turns: 20,
                paused_reason: null,
              },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await service.listSessions(7);
      await service.activateSession(7, 'live-1');
      await expect(
        (service as any).setGoal(7, { sessionId: 'live-1', objective: 'ship it' })
      ).resolves.toEqual({
        goal: {
          sessionId: 'live-1',
          objective: 'ship it',
          status: 'active',
          turnsUsed: 0,
          maxTurns: 20,
          pausedReason: null,
        },
        notice: 'Goal set',
        kickoffPrompt: 'ship it',
      });
      expect(stub.requests).toContainEqual({
        method: 'command.dispatch',
        params: { session_id: 'live-1', name: 'goal', arg: 'ship it' },
      });
    });

    it('drafts a goal through the narrow Hermes draft command without exposing generic dispatch', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'live-1',
                  stored_session_id: 'stored-1',
                  profile: null,
                },
              ],
            };
          }
          if (method === 'session.resume') {
            return {
              project_id: null,
              cwd: null,
              session_id: 'live-1',
              workspace_kind: 'projectless',
              info: { cwd: process.cwd() },
            };
          }
          if (method === 'command.dispatch') {
            return {
              type: 'send',
              notice: 'Goal drafted',
              message: 'ship it with acceptance criteria',
              goal: {
                session_id: 'live-1',
                objective: 'ship it with acceptance criteria',
                status: 'active',
                turns_used: 0,
                max_turns: 20,
                paused_reason: null,
              },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await service.listSessions(7);
      await service.activateSession(7, 'live-1');
      await expect(
        (service as any).draftGoal(7, { sessionId: 'live-1', objective: 'ship it' })
      ).resolves.toMatchObject({
        goal: { sessionId: 'live-1', objective: 'ship it with acceptance criteria' },
        kickoffPrompt: 'ship it with acceptance criteria',
      });
      expect(stub.requests).toContainEqual({
        method: 'command.dispatch',
        params: { session_id: 'live-1', name: 'goal', arg: 'draft ship it' },
      });
    });

    it('maps status, pause, resume, and clear through command.dispatch', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'live-1',
                  stored_session_id: 'stored-1',
                  profile: null,
                },
              ],
            };
          }
          if (method === 'session.resume') {
            return {
              project_id: null,
              cwd: null,
              session_id: 'live-1',
              workspace_kind: 'projectless',
              info: { cwd: process.cwd() },
            };
          }
          if (method === 'command.dispatch') {
            const arg = String(params.arg ?? '');
            return {
              type: 'exec',
              output: arg ? `Goal ${arg}` : 'Goal status',
              goal:
                arg === 'clear'
                  ? null
                  : {
                      session_id: 'live-1',
                      objective: 'ship it',
                      status: arg === 'pause' ? 'paused' : 'active',
                      turns_used: 1,
                      max_turns: 20,
                      paused_reason: arg === 'pause' ? 'user-paused' : null,
                    },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await service.listSessions(7);
      await service.activateSession(7, 'live-1');
      await expect((service as any).getGoalStatus(7, { sessionId: 'live-1' })).resolves.toEqual({
        goal: {
          sessionId: 'live-1',
          objective: 'ship it',
          status: 'active',
          turnsUsed: 1,
          maxTurns: 20,
          pausedReason: null,
        },
        notice: 'Goal status',
      });
      await expect((service as any).pauseGoal(7, { sessionId: 'live-1' })).resolves.toMatchObject({
        goal: { status: 'paused', pausedReason: 'user-paused' },
        notice: 'Goal pause',
      });
      await expect((service as any).resumeGoal(7, { sessionId: 'live-1' })).resolves.toMatchObject({
        goal: { status: 'active' },
        notice: 'Goal resume',
      });
      await expect((service as any).clearGoal(7, { sessionId: 'live-1' })).resolves.toEqual({
        goal: null,
        notice: 'Goal clear',
      });
      expect(stub.requests.filter((request) => request.method === 'command.dispatch')).toEqual([
        { method: 'command.dispatch', params: { session_id: 'live-1', name: 'goal', arg: '' } },
        {
          method: 'command.dispatch',
          params: { session_id: 'live-1', name: 'goal', arg: 'pause' },
        },
        {
          method: 'command.dispatch',
          params: { session_id: 'live-1', name: 'goal', arg: 'resume' },
        },
        {
          method: 'command.dispatch',
          params: { session_id: 'live-1', name: 'goal', arg: 'clear' },
        },
      ]);
    });

    it.each([
      { label: 'explicit null', response: { type: 'exec', output: 'No active goal.', goal: null } },
      {
        label: 'canonical status without a goal field',
        response: { type: 'exec', output: 'No active goal.' },
      },
    ])('reads a fresh session goal status: $label', async ({ response }) => {
      const stub = stubSupervisor();
      const request = stub.port.request.getMockImplementation()!;
      stub.port.request.mockImplementation(async (method, params) => {
        if (method === 'command.dispatch') return response;
        if (method === 'session.control.read') return { control: { goal: null } };
        return request(method, params);
      });
      const service = createOriaCoreRuntimeService(stub.port);
      await service.createSession(7, { workspaceKind: 'projectless' });
      await service.submitPrompt(7, { sessionId: 's1', text: 'hello' });

      await expect(service.getGoalStatus(7, { sessionId: 's1' })).resolves.toEqual({
        goal: null,
        notice: 'No active goal.',
      });
    });

    it.each([
      { command: 'getGoalStatus' as const, status: 'active', type: 'exec' },
      { command: 'pauseGoal' as const, status: 'paused', type: 'exec' },
      { command: 'resumeGoal' as const, status: 'active', type: 'send' },
      { command: 'setGoal' as const, status: 'active', type: 'send' },
    ])(
      'preserves authoritative canonical goal state for $command',
      async ({ command, status, type }) => {
        const stub = stubSupervisor();
        const request = stub.port.request.getMockImplementation()!;
        stub.port.request.mockImplementation(async (method, params) => {
          if (method === 'command.dispatch')
            return type === 'exec'
              ? { type, output: 'Goal status' }
              : { type, notice: 'Goal continuing', message: 'continue the goal' };
          if (method === 'session.control.read') {
            expect(params).toEqual({ session_id: 's1' });
            return {
              control: {
                goal: {
                  title: 'ship it',
                  status,
                  turns_used: 1,
                  max_turns: 20,
                  contract: {},
                  subgoals: [],
                  gates: [],
                  ...(status === 'paused' ? { paused_reason: 'user-paused' } : {}),
                },
                loop: null,
                heartbeat: null,
                revision: 'revision-1',
                updated_at: null,
              },
            };
          }
          return request(method, params);
        });
        const service = createOriaCoreRuntimeService(stub.port);
        await service.createSession(7, { workspaceKind: 'projectless' });

        await expect(
          service[command](7, { sessionId: 's1', objective: 'ship it' })
        ).resolves.toMatchObject({
          goal: {
            sessionId: 's1',
            objective: 'ship it',
            status,
            turnsUsed: 1,
            maxTurns: 20,
            pausedReason: status === 'paused' ? 'user-paused' : null,
          },
          ...(command === 'setGoal' ? { kickoffPrompt: 'continue the goal' } : {}),
        });
      }
    );

    it.each(['setGoal', 'draftGoal'] as const)(
      'preserves a canonical busy refusal for %s when an old goal exists',
      async (command) => {
        const stub = stubSupervisor();
        const request = stub.port.request.getMockImplementation()!;
        const refusal = 'Agent is running. Pause the current turn before replacing the goal.';
        stub.port.request.mockImplementation(async (method, params) => {
          if (method === 'command.dispatch') return { type: 'exec', output: refusal };
          if (method === 'session.control.read')
            return {
              control: {
                goal: { title: 'old goal', status: 'active', turns_used: 1, max_turns: 20 },
              },
            };
          return request(method, params);
        });
        const service = createOriaCoreRuntimeService(stub.port);
        await service.createSession(7, { workspaceKind: 'projectless' });
        await expect(
          service[command](7, { sessionId: 's1', objective: 'new goal' })
        ).rejects.toThrow(refusal);
      }
    );

    it.each([{}, { goal: undefined }, { goal: [] }, { goal: { title: 'incomplete' } }])(
      'rejects an invalid authoritative goal control snapshot %#',
      async (control) => {
        const stub = stubSupervisor();
        const request = stub.port.request.getMockImplementation()!;
        stub.port.request.mockImplementation(async (method, params) => {
          if (method === 'command.dispatch') return { type: 'exec', output: 'Goal status' };
          if (method === 'session.control.read') return { control };
          return request(method, params);
        });
        const service = createOriaCoreRuntimeService(stub.port);
        await service.createSession(7, { workspaceKind: 'projectless' });
        await expect(service.getGoalStatus(7, { sessionId: 's1' })).rejects.toThrow(
          /malformed goal/i
        );
      }
    );

    it.each(['stored-1', 'oria-core-profile:work:history-public', 'live-1'])(
      'maps a known goal session identity %s to its public session',
      async (snapshotSessionId) => {
        const stub = stubSupervisor();
        const request = stub.port.request.getMockImplementation()!;
        stub.port.request.mockImplementation(async (method, params) => {
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  session_id: 'history-public',
                  stored_session_id: 'stored-1',
                  profile: 'work',
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                },
              ],
            };
          }
          if (method === 'command.dispatch') {
            stub.requests.push({ method, params });
            return {
              type: 'exec',
              output: 'Goal status',
              goal: {
                session_id: snapshotSessionId,
                objective: 'ship it',
                status: 'active',
                turns_used: 0,
                max_turns: 20,
              },
            };
          }
          return request(method, params);
        });
        const service = createOriaCoreRuntimeService(stub.port);
        const [session] = await service.listSessions(7);
        await service.activateSession(7, session.sessionId);

        await expect(service.getGoalStatus(7, { sessionId: session.sessionId })).resolves.toEqual({
          goal: {
            sessionId: session.sessionId,
            objective: 'ship it',
            status: 'active',
            turnsUsed: 0,
            maxTurns: 20,
            pausedReason: null,
          },
          notice: 'Goal status',
        });
        expect(stub.requests.at(-1)).toEqual({
          method: 'command.dispatch',
          params: { session_id: 'live-1', profile: 'work', name: 'goal', arg: '' },
        });
      }
    );

    it.each([
      {},
      null,
      [],
      { type: 'exec', output: 'invalid', goal: {} },
      {
        type: 'exec',
        output: 'invalid',
        goal: {
          session_id: 'unrelated',
          objective: 'foreign',
          status: 'active',
          turns_used: 0,
          max_turns: 20,
          paused_reason: null,
        },
      },
      {
        type: 'exec',
        output: 'invalid',
        goal: {
          session_id: 's1',
          objective: 'ship it',
          status: 'active',
          turns_used: -1,
          max_turns: 20,
          paused_reason: null,
        },
      },
    ])('rejects an invalid goal receipt %#', async (response) => {
      const stub = stubSupervisor();
      const request = stub.port.request.getMockImplementation()!;
      stub.port.request.mockImplementation(async (method, params) =>
        method === 'command.dispatch' ? response : request(method, params)
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.createSession(7, { workspaceKind: 'projectless' });
      await expect(service.getGoalStatus(7, { sessionId: 's1' })).rejects.toThrow(
        /malformed goal/i
      );
    });

    it('rejects malformed goal snapshots without changing owner state', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'live-1',
                  stored_session_id: 'stored-1',
                  profile: null,
                },
              ],
            };
          }
          if (method === 'session.resume') {
            return {
              project_id: null,
              cwd: null,
              session_id: 'live-1',
              workspace_kind: 'projectless',
              info: { cwd: process.cwd() },
            };
          }
          if (method === 'command.dispatch') {
            return {
              type: 'send',
              notice: 'Goal set',
              message: 'ship it',
              goal: { session_id: 'live-1', objective: 'ship it', status: 'mystery' },
            };
          }
          if (method === 'session.history') {
            return {
              messages: [
                {
                  role: 'user',
                  content: 'hello',
                  row_id: 42,
                  display_metadata: {
                    reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
                  },
                },
              ],
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await service.listSessions(7);
      await service.activateSession(7, 'live-1');
      await expect(
        (service as any).setGoal(7, { sessionId: 'live-1', objective: 'ship it' })
      ).rejects.toThrow(/malformed goal/i);
      await expect(service.getHistory(7, 'live-1')).resolves.toEqual([
        {
          role: 'user',
          content: 'hello',
          rowId: 42,
          reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
        },
      ]);
    });

    it('rejects setGoal for a session not owned by the renderer', async () => {
      const stub = stubSupervisor();
      const service = createOriaCoreRuntimeService(stub.port);

      await expect(
        (service as any).setGoal(7, { sessionId: 'foreign-live', objective: 'ship it' })
      ).rejects.toThrow(/does not own/i);
      expect(stub.requests.some((request) => request.method === 'command.dispatch')).toBe(false);
    });
  });

  describe('permission modes', () => {
    it('gets and sets the Hermes session permission mode through the exact live session', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'live-1',
                  stored_session_id: 'stored-1',
                  profile: null,
                },
              ],
            };
          }
          if (method === 'session.resume') {
            return {
              project_id: null,
              cwd: null,
              session_id: 'live-1',
              workspace_kind: 'projectless',
              info: { cwd: process.cwd() },
            };
          }
          if (method === 'session.mode.get' || method === 'session.mode.set') {
            return {
              current_mode_id: params.mode_id ?? 'default',
              available_modes: [
                { id: 'default', name: 'Strict', description: 'Ask before edits.' },
                { id: 'accept_edits', name: 'Standard', description: 'Smart approvals.' },
                { id: 'dont_ask', name: 'Full access', description: 'Allow session.' },
              ],
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await service.listSessions(7);
      await service.activateSession(7, 'live-1');
      await expect((service as any).getPermissionMode(7, { sessionId: 'live-1' })).resolves.toEqual(
        {
          currentModeId: 'default',
          availableModes: [
            { id: 'default', name: 'Strict', description: 'Ask before edits.' },
            { id: 'accept_edits', name: 'Standard', description: 'Smart approvals.' },
            { id: 'dont_ask', name: 'Full access', description: 'Allow session.' },
          ],
        }
      );
      await expect(
        (service as any).setPermissionMode(7, { sessionId: 'live-1', modeId: 'accept_edits' })
      ).resolves.toMatchObject({ currentModeId: 'accept_edits' });
      expect(stub.requests).toContainEqual({
        method: 'session.mode.get',
        params: { session_id: 'live-1' },
      });
      expect(stub.requests).toContainEqual({
        method: 'session.mode.set',
        params: { session_id: 'live-1', mode_id: 'accept_edits' },
      });
    });
  });

  it.each(['canonical', 'legacy'])(
    'binds one %s preview action to its original owner and transport',
    async (transport) => {
      const stub = stubSupervisor();
      type Request =
        import('../../electron/modules/oria-engine/json-rpc-client').OriaCoreServerRequest;
      let peer!: (request: Request) => boolean;
      const service = createOriaCoreRuntimeService({
        ...stub.port,
        onServerRequest: (handler) => {
          peer = handler;
          return () => {};
        },
      });
      await service.activateSession(7, 'saved-1');
      const receive = vi.fn();
      const subscription = service.subscribeIpcEvents(7, receive);
      const other = vi.fn();
      const unrelated = service.subscribeIpcEvents(8, other);
      const respond = vi.fn(() => true);
      const ask = (id: string) => {
        if (transport === 'canonical') {
          expect(
            peer({
              id,
              method: 'preview.act',
              params: { session_id: 'live-1', action: 'inspect_page' },
              respond,
            })
          ).toBe(true);
        } else {
          stub.emitEvent({
            type: 'preview.act.request',
            session_id: 'live-1',
            payload: { request_id: id, action: 'inspect_page' },
          });
        }
      };
      const requestId = transport === 'canonical' ? 'srq-123412341234' : 'aaaabbbb';
      ask(requestId);
      ask(requestId);
      subscription.flush();
      expect(receive).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          type: 'preview.act.request',
          session_id: 'saved-1',
          payload: { request_id: requestId, action: 'inspect_page' },
        })
      );
      const requested = {
        sessionId: 'saved-1',
        requestId,
        scopeId: 'oria-core-preview:saved-1:tab',
        expectedUrl: 'https://mail.google.com/',
        operation: { action: 'inspect_page' as const },
      };
      expect(await service.resolveBrowserAssistance(8, requested)).toBeNull();
      expect(
        await service.resolveBrowserAssistance(7, { ...requested, sessionId: 'another' })
      ).toBeNull();
      expect(
        await service.resolveBrowserAssistance(7, {
          ...requested,
          operation: { action: 'fill_draft', ref: 'x', text: 'changed' },
        })
      ).toBeNull();
      const current = await service.resolveBrowserAssistance(7, requested);
      expect(current?.isCurrent()).toBe(true);
      const text = '{"text":"one time only"}';
      const answer = { sessionId: 'saved-1', kind: 'previewAct' as const, requestId, text };
      await expect(service.respondDesktopRead(8, answer)).rejects.toThrow(/does not own/i);
      await service.respondDesktopRead(7, answer);
      expect(current?.isCurrent()).toBe(false);
      expect(await service.resolveBrowserAssistance(7, requested)).toBeNull();
      ask(requestId);
      subscription.flush();
      expect(receive).toHaveBeenCalledOnce();
      await expect(service.respondDesktopRead(7, answer)).rejects.toThrow(/unavailable/i);
      const legacy = stub.requests.filter((item) => item.method === 'preview.act.respond');
      if (transport === 'canonical') {
        expect(respond).toHaveBeenCalledExactlyOnceWith({ value: text });
        expect(legacy).toEqual([]);
      } else {
        expect(respond).not.toHaveBeenCalled();
        expect(legacy).toEqual([
          { method: 'preview.act.respond', params: { request_id: requestId, text } },
        ]);
      }
      const cancelled = transport === 'canonical' ? 'srq-abc412341234' : 'ccccdddd';
      ask(cancelled);
      const pendingAuthority = await service.resolveBrowserAssistance(7, {
        ...requested,
        requestId: cancelled,
      });
      expect(pendingAuthority?.identity).toEqual(current?.identity);
      expect(pendingAuthority?.isCurrent()).toBe(true);
      stub.emitEvent(
        transport === 'canonical'
          ? {
              type: 'request.cancel',
              session_id: 'live-1',
              payload: { id: cancelled, method: 'preview.act' },
            }
          : { type: 'preview.act.expire', session_id: 'live-1', payload: { request_id: cancelled } }
      );
      subscription.flush();
      expect(receive).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: 'preview.act.expire',
          session_id: 'saved-1',
          payload: { request_id: cancelled },
        })
      );
      await expect(
        service.respondDesktopRead(7, { ...answer, requestId: cancelled })
      ).rejects.toThrow(/unavailable/i);
      expect(pendingAuthority?.isCurrent()).toBe(false);
      const closing = transport === 'canonical' ? 'srq-abc412341222' : 'eeeeffff';
      ask(closing);
      await service.closeSession(7, 'saved-1');
      expect(receive).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'preview.act.expire',
          session_id: 'saved-1',
          payload: { request_id: closing },
        })
      );
      await service.activateSession(7, 'saved-1');
      await expect(
        service.respondDesktopRead(7, { ...answer, requestId: closing })
      ).rejects.toThrow(/unavailable/i);
      const interrupted = transport === 'canonical' ? 'srq-abc412341223' : 'ffffeeee';
      ask(interrupted);
      stub.port.request.mockResolvedValueOnce({ status: 'interrupted' });
      await service.interrupt(7, 'saved-1');
      expect(receive).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'preview.act.expire',
          payload: { request_id: interrupted },
        })
      );
      await expect(
        service.respondDesktopRead(7, { ...answer, requestId: interrupted })
      ).rejects.toThrow(/unavailable/i);
      unrelated.flush();
      expect(other).not.toHaveBeenCalled();
      subscription.dispose();
      unrelated.dispose();
    }
  );

  it('responds to native desktop reads only for the session owner', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await service.respondDesktopRead(7, {
      sessionId: 's1',
      kind: 'preview',
      requestId: 'read-9',
      text: '{"url":"https://example.com"}',
    });
    expect(stub.requests.at(-1)).toEqual({
      method: 'preview.read.respond',
      params: { request_id: 'read-9', text: '{"url":"https://example.com"}' },
    });
    await expect(
      service.respondDesktopRead(8, {
        sessionId: 's1',
        kind: 'terminal',
        requestId: 'read-10',
        text: '',
      })
    ).rejects.toThrow(/does not own/i);
  });

  it('forwards archived session filters through the native Hermes list contract', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);

    await service.listSessions(1, { archived: 'only', profile: 'mlperf' });

    expect(stub.requests).toEqual([
      { method: 'session.list', params: { archived: 'only', profile: 'mlperf' } },
      { method: 'profiles.list', params: {} },
    ]);
  });

  it('maps Hermes project trees and forwards profile-scoped project actions', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'projects.tree') {
          return {
            projects: [
              {
                id: '/repo',
                path: '/repo',
                label: 'Work Repo',
                profile: null,
                isAuto: true,
                sessionCount: 3,
                lastActive: 1_786_407_600,
                ignored: 'not public',
              },
            ],
          };
        }
        if (method === 'projects.rename') {
          return {
            project: {
              id: '/repo',
              path: '/repo',
              label: 'Work Repo',
              profile: 'work',
              isAuto: true,
            },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listProjects(7)).resolves.toEqual([
      {
        id: '/repo',
        path: '/repo',
        name: 'Work Repo',
        profile: null,
        isAuto: true,
        sessionCount: 3,
        lastActive: '2026-08-11T00:20:00.000Z',
      },
    ]);
    await expect(
      service.renameProject(7, {
        id: '/repo',
        path: '/repo',
        profile: 'work',
        isAuto: true,
        name: 'Work Repo',
      })
    ).resolves.toEqual({ id: '/repo', path: '/repo', profile: 'work', isAuto: true });
    expect(stub.requests.at(-1)).toEqual({
      method: 'projects.rename',
      params: { id: '/repo', path: '/repo', profile: 'work', is_auto: true, name: 'Work Repo' },
    });
  });

  it('distinguishes an omitted project profile from an explicit null profile', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);

    await service.listProjects(7);
    await service.listProjects(7, null);

    expect(stub.requests).toEqual([
      { method: 'projects.tree', params: {} },
      { method: 'projects.tree', params: { profile: null } },
    ]);
  });

  it('rejects a non-absolute Hermes project root before returning it', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(async (method: string) => {
      if (method === 'projects.resolve') {
        return { project_id: 'p_repo', profile: null, root: 'relative/repo', is_auto: false };
      }
      return { accepted: true };
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.resolveProject(7, { id: 'p_repo', path: '/repo', profile: null, isAuto: false })
    ).rejects.toThrow(/existing absolute directory/i);
  });

  it('passes desktop model choices through the native Hermes session contract', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);

    await service.createSession(1, {
      workspaceKind: 'project',
      projectId: 'p_repo',
      cwd: process.cwd(),
      model: 'claude-sonnet-4-20250514',
      provider: 'anthropic',
      reasoningEffort: 'high',
      fast: true,
    });

    expect(stub.requests.at(-1)).toEqual({
      method: 'session.create',
      params: {
        cwd: process.cwd(),
        source: 'desktop',
        workspace_kind: 'project',
        project_id: 'p_repo',
        model: 'claude-sonnet-4-20250514',
        provider: 'anthropic',
        reasoning_effort: 'high',
        fast: true,
      },
    });
  });

  it('routes native events only to the owner and preserves terminal status', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: any[] = [];
    service.onEvent((event) => events.push(event));
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    stub.emitEvent({
      type: 'message.complete',
      session_id: 's1',
      payload: { text: 'partial', status: 'interrupted' },
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      ownerId: 7,
      type: 'message.complete',
      payload: { status: 'interrupted' },
      session_id: 's1',
    });
  });

  it('resumes stored sessions and keeps the Hermes live id internal to the adapter', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: any[] = [];
    service.onEvent((event) => events.push(event));

    await service.activateSession(4, 'saved-1');
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.resume',
      params: { session_id: 'saved-1', omit_messages: true, source: 'desktop' },
    });

    await service.getHistory(4, 'saved-1');
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.history',
      params: { session_id: 'live-1' },
    });

    await service.submitPrompt(4, { sessionId: 'saved-1', text: 'continue' });
    expect(stub.requests.at(-1)).toEqual({
      method: 'prompt.submit',
      params: { session_id: 'live-1', text: 'continue' },
    });

    stub.emitEvent({
      type: 'message.delta',
      session_id: 'live-1',
      payload: { text: 'ok' },
    });
    expect(events.at(-1)).toMatchObject({ ownerId: 4, session_id: 'saved-1' });
  });

  it('resumes and reactivates a listed named-profile session in its exact profile', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'shared-public',
                stored_session_id: 'stored-work',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
            session_id: 'live-work',
          };
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(4, { archived: 'exclude', profile: 'work' });

    await service.activateSession(4, listed!.sessionId);
    await service.activateSession(4, listed!.sessionId);

    expect(stub.requests.slice(-2)).toEqual([
      {
        method: 'session.resume',
        params: {
          session_id: 'stored-work',
          omit_messages: true,
          source: 'desktop',
          profile: 'work',
        },
      },
      {
        method: 'session.activate',
        params: { session_id: 'live-work', profile: 'work' },
      },
    ]);
  });

  it('restores and deletes listed named-profile durable sessions through their exact target', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'stored-work-archive',
                stored_session_id: 'stored-work-archive',
                profile: 'work',
              },
            ],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(4, { archived: 'only', profile: 'work' });

    await service.setSessionArchived(4, listed!.sessionId, false);
    await service.deleteSession(4, listed!.sessionId);

    expect(stub.requests.slice(-2)).toEqual([
      {
        method: 'session.archive',
        params: { session_id: 'stored-work-archive', archived: false, profile: 'work' },
      },
      {
        method: 'session.delete',
        params: { session_id: 'stored-work-archive', profile: 'work' },
      },
    ]);
  });

  it('closes the live session before deleting its durable Hermes transcript', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(4, 'saved-1');

    await service.deleteSession(4, 'saved-1');

    expect(stub.requests.slice(-2)).toEqual([
      { method: 'session.close', params: { session_id: 'live-1' } },
      { method: 'session.delete', params: { session_id: 'saved-1' } },
    ]);
  });

  it('keeps ownership and does not delete when close only parks a queued session', async () => {
    const stub = stubSupervisor();
    const request = stub.port.request.getMockImplementation()!;
    stub.port.request.mockImplementation(async (method, params) => {
      if (method === 'session.close') {
        stub.requests.push({ method, params });
        return { closed: false, parked: true };
      }
      return request(method, params);
    });
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(4, 'saved-1');

    await expect(service.deleteSession(4, 'saved-1')).rejects.toThrow(/queued|active/i);
    expect(stub.requests.slice(-2)).toEqual([
      { method: 'session.close', params: { session_id: 'live-1' } },
      { method: 'session.activate', params: { session_id: 'live-1', omit_messages: true } },
    ]);
    expect(stub.requests.some(({ method }) => method === 'session.delete')).toBe(false);
    // A failed close must not discard the owner/live mapping.
    await expect(service.deleteSession(5, 'saved-1')).rejects.toThrow(/does not own/i);
    stub.port.request.mockImplementation(request);
    await service.deleteSession(4, 'saved-1');
    expect(stub.requests.slice(-2).map(({ method }) => method)).toEqual([
      'session.close',
      'session.delete',
    ]);
  });

  it('keeps the parked refusal and owner if restoring the transport fails', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(4, 'saved-1');
    const reconnectError = new Error('transport restoration failed');
    stub.port.request.mockImplementation(async (method, params) => {
      stub.requests.push({ method, params });
      if (method === 'session.close') return { closed: false, parked: true };
      if (method === 'session.activate') throw reconnectError;
      return {};
    });
    await expect(service.deleteSession(4, 'saved-1')).rejects.toMatchObject({
      code: 4023,
      message: 'cannot delete an active queued session',
      cause: reconnectError,
    });
    expect(stub.requests.some(({ method }) => method === 'session.delete')).toBe(false);
    await expect(service.deleteSession(5, 'saved-1')).rejects.toThrow(/does not own/i);
  });

  it('deletes an inactive durable session without resuming it first', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);

    await service.deleteSession(4, 'saved-inactive');

    expect(stub.requests).toEqual([
      { method: 'session.delete', params: { session_id: 'saved-inactive' } },
    ]);
  });

  it('keeps another renderer from deleting an owned live session', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(4, 'saved-1');

    await expect(service.deleteSession(5, 'saved-1')).rejects.toThrow(/does not own/i);
    expect(stub.requests).toHaveLength(1);
  });

  it('keeps another renderer from deleting a created session through its stored id', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'draft-live',
            stored_session_id: 'draft-stored',
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(4, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.deleteSession(5, 'draft-stored')).rejects.toThrow(/does not own/i);
    expect(stub.requests).toHaveLength(1);
  });

  it('attaches another renderer to a created session through its stored id', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'draft-live',
            stored_session_id: 'draft-stored',
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(4, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.activateSession(5, 'draft-stored')).resolves.toBeUndefined();
    expect(stub.requests).toContainEqual({
      method: 'session.activate',
      params: { session_id: 'draft-live' },
    });
  });

  it('closes an owned created live session when deletion is requested by stored id', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'draft-live',
            stored_session_id: 'draft-stored',
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(4, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.deleteSession(4, 'draft-stored')).resolves.toBe('draft-live');

    expect(stub.requests.slice(-2)).toEqual([
      { method: 'session.close', params: { session_id: 'draft-live' } },
      { method: 'session.delete', params: { session_id: 'draft-stored' } },
    ]);
  });

  it('deletes a created session through its durable Hermes id', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'draft-live',
            stored_session_id: 'draft-stored',
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const created = await service.createSession(4, {
      projectId: 'fixture-project',
      workspaceKind: 'project',
      cwd: process.cwd(),
    });

    await service.deleteSession(4, created.sessionId);

    expect(stub.requests.slice(-2)).toEqual([
      { method: 'session.close', params: { session_id: 'draft-live' } },
      { method: 'session.delete', params: { session_id: 'draft-stored' } },
    ]);
  });

  it('keeps a created live id stable for its owner while other renderers see the stored id', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'draft-live',
            stored_session_id: 'draft-stored',
          };
        }
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'draft-stored',
                title: 'Persisted draft',
              },
            ],
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(4, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.listSessions(4)).resolves.toEqual([
      expect.objectContaining({ sessionId: 'draft-live', title: 'Persisted draft' }),
    ]);
    await expect(service.listSessions(5)).resolves.toEqual([
      expect.objectContaining({ sessionId: 'draft-stored', title: 'Persisted draft' }),
    ]);
  });

  it.each(['close', 'delete'] as const)(
    'cleans both created-session identity directions after %s',
    async (action) => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.create') {
            return {
              workspace_kind: params.workspace_kind,
              project_id: params.workspace_kind === 'project' ? params.project_id : null,
              cwd: params.workspace_kind === 'project' ? params.cwd : null,
              info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
              session_id: 'draft-live',
              stored_session_id: 'draft-stored',
            };
          }
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'draft-stored',
                  title: 'Persisted draft',
                },
              ],
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.createSession(4, {
        workspaceKind: 'project',
        projectId: 'fixture-project',
        cwd: process.cwd(),
      });

      if (action === 'close') await service.closeSession(4, 'draft-live');
      else await service.deleteSession(4, 'draft-live');

      await expect(service.listSessions(4)).resolves.toEqual([
        expect.objectContaining({ sessionId: 'draft-stored' }),
      ]);
    }
  );

  it('treats a closed unpersisted draft as deleted when Hermes reports no durable row', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'draft-live',
            stored_session_id: 'draft-stored',
          };
        }
        if (method === 'session.delete') {
          throw new OriaCoreJsonRpcError(4007, 'session not found');
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const created = await service.createSession(4, {
      projectId: 'fixture-project',
      workspaceKind: 'project',
      cwd: process.cwd(),
    });

    await expect(service.deleteSession(4, created.sessionId)).resolves.toBe('draft-live');
    await expect(service.getHistory(4, created.sessionId)).rejects.toThrow(/does not own/i);
    expect(stub.requests.slice(-2)).toEqual([
      { method: 'session.close', params: { session_id: 'draft-live' } },
      { method: 'session.delete', params: { session_id: 'draft-stored' } },
    ]);
  });

  it('does not swallow 4007 when deleting an unknown inactive durable session', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockRejectedValueOnce(new OriaCoreJsonRpcError(4007, 'session not found'));
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.deleteSession(4, 'unknown-stored')).rejects.toMatchObject({ code: 4007 });
  });

  it('does not swallow 4007 while closing a known created live session', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'draft-live',
            stored_session_id: 'draft-stored',
          };
        }
        if (method === 'session.close') {
          throw new OriaCoreJsonRpcError(4007, 'live session not found');
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(4, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.deleteSession(4, 'draft-live')).rejects.toMatchObject({ code: 4007 });
    expect(stub.requests.some(({ method }) => method === 'session.delete')).toBe(false);
  });

  it('does not swallow 4007 after closing a resumed durable session', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
            session_id: 'resumed-live',
          };
        if (method === 'session.delete') {
          throw new OriaCoreJsonRpcError(4007, 'stored session not found');
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(4, 'saved-durable');

    await expect(service.deleteSession(4, 'saved-durable')).rejects.toMatchObject({ code: 4007 });
  });

  it('attaches another renderer to an activated session and closes it only after the last release', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: Array<{ ownerId: number; session_id?: string }> = [];
    service.onEvent((event) => events.push(event));
    await service.activateSession(4, 'saved-1');
    await service.activateSession(5, 'saved-1');

    stub.emitEvent({ type: 'message.delta', session_id: 'live-1', payload: { text: 'hi' } });
    expect(events.map(({ ownerId }) => ownerId)).toEqual([4, 5]);

    await service.releaseOwner(5);
    expect(stub.requests.filter(({ method }) => method === 'session.close')).toHaveLength(0);
    await expect(service.getHistory(4, 'saved-1')).resolves.toHaveLength(1);

    await service.releaseOwner(4);
    expect(stub.requests.filter(({ method }) => method === 'session.close')).toEqual([
      { method: 'session.close', params: { session_id: 'live-1' } },
    ]);

    expect(stub.requests.filter(({ method }) => method === 'session.resume')).toHaveLength(1);
    expect(stub.requests).toContainEqual({
      method: 'session.activate',
      params: { session_id: 'live-1' },
    });
  });

  it('archives an inactive durable session without activating it', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);

    await service.setSessionArchived(4, 'saved-2', true);

    expect(stub.requests).toEqual([
      {
        method: 'session.archive',
        params: { session_id: 'saved-2', archived: true },
      },
    ]);
  });

  it('closes an owned live session before changing its durable archive state', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(4, 'saved-1');

    await service.setSessionArchived(4, 'saved-1', true);

    expect(stub.requests.slice(-2)).toEqual([
      { method: 'session.close', params: { session_id: 'live-1' } },
      {
        method: 'session.archive',
        params: { session_id: 'saved-1', archived: true },
      },
    ]);
  });

  it('refuses to archive a session owned by another renderer', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(5, 'saved-1');
    const before = stub.requests.length;

    await expect(service.setSessionArchived(4, 'saved-1', true)).rejects.toThrow(/does not own/i);

    expect(stub.requests).toHaveLength(before);
  });

  it('refuses archive and delete while another renderer remains attached', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(4, 'saved-1');
    await service.activateSession(5, 'saved-1');
    const before = stub.requests.length;

    await expect(service.setSessionArchived(4, 'saved-1', true)).rejects.toThrow(
      /another renderer/i
    );
    await expect(service.deleteSession(4, 'saved-1')).rejects.toThrow(/another renderer/i);
    expect(stub.requests).toHaveLength(before);

    await service.releaseOwner(5);
    await expect(service.setSessionArchived(4, 'saved-1', true)).resolves.toBeUndefined();
  });

  it('updates created session metadata through its durable Hermes id', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'draft-live',
            stored_session_id: 'draft-stored',
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const created = await service.createSession(4, {
      projectId: 'fixture-project',
      workspaceKind: 'project',
      cwd: process.cwd(),
    });

    await service.updateSessionMetadata(4, created.sessionId, {
      title: 'Renamed',
      pinned: true,
    });

    expect(stub.requests.at(-1)).toEqual({
      method: 'session.metadata.update',
      params: { session_id: 'draft-stored', title: 'Renamed', pinned: true },
    });
  });

  it('rejects metadata and export access from a renderer that does not own the live session', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(4, 'saved-1');
    const before = stub.requests.length;

    await expect(service.updateSessionMetadata(5, 'saved-1', { pinned: true })).rejects.toThrow(
      /does not own/i
    );
    await expect(service.exportSessionPayload(5, 'saved-1')).rejects.toThrow(/does not own/i);
    expect(stub.requests).toHaveLength(before);
  });

  it('maps the allow-listed Hermes export payload to public JSON fields', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.export') {
          return {
            export: {
              schema_version: 1,
              exported_at: '2026-08-12T12:00:00+00:00',
              session: {
                id: 'saved-1',
                title: 'Exported',
                cwd: '/tmp/project',
                profile: 'default',
                source: 'desktop',
                started_at: 1_786_407_600,
                updated_at: 1_786_407_660,
                archived: false,
                pinned: true,
              },
              messages: [
                {
                  role: 'tool',
                  tool_id: 'call-1',
                  name: 'terminal',
                  context: 'pwd',
                  args: { command: 'pwd' },
                  result: '/tmp/project',
                  status: 'complete',
                  timestamp: 1_786_407_630,
                  row_id: 42,
                  display_metadata: {
                    reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_640 }],
                  },
                },
              ],
            },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.exportSessionPayload(4, 'saved-1')).resolves.toEqual({
      schemaVersion: 1,
      exportedAt: '2026-08-12T12:00:00.000Z',
      session: {
        id: 'saved-1',
        title: 'Exported',
        cwd: '/tmp/project',
        profile: 'default',
        source: 'desktop',
        startedAt: '2026-08-11T00:20:00.000Z',
        updatedAt: '2026-08-11T00:21:00.000Z',
        archived: false,
        pinned: true,
      },
      messages: [
        {
          role: 'tool',
          content: 'pwd',
          timestamp: '2026-08-11T00:20:30.000Z',
          toolId: 'call-1',
          toolName: 'terminal',
          toolContext: 'pwd',
          toolArgs: { command: 'pwd' },
          toolResult: '/tmp/project',
          toolStatus: 'complete',
          rowId: 42,
          reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_640 }],
        },
      ],
    });
    expect(stub.requests).toEqual([
      { method: 'session.export', params: { session_id: 'saved-1' } },
    ]);
  });

  it('exports archived conversation payloads from the authoritative available source', async () => {
    const stub = stubSupervisor();
    const fullExport = {
      schema_version: 1,
      exported_at: '2026-08-12T12:00:00+00:00',
      session: {
        id: 'stored-full',
        title: 'Full source',
        cwd: null,
        profile: null,
        source: 'desktop',
        started_at: null,
        updated_at: null,
        archived: true,
        pinned: false,
      },
      messages: [],
    };
    const semanticSource = {
      schema_version: 1,
      logical_session_id: 'stored-semantic',
      source_session_ids: ['stored-semantic'],
      sessions: [],
    };
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'stored-full',
                stored_session_id: 'stored-full',
                profile: null,
              },
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'semantic-public',
                stored_session_id: 'stored-semantic',
                profile: 'work',
              },
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'only-public',
                stored_session_id: 'stored-only',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.semantic_archive.get') {
          if (params.session_id === 'stored-full') {
            throw new OriaCoreJsonRpcError(4007, 'semantic archive not found');
          }
          const semanticOnly = params.session_id === 'stored-only';
          return {
            state: semanticOnly ? 'semantic_only' : 'committed',
            archive: {
              archive_id: semanticOnly ? 'archive-only' : 'archive-semantic',
              logical_session_id: params.session_id,
              source_session_ids: [params.session_id],
              source_message_count: 1,
              content: { schema_version: 1, overview: 'Summary' },
              retain_source: false,
            },
          };
        }
        if (method === 'session.export') return { export: fullExport };
        if (method === 'session.semantic_archive.export_source') {
          return { export: semanticSource };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.listSessions(51, { archived: 'only' });

    await expect(service.exportArchivedConversationPayload(51, 'stored-full')).resolves.toEqual({
      kind: 'full_source',
      payload: expect.objectContaining({
        schemaVersion: 1,
        session: expect.objectContaining({ id: 'stored-full' }),
      }),
    });
    await expect(
      service.exportArchivedConversationPayload(51, 'oria-core-profile:work:semantic-public')
    ).resolves.toEqual({ kind: 'semantic_source', payload: semanticSource });
    await expect(
      service.exportArchivedConversationPayload(51, 'oria-core-profile:work:only-public')
    ).resolves.toEqual({
      kind: 'semantic_only',
      payload: expect.objectContaining({
        state: 'semantic_only',
        archiveId: 'archive-only',
        logicalSessionId: 'stored-only',
      }),
    });

    expect(stub.requests).toContainEqual({
      method: 'session.semantic_archive.export_source',
      params: { session_id: 'stored-semantic', profile: 'work' },
    });
    expect(
      stub.requests.filter((request) => request.method === 'session.semantic_archive.export_source')
    ).toHaveLength(1);
  });

  it('does not downgrade semantic source export failures to full source', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'semantic',
                stored_session_id: 'stored-semantic',
                profile: 'work',
              },
            ],
          };
        }
        if (method === 'session.semantic_archive.get') {
          return {
            state: 'committed',
            archive: {
              archive_id: 'archive-semantic',
              logical_session_id: 'stored-semantic',
              source_session_ids: ['stored-semantic'],
              source_message_count: 1,
              content: { schema_version: 1, overview: 'Summary' },
              retain_source: false,
            },
          };
        }
        if (method === 'session.semantic_archive.export_source') {
          throw new OriaCoreJsonRpcError(4007, 'archive disappeared during export');
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.listSessions(52, { archived: 'only' });

    await expect(
      service.exportArchivedConversationPayload(52, 'oria-core-profile:work:semantic')
    ).rejects.toThrow('archive disappeared during export');
    expect(stub.requests.some((request) => request.method === 'session.export')).toBe(false);
  });

  it('preserves live export profile after another renderer lists the same id in launch', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
            session_id: 'shared',
            stored_session_id: 'shared',
          };
        }
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'shared',
                stored_session_id: 'shared',
                profile: null,
              },
            ],
          };
        }
        if (method === 'session.semantic_archive.get') {
          return {
            state: 'committed',
            archive: {
              archive_id: 'archive-work',
              logical_session_id: 'shared',
              source_session_ids: ['shared'],
              source_message_count: 1,
              content: { schema_version: 1, overview: 'Summary' },
              retain_source: false,
            },
          };
        }
        if (method === 'session.semantic_archive.export_source') {
          return {
            export: { schema_version: 1, logical_session_id: 'shared', sessions: [] },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(41, {
      projectId: 'fixture-project',
      workspaceKind: 'project',
      cwd: process.cwd(),
      profile: 'work',
    });
    await service.listSessions(42, { archived: 'only' });

    await expect(service.exportArchivedConversationPayload(41, 'shared')).resolves.toEqual({
      kind: 'semantic_source',
      payload: { schema_version: 1, logical_session_id: 'shared', sessions: [] },
    });
    expect(
      stub.requests.filter((request) => request.method.startsWith('session.semantic_archive.'))
    ).toEqual([
      {
        method: 'session.semantic_archive.get',
        params: { session_id: 'shared', profile: 'work' },
      },
      {
        method: 'session.semantic_archive.export_source',
        params: { session_id: 'shared', profile: 'work' },
      },
    ]);
  });

  it('validates semantic archive responses, maps snake_case, and scopes progress', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: any[] = [];
    service.onEvent((event) => events.push(event));
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'saved-archive',
                title: 'Archive',
                profile: 'work-profile',
              },
            ],
          };
        }
        if (method === 'session.semantic_archive.create') {
          const operationId = String(params.operation_id);
          stub.emitEvent({
            type: 'semantic_archive.progress',
            session_id: 'logical-root',
            payload: { operation_id: operationId, status: 'generating' },
          });
          return {
            operation_id: operationId,
            state: 'preview',
            warnings: [],
            preview: {
              preview_token: 'preview-1',
              logical_session_id: 'saved-archive',
              source_session_ids: ['saved-archive'],
              source_message_count: 12,
              content: { schema_version: 1, overview: 'Summary' },
              created_at: 10,
              expires_at: 20,
              generator_provider: 'openai',
              generator_model: 'gpt-test',
              memory_sync_state: 'disabled',
              memory_sync_error: null,
            },
          };
        }
        return {};
      }
    );

    await service.listSessions(8, { archived: 'only' });
    await expect(
      service.createSemanticArchive(8, 'oria-core-profile:work-profile:saved-archive')
    ).resolves.toMatchObject({
      operationId: expect.any(String),
      state: 'preview',
      preview: {
        previewToken: 'preview-1',
        logicalSessionId: 'saved-archive',
        sourceMessageCount: 12,
        generatorModel: 'gpt-test',
      },
    });
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.semantic_archive.create',
      params: {
        session_id: 'saved-archive',
        operation_id: expect.any(String),
        profile: 'work-profile',
      },
    });
    expect(events).toEqual([
      expect.objectContaining({
        ownerId: 8,
        type: 'semantic_archive.progress',
        session_id: 'oria-core-profile:work-profile:saved-archive',
        payload: { operationId: expect.any(String), status: 'generating' },
      }),
    ]);
  });

  it('routes semantic archive reads to the authoritative profile for each session', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'alpha-session',
                profile: 'alpha',
              },
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                session_id: 'beta-session',
                profile: 'beta',
              },
            ],
          };
        }
        if (method === 'session.semantic_archive.get') {
          const sessionId = String(params.session_id);
          return {
            state: 'committed',
            archive: {
              archive_id: `archive-${sessionId}`,
              logical_session_id: sessionId,
              source_session_ids: [sessionId],
              source_message_count: 1,
              content: { schema_version: 1, overview: sessionId },
              retain_source: false,
            },
          };
        }
        return {};
      }
    );

    await service.listSessions(3, { archived: 'only' });
    await service.getSemanticArchive(3, { sessionId: 'oria-core-profile:alpha:alpha-session' });
    await service.getSemanticArchive(3, { sessionId: 'oria-core-profile:beta:beta-session' });

    expect(stub.requests.slice(-2)).toEqual([
      {
        method: 'session.semantic_archive.get',
        params: { session_id: 'alpha-session', profile: 'alpha' },
      },
      {
        method: 'session.semantic_archive.get',
        params: { session_id: 'beta-session', profile: 'beta' },
      },
    ]);
  });

  it('routes session-id semantic archive lifecycle mutations to exact durable targets', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return params.profile === 'batch-profile'
            ? {
                sessions: [
                  {
                    workspace_kind: 'projectless',
                    project_id: null,
                    cwd: null,
                    session_id: 'fake-public-2',
                    stored_session_id: 'fake-stored-2',
                    profile: 'batch-profile',
                  },
                ],
              }
            : {
                sessions: [
                  {
                    workspace_kind: 'projectless',
                    project_id: null,
                    cwd: null,
                    session_id: 'default-public-2',
                    stored_session_id: 'default-stored-2',
                    profile: null,
                  },
                ],
              };
        }
        if (method === 'session.semantic_archive.cancel') {
          return { cancelled: true };
        }
        if (method === 'session.semantic_archive.retain_source') {
          return {
            state: 'committed',
            archive: {
              archive_id: `archive-${String(params.session_id)}`,
              logical_session_id: params.session_id,
              source_session_ids: [params.session_id],
              source_message_count: 1,
              content: { schema_version: 1, overview: 'Summary' },
              retain_source: params.retain,
            },
          };
        }
        if (method === 'session.semantic_archive.purge_source') {
          return { result: { purged: true, status: 'purged' } };
        }
        return { accepted: true };
      }
    );

    await service.listSessions(6, { archived: 'only' });
    await service.listSessions(6, { archived: 'only', profile: 'batch-profile' });

    await service.cancelSemanticArchive(6, { sessionId: 'default-public-2' });
    await service.retainSemanticArchiveSource(6, 'default-public-2', true);
    await service.purgeSemanticArchiveSource(6, 'default-public-2');
    await service.cancelSemanticArchive(6, {
      sessionId: 'oria-core-profile:batch-profile:fake-public-2',
    });
    await service.retainSemanticArchiveSource(
      6,
      'oria-core-profile:batch-profile:fake-public-2',
      false
    );
    await service.purgeSemanticArchiveSource(6, 'oria-core-profile:batch-profile:fake-public-2');

    expect(stub.requests.slice(-6)).toEqual([
      {
        method: 'session.semantic_archive.cancel',
        params: { session_id: 'default-stored-2' },
      },
      {
        method: 'session.semantic_archive.retain_source',
        params: { session_id: 'default-stored-2', retain: true },
      },
      {
        method: 'session.semantic_archive.purge_source',
        params: { session_id: 'default-stored-2', confirmed: true },
      },
      {
        method: 'session.semantic_archive.cancel',
        params: { session_id: 'fake-stored-2', profile: 'batch-profile' },
      },
      {
        method: 'session.semantic_archive.retain_source',
        params: { session_id: 'fake-stored-2', retain: false, profile: 'batch-profile' },
      },
      {
        method: 'session.semantic_archive.purge_source',
        params: {
          session_id: 'fake-stored-2',
          confirmed: true,
          profile: 'batch-profile',
        },
      },
    ]);
  });

  it('serializes semantic generation across physical ids of one logical conversation', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    let releaseCreate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method !== 'session.semantic_archive.create') return {};
        await gate;
        return {
          operation_id: params.operation_id,
          state: 'preview',
          warnings: [],
          preview: {
            preview_token: 'preview-serialized',
            logical_session_id: 'root',
            source_session_ids: ['root', 'tip'],
            source_message_count: 2,
            content: { schema_version: 1, overview: 'Summary' },
            created_at: 10,
            expires_at: 20,
          },
        };
      }
    );

    const first = service.createSemanticArchive(8, 'tip');
    await expect(service.createSemanticArchive(9, 'root')).rejects.toThrow(
      /already running for tip/i
    );
    releaseCreate?.();
    await expect(first).resolves.toMatchObject({ operationId: expect.any(String) });

    expect(
      stub.requests.filter((request) => request.method === 'session.semantic_archive.create')
    ).toHaveLength(1);
  });

  it('keeps destructive confirmation in the service and opens archive continuations', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.semantic_archive.purge_source') {
          return { result: { purged: true, status: 'purged' } };
        }
        if (method === 'session.semantic_archive.continue') {
          return {
            session_id: 'live-new',
            stored_session_id: 'stored-new',
            archive_id: 'archive-1',
            continued_from_logical_session_id: 'root',
            title: 'Topic — from archive',
            workspace_kind: 'project',
            project_id: 'project-1',
            cwd: '/workspace',
            info: { cwd: '/workspace', projectless_output_directory: null },
            lossy: true,
            restored: false,
          };
        }
        return {};
      }
    );

    await service.purgeSemanticArchiveSource(9, 'root');
    const continued = await service.continueFromSemanticArchive(9, 'root');

    expect(stub.requests.slice(-2)).toEqual([
      {
        method: 'session.semantic_archive.purge_source',
        params: { session_id: 'root', confirmed: true },
      },
      {
        method: 'session.semantic_archive.continue',
        params: { session_id: 'root', source: 'desktop' },
      },
    ]);
    expect(continued).toMatchObject({
      sessionId: 'live-new',
      storedSessionId: 'stored-new',
      workspaceKind: 'project',
      projectId: 'project-1',
      cwd: '/workspace',
      lossy: true,
      restored: false,
    });
    await expect(service.getHistory(9, 'live-new')).resolves.toEqual([]);
  });

  it('keeps projectless archive continuation paths private and discards malformed continuations', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    let malformed = false;
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.semantic_archive.continue') {
          return {
            session_id: malformed ? 'live-bad' : 'live-projectless',
            stored_session_id: malformed ? 'stored-bad' : 'stored-projectless',
            archive_id: 'archive-1',
            continued_from_logical_session_id: 'root',
            title: 'Topic — from archive',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: malformed ? '/must-not-leak' : null,
            info: {
              cwd: '/managed/work',
              projectless_output_directory: '/managed/outputs',
            },
            lossy: true,
            restored: false,
          };
        }
        return {};
      }
    );

    await expect(service.continueFromSemanticArchive(9, 'root')).resolves.toMatchObject({
      sessionId: 'live-projectless',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
    });

    malformed = true;
    await expect(service.continueFromSemanticArchive(9, 'root')).rejects.toThrow(
      /invalid projectless workspace/i
    );
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.semantic_archive.continuation.discard',
      params: { session_id: 'live-bad' },
    });
  });

  it('does not expose approval through the generic prompt response contract', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(
      service.respond(7, {
        kind: 'approval',
        sessionId: 's1',
        choice: 'once',
      } as never)
    ).rejects.toThrow();

    expect(stub.requests.some((request) => request.method === 'approval.respond')).toBe(false);
  });

  it('lists and responds to exact native approvals without inventing grants', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    await expect(service.listApprovals(7, 's1')).resolves.toEqual([
      expect.objectContaining({
        approvalId: 'approval-1',
        choices: ['once', 'session', 'always', 'deny'],
        status: 'pending',
      }),
    ]);
    await expect(
      service.respondApproval(7, {
        sessionId: 's1',
        approvalId: 'approval-stale',
        choice: 'always',
      })
    ).resolves.toEqual({ resolved: 0, approvalId: 'approval-stale', choice: 'always' });
    expect(stub.requests.slice(-2)).toEqual([
      { method: 'approval.list', params: { session_id: 's1' } },
      {
        method: 'approval.respond',
        params: { session_id: 's1', approval_id: 'approval-stale', choice: 'always' },
      },
    ]);
    await expect(service.listApprovals(8, 's1')).rejects.toThrow(/does not own/i);
  });

  it('fails closed on malformed approval resolutions', async () => {
    for (const response of [
      { resolved: 2, approval_id: 'approval-1', choice: 'once' },
      { resolved: 1, approval_id: 'approval-other', choice: 'once' },
      { resolved: 1, approval_id: 'approval-1', choice: 'always' },
    ]) {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          if (method === 'session.create') {
            return {
              workspace_kind: params.workspace_kind,
              project_id: params.workspace_kind === 'project' ? params.project_id : null,
              cwd: params.workspace_kind === 'project' ? params.cwd : null,
              info: { cwd: params.workspace_kind === 'project' ? params.cwd : process.cwd() },
              session_id: 's1',
              stored_session_id: 's1',
            };
          }
          if (method === 'approval.respond') return response;
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.createSession(7, {
        workspaceKind: 'project',
        projectId: 'fixture-project',
        cwd: process.cwd(),
      });
      await expect(
        service.respondApproval(7, {
          sessionId: 's1',
          approvalId: 'approval-1',
          choice: 'once',
        })
      ).rejects.toThrow(/invalid approval resolution/i);
    }
  });

  it('routes managed-worker clarification to the original execution generation', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const listener = vi.fn();
    service.onEvent(listener);
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });
    const event = {
      type: 'clarify.request',
      session_id: 's1',
      payload: { prompt_id: 'worker-prompt', execution_generation: 5, question: 'Proceed?' },
    };
    stub.emitEvent(event);
    const response = {
      kind: 'clarify',
      sessionId: 's1',
      requestId: 'worker-clarify:5:worker-prompt',
      answer: 'Yes',
    } as const;
    expect(listener.mock.lastCall?.[0]).toMatchObject({
      ownerId: 7,
      payload: { request_id: response.requestId, question: 'Proceed?' },
    });
    await expect(service.respond(8, response)).rejects.toThrow(/does not own/);
    stub.emitEvent({
      ...event,
      type: 'clarify.settled',
      payload: { ...event.payload, execution_generation: 4 },
    });
    stub.port.request.mockResolvedValueOnce({ status: 'resolved', prompt_id: 'worker-prompt' });
    await service.respond(7, response);
    expect(stub.port.request).toHaveBeenLastCalledWith('clarify.respond', {
      session_id: 's1',
      execution_generation: 5,
      prompt_id: 'worker-prompt',
      answer: 'Yes',
    });
    await expect(service.respond(7, response)).rejects.toThrow(/no longer available/);
  });

  it('strips non-public approval event fields before notifying owners', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: any[] = [];
    service.onEvent((event) => events.push(event));
    await service.createSession(7, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });

    stub.emitEvent({
      type: 'approval.request',
      session_id: 's1',
      payload: {
        approval_id: 'approval-1',
        command: 'redacted',
        description: 'redacted risk',
        choices: ['once', 'deny'],
        created_at: 1,
        expires_at: 2,
        status: 'pending',
        pattern_keys: ['must-not-cross'],
        raw_command: 'secret',
      },
    });

    expect(events.at(-1)?.payload).toEqual({
      approval_id: 'approval-1',
      command: 'redacted',
      description: 'redacted risk',
      choices: ['once', 'deny'],
      created_at: 1,
      expires_at: 2,
      status: 'pending',
    });

    const beforeInvalid = events.length;
    stub.emitEvent({
      type: 'approval.resolved',
      session_id: 's1',
      payload: {
        approval_id: 'approval-1',
        command: 'redacted',
        description: 'redacted risk',
        choices: ['once', 'deny'],
        created_at: 1,
        expires_at: 2,
        status: 'approved_always',
        choice: 'always',
      },
    });
    expect(events).toHaveLength(beforeInvalid);
  });

  it('keeps recovery provisional while a replacement gateway is starting', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: any[] = [];
    service.onEvent((event) => events.push(event));
    await service.createSession(9, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });
    await service.submitPrompt(9, { sessionId: 's1', text: 'long task' });
    stub.emitStatus({
      state: 'restarting',
      version: 'fixture-version',
      commit: 'fixture-commit',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'exit 9', exitCode: 9 },
    });
    expect(events.at(-1)).toMatchObject({
      ownerId: 9,
      type: 'host.runtime-exit',
      payload: { status: 'reconnecting' },
    });
    expect(() => service.getOwnedSessionCwd(9, 's1')).toThrow(/own/i);
  });

  it('turns a process crash into host interruption evidence, never success', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: any[] = [];
    service.onEvent((event) => events.push(event));
    await service.createSession(9, {
      workspaceKind: 'project',
      projectId: 'fixture-project',
      cwd: process.cwd(),
    });
    await service.submitPrompt(9, { sessionId: 's1', text: 'long task' });

    stub.emitStatus({
      state: 'crashed',
      version: 'fixture-version',
      commit: 'fixture-commit',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'exit 9', exitCode: 9 },
    });

    expect(events.at(-1)).toMatchObject({
      ownerId: 9,
      type: 'host.runtime-exit',
      payload: { status: 'interrupted' },
    });
    expect(events.some((event) => event.payload?.status === 'complete')).toBe(false);
  });

  it('resolves preview files only from the created session native cwd and gates ownership', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'oria-core-service-preview-'));
    previewTempDirs.push(cwd);
    await writeFile(path.join(cwd, 'report.md'), '# owned');
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);

    await service.createSession(41, {
      projectId: 'fixture-project',
      workspaceKind: 'project',
      cwd,
    });

    expect(service.getOwnedSessionCwd(41, 's1')).toBe(cwd);
    await expect(
      service.resolvePreviewTarget(41, { sessionId: 's1', target: './report.md' })
    ).resolves.toMatchObject({
      kind: 'file',
      path: await realpath(path.join(cwd, 'report.md')),
      content: '# owned',
      truncated: false,
    });
    const url = 'http://127.0.0.1:49123/token/report.md';
    const registerPreview = vi
      .spyOn(localPreviewServer, 'registerAuthorizedLocalBrowserPreview')
      .mockResolvedValue(url);
    try {
      const filePath = await realpath(path.join(cwd, 'report.md'));
      await expect(
        service.resolvePreviewTarget(41, { sessionId: 's1', target: filePath, preferBrowser: true })
      ).resolves.toEqual({ kind: 'url', label: 'report.md', source: filePath, url });
      expect(registerPreview).toHaveBeenCalledExactlyOnceWith({
        filePath,
        allowedRoot: await realpath(cwd),
      });
    } finally {
      registerPreview.mockRestore();
    }
    await expect(
      service.resolvePreviewTarget(42, {
        sessionId: 's1',
        target: './report.md',
        preferBrowser: true,
      })
    ).rejects.toThrow(/does not own/i);
  });

  it('uses the resumed session info cwd and forgets it during cleanup', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'oria-core-service-resume-'));
    previewTempDirs.push(cwd);
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            session_id: 'live-resumed',
            info: { cwd },
          };
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await service.activateSession(9, 'stored-9');
    expect(service.getOwnedSessionCwd(9, 'stored-9')).toBe(cwd);
    await service.closeSession(9, 'stored-9');
    expect(() => service.getOwnedSessionCwd(9, 'stored-9')).toThrow(/does not own/i);
  });

  it('closes every owned live session before releasing an owner and permits a clean resume', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'oria-core-release-owner-'));
    previewTempDirs.push(cwd);
    const stub = stubSupervisor();
    let resumeCount = 0;
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.resume') {
          resumeCount += 1;
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            session_id: `released-live-${resumeCount}`,
            info: { cwd },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await service.activateSession(4, 'saved-release');
    await service.releaseOwner(4);
    expect(stub.requests).toContainEqual({
      method: 'session.close',
      params: { session_id: 'released-live-1' },
    });
    expect(() => service.getOwnedSessionCwd(4, 'saved-release')).toThrow(/does not own/i);

    await service.activateSession(5, 'saved-release');
    expect(stub.requests.filter(({ method }) => method === 'session.resume')).toHaveLength(2);
    expect(service.getOwnedSessionCwd(5, 'saved-release')).toBe(cwd);
  });

  it('deduplicates concurrent close and owner release without closing another owner session', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'oria-core-release-race-'));
    previewTempDirs.push(cwd);
    const stub = stubSupervisor();
    let resolveClose!: () => void;
    const closeGate = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.resume') {
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            session_id: params.session_id === 'owned-a' ? 'live-a' : 'live-b',
            info: { cwd },
          };
        }
        if (method === 'session.close' && params.session_id === 'live-a') await closeGate;
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(10, 'owned-a');
    await service.activateSession(11, 'owned-b');

    const explicitClose = service.closeSession(10, 'owned-a');
    const release = service.releaseOwner(10);
    const replacementActivation = service.activateSession(12, 'owned-a');
    await Promise.resolve();
    expect(
      stub.requests.filter(
        ({ method, params }) => method === 'session.close' && params.session_id === 'live-a'
      )
    ).toHaveLength(1);
    expect(
      stub.requests.some(
        ({ method, params }) => method === 'session.close' && params.session_id === 'live-b'
      )
    ).toBe(false);
    resolveClose();
    await Promise.all([explicitClose, release, replacementActivation]);
    expect(service.getOwnedSessionCwd(11, 'owned-b')).toBe(cwd);
    expect(service.getOwnedSessionCwd(12, 'owned-a')).toBe(cwd);
  });

  it('records an unconfirmed native close when shutdown cancels owner release', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(12, 'saved-1');
    stub.port.request.mockRejectedValueOnce(new OriaCoreShutdownError());
    const diagnostic = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const failure = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await service.releaseOwner(12);
      expect(() => service.getOwnedSessionCwd(12, 'saved-1')).toThrow(/does not own/i);
      expect(diagnostic).toHaveBeenCalledWith(
        expect.stringMatching(/saved-1.*native close unconfirmed.*shutdown/i)
      );
      expect(failure).not.toHaveBeenCalled();
    } finally {
      diagnostic.mockRestore();
      failure.mockRestore();
    }
  });

  it('clears released ownership even when native close fails and records a diagnostic', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'oria-core-release-failure-'));
    previewTempDirs.push(cwd);
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.resume')
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            session_id: 'live-failure',
            info: { cwd },
          };
        if (method === 'session.close') throw new Error('native close failed');
        return { accepted: true };
      }
    );
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const service = createOriaCoreRuntimeService(stub.port);
    await service.activateSession(12, 'saved-failure');

    await expect(service.releaseOwner(12)).resolves.toBeUndefined();
    expect(() => service.getOwnedSessionCwd(12, 'saved-failure')).toThrow(/does not own/i);
    expect(diagnostic).toHaveBeenCalledWith(expect.stringMatching(/saved-failure.*close/i));
    diagnostic.mockRestore();
  });

  it('never promotes a session.list cwd into native workspace authority', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                session_id: 'stored-forged',
                title: 'Listed',
                workspace_kind: 'project',
                project_id: 'p_forged',
                cwd: '/tmp/forged-list-cwd',
              },
            ],
          };
        }
        if (method === 'session.resume') {
          return {
            session_id: 'live-forged',
            workspace_kind: 'project',
            project_id: 'p_forged',
            cwd: '/tmp/forged-list-cwd',
            info: { cwd: '/tmp/actual-native-cwd' },
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listSessions(19)).resolves.toEqual([
      expect.objectContaining({ sessionId: 'stored-forged', cwd: '/tmp/forged-list-cwd' }),
    ]);
    expect(() => service.getOwnedSessionCwd(19, 'stored-forged')).toThrow(/does not own/i);

    await service.activateSession(19, 'stored-forged');
    expect(service.getOwnedSessionCwd(19, 'stored-forged')).toBe('/tmp/actual-native-cwd');
  });

  describe('profile handoff authority', () => {
    const handoffContext = {
      schema_version: 1,
      objective: 'Review claims',
      original_request: 'Check the claims',
      facts: ['One fact'],
      decisions: ['Require evidence'],
      completed: [],
      remaining: ['Review copy'],
      risks: ['Regulatory mismatch'],
      workspace: null,
      attachments: [] as Array<{ id: string; filename: string }>,
    };

    const previewResponse = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      preview: {
        preview_token: 'preview-1',
        handoff_id: 'preview-1',
        workflow_id: 'workflow-1',
        source: { profile: 'work', stored_session_id: 'stored-source' },
        target_profile: 'compliance',
        package: handoffContext,
        package_hash: 'a'.repeat(64),
        source_revision: 'b'.repeat(64),
        expires_at: 1_786_407_600,
        capabilities: { profile_available: true, same_workspace: false },
        ...overrides,
      },
    });

    const receiptResponse = (overrides: Record<string, unknown> = {}) => ({
      handoff_id: 'handoff-1',
      workflow_id: 'workflow-1',
      source: { profile: null, stored_session_id: 'stored-source' },
      target_profile: 'compliance',
      target: { profile: 'compliance', stored_session_id: 'stored-target' },
      handoff_ordinal: 1,
      package_json: handoffContext,
      package_hash: 'a'.repeat(64),
      source_revision: 'b'.repeat(64),
      title: 'Claims workflow',
      status: 'committed',
      error: null,
      prepared_at: 1_786_407_600,
      committing_at: 1_786_407_601,
      committed_at: 1_786_407_602,
      cancelled_at: null,
      recovery_required_at: null,
      archived: false,
      source_tombstone_title: null,
      ...overrides,
    });

    const committedHandoffResponse = (overrides: Record<string, unknown> = {}) => ({
      session_id: 'live-target',
      stored_session_id: 'stored-target',
      profile: 'compliance',
      workspace_kind: 'projectless',
      project_id: null,
      cwd: null,
      info: {
        cwd: process.cwd(),
        projectless_output_directory: path.join(process.cwd(), 'handoff-outputs'),
      },
      context: handoffContext,
      workflow: { workflow_id: 'workflow-1', title: 'Claims', archived: false },
      handoff: { handoff_id: 'preview-1', workflow_id: 'workflow-1' },
      ...overrides,
    });

    const preparedCommitService = async (
      response: Record<string, unknown>,
      sessions: Array<Record<string, unknown>> = [
        {
          session_id: 'source',
          stored_session_id: 'stored-source',
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
        },
      ]
    ) => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') return { sessions };
          if (method === 'profiles.list') return richProfilesList('compliance');
          if (method === 'session.handoff.prepare') {
            return previewResponse({
              source: { profile: null, stored_session_id: 'stored-source' },
            });
          }
          if (method === 'session.handoff.commit') return response;
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);
      await service.prepareProfileHandoff(41, {
        sourceSessionId: 'source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      return { service, stub };
    };

    it('rolls back a committed handoff whose workspace_kind is missing', async () => {
      const response = committedHandoffResponse({ workspace_kind: undefined });
      const { service, stub } = await preparedCommitService(response);

      await expect(service.commitProfileHandoff(41, 'preview-1')).rejects.toThrow(
        /backend is out of date and requires repair/i
      );

      expect(stub.requests).toContainEqual({
        method: 'session.handoff.rollback',
        params: { preview_token: 'preview-1' },
      });
      expect(stub.requests.some(({ method }) => method === 'session.close')).toBe(false);
      await expect(
        service.getHistory(41, 'oria-core-profile:compliance:live-target')
      ).rejects.toThrow(/does not own/i);
    });

    it.each([
      ['public cwd', { cwd: '/tmp/leaked-projectless-cwd' }],
      ['durable project id', { project_id: 'p_leaked' }],
    ])('rolls back a projectless handoff that exposes %s', async (_label, overrides) => {
      const { service, stub } = await preparedCommitService(committedHandoffResponse(overrides));

      await expect(service.commitProfileHandoff(41, 'preview-1')).rejects.toThrow(
        /invalid projectless workspace/i
      );
      expect(stub.requests).toContainEqual({
        method: 'session.handoff.rollback',
        params: { preview_token: 'preview-1' },
      });
      expect(stub.requests.some(({ method }) => method === 'session.close')).toBe(false);
      await expect(
        service.getHistory(41, 'oria-core-profile:compliance:live-target')
      ).rejects.toThrow(/does not own/i);
    });

    it('rolls back a project handoff that conflicts with its learned durable project id', async () => {
      const { service, stub } = await preparedCommitService(
        committedHandoffResponse({
          workspace_kind: 'project',
          project_id: 'p_wrong',
          cwd: process.cwd(),
        }),
        [
          {
            session_id: 'source',
            stored_session_id: 'stored-source',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
          },
          {
            session_id: 'known-target',
            stored_session_id: 'stored-target',
            profile: 'compliance',
            workspace_kind: 'project',
            project_id: 'p_expected',
            cwd: process.cwd(),
          },
        ]
      );

      await expect(service.commitProfileHandoff(41, 'preview-1')).rejects.toThrow(
        /project identity/i
      );
      expect(stub.requests).toContainEqual({
        method: 'session.handoff.rollback',
        params: { preview_token: 'preview-1' },
      });
      expect(stub.requests.some(({ method }) => method === 'session.close')).toBe(false);
      await expect(
        service.getHistory(41, 'oria-core-profile:compliance:live-target')
      ).rejects.toThrow(/does not own/i);
    });

    it('retains exact project identity for a valid handoff across release and resume', async () => {
      const exactProjectId = 'p_raw:Project/One';
      let resumeProjectId = exactProjectId;
      const response = committedHandoffResponse({
        workspace_kind: 'project',
        project_id: exactProjectId,
        cwd: process.cwd(),
      });
      const { service, stub } = await preparedCommitService(response);
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.resume') {
            return {
              session_id: 'resumed-target',
              workspace_kind: 'project',
              project_id: resumeProjectId,
              cwd: process.cwd(),
              info: { cwd: process.cwd() },
            };
          }
          if (method === 'session.list') {
            if (params.profile === 'compliance') {
              return {
                sessions: [
                  {
                    session_id: 'stored-target',
                    stored_session_id: 'stored-target',
                    profile: 'compliance',
                    workspace_kind: 'project',
                    project_id: exactProjectId,
                    cwd: process.cwd(),
                  },
                ],
              };
            }
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('compliance');
          if (method === 'session.handoff.prepare') {
            return previewResponse({
              source: { profile: null, stored_session_id: 'stored-source' },
            });
          }
          if (method === 'session.handoff.commit') return response;
          return { accepted: true };
        }
      );

      const committed = await service.commitProfileHandoff(41, 'preview-1');
      expect(service.getOwnedProjectSessionCwd(41, committed.sessionId)).toBe(process.cwd());
      await service.releaseOwner(41);
      const [listed] = await service.listSessions(42, { profile: 'compliance' });
      resumeProjectId = 'p_raw:Project/Two';

      await expect(service.activateSession(42, listed!.sessionId)).rejects.toThrow(
        /project identity/i
      );
      expect(stub.requests).toContainEqual({
        method: 'session.close',
        params: { session_id: 'resumed-target' },
      });
    });

    it('keeps a valid projectless handoff cwd private and project identity null', async () => {
      const effectiveCwd = path.join(process.cwd(), 'private-handoff-workspace');
      const { service } = await preparedCommitService(
        committedHandoffResponse({
          info: {
            cwd: effectiveCwd,
            projectless_output_directory: path.join(effectiveCwd, 'outputs'),
          },
        })
      );

      const committed = await service.commitProfileHandoff(41, 'preview-1');

      expect(service.getOwnedSessionCwd(41, committed.sessionId)).toBe(effectiveCwd);
      expect(() => service.getOwnedProjectSessionCwd(41, committed.sessionId)).toThrow(
        /project workspace/i
      );
    });

    it('keeps learned project identity isolated when Profiles share a stored session id', async () => {
      const projectByProfile = new Map([
        ['compliance', 'p_raw:Compliance/Exact'],
        ['qa', 'p_raw:QA/Exact'],
      ]);
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            const profile = typeof params.profile === 'string' ? params.profile : null;
            if (!profile) {
              return {
                sessions: [
                  {
                    workspace_kind: 'projectless',
                    project_id: null,
                    cwd: null,
                    session_id: 'source',
                    stored_session_id: 'stored-source',
                  },
                ],
              };
            }
            return {
              sessions: [
                {
                  session_id: 'shared-target',
                  stored_session_id: 'shared-target',
                  profile,
                  workspace_kind: 'project',
                  project_id: projectByProfile.get(profile),
                  cwd: process.cwd(),
                },
              ],
            };
          }
          if (method === 'profiles.list') {
            return richProfilesList(...projectByProfile.keys());
          }
          if (method === 'session.handoff.prepare') {
            const profile = String(params.target_profile);
            return previewResponse({
              preview_token: `preview-${profile}`,
              handoff_id: `preview-${profile}`,
              workflow_id: `workflow-${profile}`,
              source: { profile: null, stored_session_id: 'stored-source' },
              target_profile: profile,
            });
          }
          if (method === 'session.handoff.commit') {
            const profile = String(params.preview_token).replace('preview-', '');
            return committedHandoffResponse({
              session_id: `live-${profile}`,
              stored_session_id: 'shared-target',
              profile,
              workspace_kind: 'project',
              project_id: projectByProfile.get(profile),
              cwd: process.cwd(),
              workflow: {
                workflow_id: `workflow-${profile}`,
                title: profile,
                archived: false,
              },
              handoff: {
                handoff_id: `preview-${profile}`,
                workflow_id: `workflow-${profile}`,
              },
            });
          }
          if (method === 'session.resume') {
            const profile = String(params.profile);
            return {
              session_id: `resumed-${profile}`,
              workspace_kind: 'project',
              project_id: projectByProfile.get(profile),
              cwd: process.cwd(),
              info: { cwd: process.cwd() },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);
      for (const profile of projectByProfile.keys()) {
        await service.prepareProfileHandoff(41, {
          sourceSessionId: 'source',
          targetProfile: profile,
          attachmentIds: [],
        });
      }

      await expect(service.commitProfileHandoff(41, 'preview-compliance')).resolves.toMatchObject({
        profile: 'compliance',
        storedSessionId: 'shared-target',
      });
      await expect(service.commitProfileHandoff(41, 'preview-qa')).resolves.toMatchObject({
        profile: 'qa',
        storedSessionId: 'shared-target',
      });
      await service.releaseOwner(41);

      const compliance = await service.listSessions(42, { profile: 'compliance' });
      const qa = await service.listSessions(42, { profile: 'qa' });
      await service.activateSession(42, compliance[0]!.sessionId);
      await service.activateSession(42, qa[0]!.sessionId);

      expect(service.getOwnedProjectSessionCwd(42, compliance[0]!.sessionId)).toBe(process.cwd());
      expect(service.getOwnedProjectSessionCwd(42, qa[0]!.sessionId)).toBe(process.cwd());
      expect(
        stub.requests
          .filter(({ method }) => method === 'session.resume')
          .map(({ params }) => ({ profile: params.profile, sessionId: params.session_id }))
      ).toEqual([
        { profile: 'compliance', sessionId: 'shared-target' },
        { profile: 'qa', sessionId: 'shared-target' },
      ]);
    });

    it('prepares from the exact durable source and serializes local attachment bytes', async () => {
      await useIsolatedAttachmentStore();
      const attachment = await storeLocalAttachmentBytes(
        new TextEncoder().encode('reviewed attachment'),
        '../claims.txt'
      );
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'public-source',
                  stored_session_id: 'stored-source',
                  profile: 'work',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('work', 'compliance');
          if (method === 'session.handoff.prepare') {
            return previewResponse({
              package: {
                ...handoffContext,
                attachments: [{ id: attachment.id, filename: 'claims.txt' }],
              },
            });
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await service.listSessions(41, { profile: 'work' });
      await expect(
        service.prepareProfileHandoff(41, {
          sourceSessionId: 'oria-core-profile:work:public-source',
          targetProfile: 'compliance',
          goal: 'Review claims',
          attachmentIds: [attachment.id],
        })
      ).resolves.toMatchObject({
        source: { profile: 'work', storedSessionId: 'stored-source' },
        targetProfile: 'compliance',
        context: { objective: 'Review claims' },
      });

      expect(stub.requests).toContainEqual({
        method: 'session.handoff.prepare',
        params: {
          profile: 'work',
          source_session_id: 'stored-source',
          target_profile: 'compliance',
          goal: 'Review claims',
          attachments: [
            {
              id: attachment.id,
              filename: 'claims.txt',
              mime: 'text/plain',
              bytes_base64: Buffer.from('reviewed attachment').toString('base64'),
            },
          ],
        },
      });
    });

    it('rejects a source public id that was not recovered for the renderer', async () => {
      const stub = stubSupervisor();
      const service = createOriaCoreRuntimeService(stub.port);

      await expect(
        service.prepareProfileHandoff(41, {
          sourceSessionId: 'unknown-source',
          targetProfile: 'compliance',
          attachmentIds: [],
        })
      ).rejects.toThrow(/does not own/i);
      expect(stub.requests.some(({ method }) => method === 'session.handoff.prepare')).toBe(false);
    });

    it('does not let another renderer prepare from a recovered source', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          return richProfilesList('compliance');
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);

      await expect(
        service.prepareProfileHandoff(42, {
          sourceSessionId: 'source',
          targetProfile: 'compliance',
          attachmentIds: [],
        })
      ).rejects.toThrow(/does not own/i);
      expect(stub.requests.some(({ method }) => method === 'session.handoff.prepare')).toBe(false);
    });

    it('rejects a named target that Hermes does not report as available', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('work');
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);

      await expect(
        service.prepareProfileHandoff(41, {
          sourceSessionId: 'source',
          targetProfile: 'compliance',
          attachmentIds: [],
        })
      ).rejects.toThrow(/unavailable/i);
      expect(stub.requests.some(({ method }) => method === 'session.handoff.prepare')).toBe(false);
    });

    it.each([
      ['duplicate', [`sha256:${'a'.repeat(64)}`, `sha256:${'a'.repeat(64)}`], /duplicate/i],
      [
        'too many',
        Array.from({ length: 11 }, (_, index) => `sha256:${index.toString(16).padStart(64, '0')}`),
        /at most 10/i,
      ],
    ])(
      'rejects %s attachment ids before requesting Hermes',
      async (_case, attachmentIds, error) => {
        const stub = stubSupervisor();
        stub.port.request.mockImplementation(
          async (method: string, params: Record<string, unknown>) => {
            stub.requests.push({ method, params });
            if (method === 'session.list') {
              return {
                sessions: [
                  {
                    workspace_kind: 'projectless',
                    project_id: null,
                    cwd: null,
                    session_id: 'source',
                    stored_session_id: 'stored-source',
                  },
                ],
              };
            }
            if (method === 'profiles.list') return richProfilesList('compliance');
            return { accepted: true };
          }
        );
        const service = createOriaCoreRuntimeService(stub.port);
        await service.listSessions(41);

        await expect(
          service.prepareProfileHandoff(41, {
            sourceSessionId: 'source',
            targetProfile: 'compliance',
            attachmentIds,
          })
        ).rejects.toThrow(error);
        expect(stub.requests.some(({ method }) => method === 'session.handoff.prepare')).toBe(
          false
        );
      }
    );

    it('rejects a local attachment whose immutable bytes are missing', async () => {
      const root = await useIsolatedAttachmentStore();
      const attachment = await storeLocalAttachmentBytes(
        new TextEncoder().encode('missing later'),
        'missing.txt'
      );
      const digest = attachment.id.slice('sha256:'.length);
      await rm(path.join(root, 'objects', digest.slice(0, 2), digest));
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('compliance');
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);

      await expect(
        service.prepareProfileHandoff(41, {
          sourceSessionId: 'source',
          targetProfile: 'compliance',
          attachmentIds: [attachment.id],
        })
      ).rejects.toThrow(/bytes.*unavailable|unavailable.*bytes/i);
      expect(stub.requests.some(({ method }) => method === 'session.handoff.prepare')).toBe(false);
    });

    it('keeps the same raw source id collision-safe across Profiles', async () => {
      const stub = stubSupervisor();
      let prepareCount = 0;
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'same-raw-id',
                  stored_session_id: params.profile ? 'stored-work' : 'stored-launch',
                  profile: params.profile ?? null,
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('work', 'compliance');
          if (method === 'session.handoff.prepare') {
            prepareCount += 1;
            return previewResponse({
              preview_token: `preview-${prepareCount}`,
              handoff_id: `preview-${prepareCount}`,
              source: {
                profile: params.profile ?? null,
                stored_session_id: params.source_session_id,
              },
              target_profile: params.target_profile,
            });
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);
      await service.listSessions(41, { profile: 'work' });

      await service.prepareProfileHandoff(41, {
        sourceSessionId: 'same-raw-id',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await service.prepareProfileHandoff(41, {
        sourceSessionId: 'oria-core-profile:work:same-raw-id',
        targetProfile: 'compliance',
        attachmentIds: [],
      });

      expect(
        stub.requests
          .filter(({ method }) => method === 'session.handoff.prepare')
          .map(({ params }) => ({
            profile: params.profile ?? null,
            source_session_id: params.source_session_id,
          }))
      ).toEqual([
        { profile: null, source_session_id: 'stored-launch' },
        { profile: 'work', source_session_id: 'stored-work' },
      ]);
    });

    it.each([
      {
        label: 'named Profile',
        targetProfile: 'compliance',
        liveSessionId: 'live-compliance',
        storedSessionId: 'stored-compliance',
        expectedPublicSessionId: 'oria-core-profile:compliance:live-compliance',
      },
      {
        label: 'default Profile',
        targetProfile: null,
        liveSessionId: 'live-default',
        storedSessionId: 'stored-default',
        expectedPublicSessionId: 'live-default',
      },
    ])(
      'keeps the committed public id stable when listing its $label target',
      async ({ targetProfile, liveSessionId, storedSessionId, expectedPublicSessionId }) => {
        const stub = stubSupervisor();
        let committed = false;
        stub.port.request.mockImplementation(
          async (method: string, params: Record<string, unknown>) => {
            stub.requests.push({ method, params });
            if (method === 'session.list') {
              return committed
                ? {
                    sessions: [
                      {
                        workspace_kind: 'projectless',
                        project_id: null,
                        cwd: null,
                        session_id: storedSessionId,
                        stored_session_id: storedSessionId,
                        profile: targetProfile,
                      },
                    ],
                  }
                : {
                    sessions: [
                      {
                        workspace_kind: 'projectless',
                        project_id: null,
                        cwd: null,
                        session_id: 'source',
                        stored_session_id: 'stored-source',
                      },
                    ],
                  };
            }
            if (method === 'profiles.list') return richProfilesList('compliance');
            if (method === 'session.handoff.prepare') {
              return previewResponse({
                source: { profile: null, stored_session_id: 'stored-source' },
                target_profile: targetProfile,
              });
            }
            if (method === 'session.handoff.commit') {
              committed = true;
              return {
                session_id: liveSessionId,
                stored_session_id: storedSessionId,
                profile: targetProfile,
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                info: {
                  cwd: process.cwd(),
                  projectless_output_directory: path.join(process.cwd(), 'handoff-outputs'),
                },
                context: handoffContext,
                workflow: { workflow_id: 'workflow-1', title: 'Claims', archived: false },
                handoff: { handoff_id: 'preview-1', workflow_id: 'workflow-1' },
              };
            }
            return { accepted: true };
          }
        );
        const service = createOriaCoreRuntimeService(stub.port);
        await service.listSessions(41);
        await service.prepareProfileHandoff(41, {
          sourceSessionId: 'source',
          targetProfile,
          attachmentIds: [],
        });

        const commit = await service.commitProfileHandoff(41, 'preview-1');
        const listed = await service.listSessions(
          41,
          targetProfile ? { profile: targetProfile } : undefined
        );

        expect(commit.sessionId).toBe(expectedPublicSessionId);
        expect(listed).toHaveLength(1);
        expect(listed[0]).toMatchObject({
          sessionId: expectedPublicSessionId,
          storedSessionId,
          profile: targetProfile,
        });
      }
    );

    it('keeps same stored ids mapped to each exact committed Profile target', async () => {
      const stub = stubSupervisor();
      let listedSource = false;
      const profileByToken = new Map([
        ['preview-compliance', 'compliance'],
        ['preview-qa', 'qa'],
      ]);
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            if (!listedSource) {
              listedSource = true;
              return {
                sessions: [
                  {
                    workspace_kind: 'projectless',
                    project_id: null,
                    cwd: null,
                    session_id: 'source',
                    stored_session_id: 'stored-source',
                  },
                ],
              };
            }
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'stored-shared',
                  stored_session_id: 'stored-shared',
                  profile: params.profile,
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('compliance', 'qa');
          if (method === 'session.handoff.prepare') {
            const profile = String(params.target_profile);
            return previewResponse({
              preview_token: `preview-${profile}`,
              handoff_id: `preview-${profile}`,
              workflow_id: `workflow-${profile}`,
              source: { profile: null, stored_session_id: 'stored-source' },
              target_profile: profile,
            });
          }
          if (method === 'session.handoff.commit') {
            const token = String(params.preview_token);
            const profile = profileByToken.get(token)!;
            return {
              session_id: 'live-shared',
              stored_session_id: 'stored-shared',
              profile,
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              info: {
                cwd: process.cwd(),
                projectless_output_directory: path.join(process.cwd(), 'handoff-outputs'),
              },
              context: handoffContext,
              workflow: {
                workflow_id: `workflow-${profile}`,
                title: profile,
                archived: false,
              },
              handoff: { handoff_id: token, workflow_id: `workflow-${profile}` },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);
      for (const profile of ['compliance', 'qa']) {
        await service.prepareProfileHandoff(41, {
          sourceSessionId: 'source',
          targetProfile: profile,
          attachmentIds: [],
        });
      }

      const compliance = await service.commitProfileHandoff(41, 'preview-compliance');
      const qa = await service.commitProfileHandoff(41, 'preview-qa');
      const listedCompliance = await service.listSessions(41, { profile: 'compliance' });
      const listedQa = await service.listSessions(41, { profile: 'qa' });

      expect(listedCompliance[0]?.sessionId).toBe(compliance.sessionId);
      expect(listedQa[0]?.sessionId).toBe(qa.sessionId);
      expect(compliance.sessionId).not.toBe(qa.sessionId);
    });

    it('keeps commit ownership and public identity stable across an idempotent retry', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('compliance');
          if (method === 'session.handoff.prepare') {
            return previewResponse({
              source: { profile: null, stored_session_id: 'stored-source' },
            });
          }
          if (method === 'session.handoff.commit') {
            return {
              session_id: 'same-raw-id',
              stored_session_id: 'same-raw-id',
              profile: 'compliance',
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              info: {
                cwd: process.cwd(),
                projectless_output_directory: path.join(process.cwd(), 'handoff-outputs'),
              },
              context: handoffContext,
              workflow: { workflow_id: 'workflow-1', title: 'Claims', archived: false },
              handoff: { handoff_id: 'preview-1', workflow_id: 'workflow-1' },
            };
          }
          if (method === 'session.history') return { messages: [] };
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);
      await service.prepareProfileHandoff(41, {
        sourceSessionId: 'source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });

      const first = await service.commitProfileHandoff(41, 'preview-1');
      const retry = await service.commitProfileHandoff(41, 'preview-1');

      expect(retry).toEqual(first);
      expect(first).toMatchObject({
        sessionId: 'oria-core-profile:compliance:same-raw-id',
        storedSessionId: 'same-raw-id',
        profile: 'compliance',
      });
      await expect(service.getHistory(41, first.sessionId)).resolves.toEqual([]);
    });

    it('fails closed instead of routing an ambiguous live event across target Profiles', async () => {
      const stub = stubSupervisor();
      const targetByToken = new Map([
        ['preview-compliance', 'compliance'],
        ['preview-qa', 'qa'],
      ]);
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('compliance', 'qa');
          if (method === 'session.handoff.prepare') {
            const target = String(params.target_profile);
            return previewResponse({
              preview_token: `preview-${target}`,
              handoff_id: `preview-${target}`,
              workflow_id: `workflow-${target}`,
              source: { profile: null, stored_session_id: 'stored-source' },
              target_profile: target,
            });
          }
          if (method === 'session.handoff.commit') {
            const token = String(params.preview_token);
            const target = targetByToken.get(token)!;
            return {
              session_id: 'same-raw-id',
              stored_session_id: 'same-raw-id',
              profile: target,
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              info: {
                cwd: process.cwd(),
                projectless_output_directory: path.join(process.cwd(), 'handoff-outputs'),
              },
              context: handoffContext,
              workflow: {
                workflow_id: `workflow-${target}`,
                title: target,
                archived: false,
              },
              handoff: { handoff_id: token, workflow_id: `workflow-${target}` },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      const deliveredSessionIds: string[] = [];
      service.onEvent((event) => {
        if (event.session_id) deliveredSessionIds.push(event.session_id);
      });
      await service.listSessions(41);
      await service.prepareProfileHandoff(41, {
        sourceSessionId: 'source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await service.prepareProfileHandoff(41, {
        sourceSessionId: 'source',
        targetProfile: 'qa',
        attachmentIds: [],
      });

      const compliance = await service.commitProfileHandoff(41, 'preview-compliance');
      const qa = await service.commitProfileHandoff(41, 'preview-qa');

      expect(compliance.sessionId).toBe('oria-core-profile:compliance:same-raw-id');
      expect(qa.sessionId).toBe('oria-core-profile:qa:same-raw-id');
      expect(qa.sessionId).not.toBe(compliance.sessionId);

      stub.emitEvent({
        type: 'message.delta',
        session_id: 'same-raw-id',
        payload: { text: 'must not cross Profile boundaries' },
      });
      expect(deliveredSessionIds).toEqual([]);
    });

    it('does not let another renderer cancel or commit a learned preview token', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('compliance');
          if (method === 'session.handoff.prepare') {
            return previewResponse({
              source: { profile: null, stored_session_id: 'stored-source' },
            });
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);
      await service.prepareProfileHandoff(41, {
        sourceSessionId: 'source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });

      await expect(service.cancelProfileHandoff(42, 'preview-1')).rejects.toThrow(/does not own/i);
      await expect(service.commitProfileHandoff(42, 'preview-1')).rejects.toThrow(/does not own/i);
      expect(
        stub.requests.some(
          ({ method }) => method === 'session.handoff.cancel' || method === 'session.handoff.commit'
        )
      ).toBe(false);
    });

    it('clears preview ownership when its renderer owner is released', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('compliance');
          if (method === 'session.handoff.prepare') {
            return previewResponse({
              source: { profile: null, stored_session_id: 'stored-source' },
            });
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);
      await service.prepareProfileHandoff(41, {
        sourceSessionId: 'source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });

      await service.releaseOwner(41);

      await expect(service.commitProfileHandoff(41, 'preview-1')).rejects.toThrow(/does not own/i);
      expect(stub.requests.some(({ method }) => method === 'session.handoff.commit')).toBe(false);
    });

    it('does not install preview authority after its owner is released during prepare', async () => {
      let markPrepareStarted!: () => void;
      const prepareStarted = new Promise<void>((resolve) => {
        markPrepareStarted = resolve;
      });
      let resolvePrepare!: (value: Record<string, unknown>) => void;
      const prepareResponse = new Promise<Record<string, unknown>>((resolve) => {
        resolvePrepare = resolve;
      });
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('compliance');
          if (method === 'session.handoff.prepare') {
            markPrepareStarted();
            return prepareResponse;
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);

      const preparing = service.prepareProfileHandoff(41, {
        sourceSessionId: 'source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await prepareStarted;
      await service.releaseOwner(41);
      resolvePrepare(
        previewResponse({ source: { profile: null, stored_session_id: 'stored-source' } })
      );

      await expect(preparing).rejects.toThrow(/released|invalidated/i);
      await expect(service.commitProfileHandoff(41, 'preview-1')).rejects.toThrow(/does not own/i);
    });

    it('does not install target session authority after its owner is released during commit', async () => {
      let markCommitStarted!: () => void;
      const commitStarted = new Promise<void>((resolve) => {
        markCommitStarted = resolve;
      });
      let resolveCommit!: (value: Record<string, unknown>) => void;
      const commitResponse = new Promise<Record<string, unknown>>((resolve) => {
        resolveCommit = resolve;
      });
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'profiles.list') return richProfilesList('compliance');
          if (method === 'session.handoff.prepare') {
            return previewResponse({
              source: { profile: null, stored_session_id: 'stored-source' },
            });
          }
          if (method === 'session.handoff.commit') {
            markCommitStarted();
            return commitResponse;
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);
      await service.prepareProfileHandoff(41, {
        sourceSessionId: 'source',
        targetProfile: 'compliance',
        attachmentIds: [],
      });

      const committing = service.commitProfileHandoff(41, 'preview-1');
      await commitStarted;
      await service.releaseOwner(41);
      resolveCommit({
        session_id: 'live-target',
        stored_session_id: 'stored-target',
        profile: 'compliance',
        workspace_kind: 'projectless',
        cwd: null,
        context: handoffContext,
        workflow: { workflow_id: 'workflow-1', title: 'Claims', archived: false },
        handoff: { handoff_id: 'preview-1', workflow_id: 'workflow-1' },
      });

      await expect(committing).rejects.toThrow(/released|invalidated/i);
      await expect(
        service.getHistory(41, 'oria-core-profile:compliance:live-target')
      ).rejects.toThrow(/does not own/i);
    });

    it('does not install reconciled catalog authority after its owner is released', async () => {
      let markReconcileStarted!: () => void;
      const reconcileStarted = new Promise<void>((resolve) => {
        markReconcileStarted = resolve;
      });
      let resolveFirstReconcile!: (value: Record<string, unknown>) => void;
      const firstReconcileResponse = new Promise<Record<string, unknown>>((resolve) => {
        resolveFirstReconcile = resolve;
      });
      let reconcileCalls = 0;
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.handoff.reconcile') {
            reconcileCalls += 1;
            if (reconcileCalls === 1) {
              markReconcileStarted();
              return firstReconcileResponse;
            }
            return { repaired: [], recovery_required: [] };
          }
          if (method === 'session.handoff.list') {
            return { workflows: [], handoffs: [], tombstones: [] };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      const listing = service.listProfileHandoffWorkflows(41);
      await reconcileStarted;
      const parallelReconciliation = service.reconcileProfileHandoffs(41);
      await service.releaseOwner(41);
      const replacementListing = service.listProfileHandoffWorkflows(42);
      resolveFirstReconcile({ repaired: [], recovery_required: [] });

      await expect(listing).rejects.toThrow(/released|invalidated/i);
      await expect(parallelReconciliation).rejects.toThrow(/released|invalidated/i);
      await expect(replacementListing).resolves.toEqual({
        workflows: [],
        handoffs: [],
        tombstones: [],
      });
      expect(
        stub.requests
          .filter(({ method }) => method.startsWith('session.handoff.'))
          .map(({ method }) => method)
      ).toEqual(['session.handoff.reconcile', 'session.handoff.reconcile', 'session.handoff.list']);
    });

    it('does not deliver an in-flight workflow catalog after its owner is released', async () => {
      let markSecondListStarted!: () => void;
      const secondListStarted = new Promise<void>((resolve) => {
        markSecondListStarted = resolve;
      });
      let resolveSecondList!: (value: Record<string, unknown>) => void;
      const secondListResponse = new Promise<Record<string, unknown>>((resolve) => {
        resolveSecondList = resolve;
      });
      let listCalls = 0;
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.handoff.reconcile') {
            return { repaired: [], recovery_required: [] };
          }
          if (method === 'session.handoff.list') {
            listCalls += 1;
            if (listCalls === 2) {
              markSecondListStarted();
              return secondListResponse;
            }
            return { workflows: [], handoffs: [], tombstones: [] };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listProfileHandoffWorkflows(41);

      const staleListing = service.listProfileHandoffWorkflows(41);
      await secondListStarted;
      await service.releaseOwner(41);
      const replacementListing = service.listProfileHandoffWorkflows(42);
      resolveSecondList({ workflows: [], handoffs: [], tombstones: [] });

      await expect(staleListing).rejects.toThrow(/released|invalidated/i);
      await expect(replacementListing).resolves.toEqual({
        workflows: [],
        handoffs: [],
        tombstones: [],
      });
    });

    it('reconciles after runtime readiness and before the first workflow projection', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.handoff.reconcile') {
            return { repaired: [], recovery_required: [] };
          }
          if (method === 'session.handoff.list') {
            return { workflows: [], handoffs: [], tombstones: [] };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await service.initialize();
      await expect(service.listProfileHandoffWorkflows(41)).resolves.toEqual({
        workflows: [],
        handoffs: [],
        tombstones: [],
      });
      await service.listProfileHandoffWorkflows(41);

      expect(
        stub.requests
          .filter(({ method }) => method.startsWith('session.handoff.'))
          .map(({ method }) => method)
      ).toEqual(['session.handoff.reconcile', 'session.handoff.list', 'session.handoff.list']);
      await expect(service.listProfileHandoffWorkflows(42)).rejects.toThrow(/renderer 41/i);
    });

    it('reconciles again before the first workflow projection after runtime recovery', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.handoff.reconcile') {
            return { repaired: [], recovery_required: [] };
          }
          if (method === 'session.handoff.list') {
            return { workflows: [], handoffs: [], tombstones: [] };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.initialize();
      await service.listProfileHandoffWorkflows(41);

      stub.emitStatus({
        state: 'crashed',
        version: 'fixture-version',
        commit: 'fixture-commit',
        failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'exit 9', exitCode: 9 },
      });
      stub.emitStatus({
        state: 'ready',
        version: 'fixture-version',
        commit: 'fixture-commit',
      });
      await service.listProfileHandoffWorkflows(41);

      expect(
        stub.requests
          .filter(({ method }) => method.startsWith('session.handoff.'))
          .map(({ method }) => method)
      ).toEqual([
        'session.handoff.reconcile',
        'session.handoff.list',
        'session.handoff.reconcile',
        'session.handoff.list',
      ]);
    });

    it('discards an epoch A catalog response and reconciles before the epoch B projection', async () => {
      let markEpochAListStarted!: () => void;
      const epochAListStarted = new Promise<void>((resolve) => {
        markEpochAListStarted = resolve;
      });
      let resolveEpochAList!: (value: Record<string, unknown>) => void;
      const epochAListResponse = new Promise<Record<string, unknown>>((resolve) => {
        resolveEpochAList = resolve;
      });
      let listCalls = 0;
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.handoff.reconcile') {
            return { repaired: [], recovery_required: [] };
          }
          if (method === 'session.handoff.list') {
            listCalls += 1;
            if (listCalls === 2) {
              markEpochAListStarted();
              return epochAListResponse;
            }
            return { workflows: [], handoffs: [], tombstones: [] };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.initialize();
      await service.listProfileHandoffWorkflows(41);

      const staleEpochAListing = service.listProfileHandoffWorkflows(41);
      await epochAListStarted;
      stub.emitStatus({
        state: 'crashed',
        version: 'fixture-version',
        commit: 'fixture-commit',
        failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'exit 9', exitCode: 9 },
      });
      stub.emitStatus({
        state: 'ready',
        version: 'fixture-version',
        commit: 'fixture-commit',
      });
      resolveEpochAList({
        workflows: [],
        handoffs: [],
        tombstones: [],
      });

      await expect(staleEpochAListing).rejects.toThrow(/Oria Engine changed/i);
      await expect(service.listProfileHandoffWorkflows(41)).resolves.toEqual({
        workflows: [],
        handoffs: [],
        tombstones: [],
      });
      expect(
        stub.requests
          .filter(({ method }) => method.startsWith('session.handoff.'))
          .map(({ method }) => method)
      ).toEqual([
        'session.handoff.reconcile',
        'session.handoff.list',
        'session.handoff.list',
        'session.handoff.reconcile',
        'session.handoff.list',
      ]);
    });

    it('projects the authoritative catalog and forwards workflow mutations', async () => {
      const stub = stubSupervisor();
      const receipt = receiptResponse();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.handoff.reconcile') {
            return { repaired: [], recovery_required: [] };
          }
          if (method === 'session.handoff.list') {
            return {
              workflows: [receipt],
              handoffs: [receipt],
              tombstones: [
                {
                  profile: null,
                  stored_session_id: 'deleted-source',
                  title: 'Deleted source',
                  recorded_at: 1_786_407_599,
                },
              ],
            };
          }
          return { workflow: receipt };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await expect(service.listProfileHandoffWorkflows(41)).resolves.toMatchObject({
        workflows: [
          {
            workflowId: 'workflow-1',
            source: { profile: null, storedSessionId: 'stored-source' },
            target: { profile: 'compliance', storedSessionId: 'stored-target' },
            context: { schemaVersion: 1, originalRequest: 'Check the claims' },
            status: 'committed',
            handoffOrdinal: 1,
          },
        ],
        handoffs: [{ handoffId: 'handoff-1', handoffOrdinal: 1 }],
        tombstones: [{ profile: null, storedSessionId: 'deleted-source', title: 'Deleted source' }],
      });
      await service.renameProfileHandoffWorkflow(41, 'workflow-1', 'Reviewed claims');
      await service.setProfileHandoffWorkflowArchived(41, 'workflow-1', true);

      expect(stub.requests).toContainEqual({
        method: 'session.handoff.workflow.rename',
        params: { workflow_id: 'workflow-1', title: 'Reviewed claims' },
      });
      expect(stub.requests).toContainEqual({
        method: 'session.handoff.workflow.archive',
        params: { workflow_id: 'workflow-1', archived: true },
      });
    });

    it('records a tombstone after deletion through the exact listed durable identity', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'public-target',
                  stored_session_id: 'stored-target',
                  profile: 'compliance',
                  title: 'Compliance review',
                },
              ],
            };
          }
          if (method === 'session.handoff.tombstone') {
            return {
              tombstone: {
                profile: 'compliance',
                stored_session_id: 'stored-target',
                title: 'Compliance review',
                recorded_at: 1_786_407_603,
              },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      const [listed] = await service.listSessions(41, { profile: 'compliance' });

      await service.deleteSession(41, listed.sessionId);
      await expect(service.recordProfileHandoffTombstone(41, listed.sessionId)).resolves.toEqual({
        profile: 'compliance',
        storedSessionId: 'stored-target',
        title: 'Compliance review',
        recordedAt: '2026-08-11T00:20:03.000Z',
      });

      expect(stub.requests).toContainEqual({
        method: 'session.handoff.tombstone',
        params: { profile: 'compliance', stored_session_id: 'stored-target' },
      });
    });

    it('preserves explicit launch Profile null when recording a deleted root tombstone', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'session.handoff.tombstone') {
            return {
              tombstone: {
                profile: null,
                stored_session_id: 'stored-source',
                title: 'Claims review',
                recorded_at: 1_786_407_603,
              },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);

      await service.deleteSession(41, 'source');
      await service.recordProfileHandoffTombstone(41, 'source');

      expect(stub.requests).toContainEqual({
        method: 'session.handoff.tombstone',
        params: { profile: null, stored_session_id: 'stored-source' },
      });
    });

    it('fails closed before tombstone RPC for unknown or differently owned public sessions', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'same-raw-id',
                  stored_session_id: 'stored-work',
                  profile: 'work',
                },
              ],
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      const [listed] = await service.listSessions(41, { profile: 'work' });

      await expect(service.recordProfileHandoffTombstone(42, listed.sessionId)).rejects.toThrow(
        /does not own/i
      );
      await expect(service.recordProfileHandoffTombstone(41, 'unknown')).rejects.toThrow(
        /does not own/i
      );
      expect(stub.requests.some(({ method }) => method === 'session.handoff.tombstone')).toBe(
        false
      );
    });

    it('rejects a tombstone response whose durable identity does not match the request', async () => {
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.list') {
            return {
              sessions: [
                {
                  workspace_kind: 'projectless',
                  project_id: null,
                  cwd: null,
                  session_id: 'source',
                  stored_session_id: 'stored-source',
                },
              ],
            };
          }
          if (method === 'session.handoff.tombstone') {
            return {
              tombstone: {
                profile: 'admin',
                stored_session_id: 'forged',
                title: null,
                recorded_at: 1_786_407_603,
              },
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);
      await service.listSessions(41);

      await expect(service.recordProfileHandoffTombstone(41, 'source')).rejects.toThrow(
        /mismatched.*tombstone identity/i
      );
    });

    it('preserves catalog ordinals for committed and tombstoned unavailable segments', async () => {
      const committed = receiptResponse();
      const unavailable = receiptResponse({
        handoff_id: 'handoff-2',
        source: { profile: 'compliance', stored_session_id: 'stored-target' },
        target_profile: 'legal',
        target: { profile: 'legal', stored_session_id: 'deleted-target' },
        handoff_ordinal: 2,
        title: 'Legal review',
        status: 'recovery_required',
        error: 'target session unavailable',
        recovery_required_at: 1_786_407_603,
        source_tombstone_title: 'Review claims',
      });
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.handoff.reconcile') {
            return { repaired: [], recovery_required: [] };
          }
          if (method === 'session.handoff.list') {
            return {
              workflows: [unavailable],
              handoffs: [committed, unavailable],
              tombstones: [
                {
                  profile: 'legal',
                  stored_session_id: 'deleted-target',
                  title: 'Deleted target',
                  recorded_at: 1_786_407_604,
                },
              ],
            };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await expect(service.listProfileHandoffWorkflows(41)).resolves.toMatchObject({
        workflows: [{ handoffId: 'handoff-2', handoffOrdinal: 2 }],
        handoffs: [
          { handoffId: 'handoff-1', handoffOrdinal: 1 },
          { handoffId: 'handoff-2', handoffOrdinal: 2 },
        ],
        tombstones: [
          { profile: 'legal', storedSessionId: 'deleted-target', title: 'Deleted target' },
        ],
      });
    });

    it.each([
      ['missing', undefined],
      ['negative', -1],
      ['fractional', 1.5],
    ])('rejects a catalog receipt with a %s handoff ordinal', async (_label, handoffOrdinal) => {
      const receipt = receiptResponse({ handoff_ordinal: handoffOrdinal });
      const stub = stubSupervisor();
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.handoff.reconcile') {
            return { repaired: [], recovery_required: [] };
          }
          if (method === 'session.handoff.list') {
            return { workflows: [receipt], handoffs: [receipt], tombstones: [] };
          }
          return { accepted: true };
        }
      );
      const service = createOriaCoreRuntimeService(stub.port);

      await expect(service.listProfileHandoffWorkflows(41)).rejects.toThrow(/handoff ordinal/i);
    });

    it('does not reconcile while Hermes reports that runtime is not ready', async () => {
      const stub = stubSupervisor();
      stub.port.getStatus.mockReturnValue({
        state: 'starting',
        version: 'fixture-version',
        commit: 'fixture-commit',
      });
      const service = createOriaCoreRuntimeService(stub.port);

      await expect(service.reconcileProfileHandoffs(41)).rejects.toThrow(/not ready/i);
      expect(stub.requests.some(({ method }) => method === 'session.handoff.reconcile')).toBe(
        false
      );

      stub.port.getStatus.mockReturnValue({
        state: 'ready',
        version: 'fixture-version',
        commit: 'fixture-commit',
      });
      stub.port.request.mockImplementation(
        async (method: string, params: Record<string, unknown>) => {
          stub.requests.push({ method, params });
          if (method === 'session.handoff.reconcile') {
            return { repaired: [], recovery_required: [] };
          }
          if (method === 'session.handoff.list') {
            return { workflows: [], handoffs: [], tombstones: [] };
          }
          return { accepted: true };
        }
      );
      await expect(service.listProfileHandoffWorkflows(42)).resolves.toEqual({
        workflows: [],
        handoffs: [],
        tombstones: [],
      });
    });
  });
});

describe('OriaCoreRuntimeService model authority', () => {
  it('tests one configured provider through the exact Profile-qualified RPC payload', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        return {
          provider: 'anthropic',
          ok: true,
          reachable: true,
          authenticated: true,
          message: null,
          checkedAt: '2026-08-22T04:05:06Z',
        };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.testModelProvider({ profile: 'qa', provider: 'anthropic' })
    ).resolves.toEqual({
      provider: 'anthropic',
      ok: true,
      reachable: true,
      authenticated: true,
      message: null,
      checkedAt: '2026-08-22T04:05:06.000Z',
    });
    expect(stub.requests).toEqual([
      {
        method: 'model.provider.test',
        params: { profile: 'qa', provider: 'anthropic' },
      },
    ]);
  });

  it('rejects a configured-provider test returned for a different provider', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      provider: 'openrouter',
      ok: true,
      reachable: true,
      authenticated: true,
      message: null,
      checkedAt: '2026-08-22T04:05:06Z',
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.testModelProvider({ profile: null, provider: 'anthropic' })
    ).rejects.toThrow(/mismatched model provider connection test/i);
  });

  it.each([
    ['invalid timestamp', { checkedAt: '2026-02-30T00:00:00Z' }],
    ['missing authenticated', { authenticated: undefined }],
    ['non-nullable message', { message: 42 }],
    ['inconsistent success', { ok: true, reachable: true, authenticated: false }],
  ])('rejects a malformed configured-provider test result: %s', async (_label, override) => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      provider: 'anthropic',
      ok: false,
      reachable: false,
      authenticated: false,
      message: 'Provider credentials are not configured',
      checkedAt: '2026-08-22T04:05:06Z',
      ...override,
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.testModelProvider({ profile: null, provider: 'anthropic' })
    ).rejects.toThrow(/invalid model provider connection test/i);
  });

  it('exposes configured-provider tests through the invalid-runtime rejection contract', async () => {
    const service = createInvalidOriaCoreRuntimeService(new Error('bad manifest'), runtimeIdentity);

    expect(service.getStatus()).toMatchObject({ state: 'invalid', ...runtimeIdentity });

    await expect(
      service.testModelProvider({ profile: null, provider: 'anthropic' })
    ).rejects.toThrow('Oria Core runtime is invalid: bad manifest');
  });

  it('maps Profile-qualified official Desktop advanced model settings from Hermes', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method !== 'model.advanced') return { accepted: true };
        return {
          profile: 'qa',
          auxiliary: {
            main: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
            tasks: [
              { task: 'vision', provider: 'auto', model: '', base_url: '' },
              {
                task: 'compression',
                provider: 'openrouter',
                model: 'anthropic/claude-opus-4.7',
                base_url: 'https://openrouter.ai/api/v1',
              },
            ],
          },
          moa: {
            default_preset: 'default',
            active_preset: 'review',
            presets: {
              default: {
                enabled: true,
                aggregator: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
                reference_models: [
                  { provider: 'openrouter', model: 'google/gemini-3-pro', enabled: true },
                  { provider: 'anthropic', model: 'claude-haiku-4-5', enabled: false },
                ],
              },
              review: {
                enabled: false,
                aggregator: { provider: 'openrouter', model: 'openai/gpt-5.1' },
                reference_models: [{ provider: 'anthropic', model: 'claude-opus-4.7' }],
              },
            },
          },
        };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listAdvancedModelSettings({ profile: 'qa' })).resolves.toEqual({
      profile: 'qa',
      auxiliary: {
        main: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
        tasks: [
          { task: 'vision', provider: 'auto', model: '', baseUrl: '' },
          {
            task: 'compression',
            provider: 'openrouter',
            model: 'anthropic/claude-opus-4.7',
            baseUrl: 'https://openrouter.ai/api/v1',
          },
        ],
      },
      moa: {
        defaultPreset: 'default',
        activePreset: 'review',
        presetCount: 2,
        enabledPresetCount: 1,
        defaultPresetComplete: true,
        enabled: true,
        aggregator: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
        referenceModelCount: 2,
      },
    });
    expect(stub.requests).toContainEqual({
      method: 'model.advanced',
      params: { profile: 'qa' },
    });
  });

  it('canonicalizes the runtime default Profile in advanced model settings', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: 'default',
      auxiliary: { main: { provider: 'anthropic', model: 'm' }, tasks: [] },
      moa: {
        default_preset: 'default',
        active_preset: 'default',
        presets: {
          default: {
            enabled: true,
            aggregator: { provider: 'anthropic', model: 'm' },
            reference_models: [],
          },
        },
      },
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listAdvancedModelSettings({ profile: null })).resolves.toMatchObject({
      profile: null,
    });
  });

  it('rejects advanced model settings returned for a mismatched Profile', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: null,
      auxiliary: { main: { provider: 'anthropic', model: 'm' }, tasks: [] },
      moa: {
        default_preset: 'default',
        active_preset: '',
        presets: {
          default: {
            enabled: true,
            aggregator: { provider: 'anthropic', model: 'm' },
            reference_models: [],
          },
        },
      },
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listAdvancedModelSettings({ profile: 'qa' })).rejects.toThrow(
      /mismatched Profile/i
    );
  });

  it.each([
    ['profile', { profile: '', auxiliary: {}, moa: {} }],
    ['auxiliary tasks', { profile: null, auxiliary: { main: {}, tasks: {} }, moa: {} }],
    [
      'MoA preset',
      {
        profile: null,
        auxiliary: { main: { provider: 'anthropic', model: 'm' }, tasks: [] },
        moa: {
          default_preset: 'default',
          active_preset: '',
          presets: { default: { enabled: true, aggregator: {}, reference_models: [] } },
        },
      },
    ],
  ])('rejects malformed advanced model settings %s', async (_label, response) => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue(response);
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listAdvancedModelSettings({ profile: null })).rejects.toThrow(
      /invalid advanced model settings/i
    );
  });

  it('returns a fresh blank Profile inventory without promoting the startup model hint', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: null,
      provider: '',
      model: 'z-ai/glm-5.3',
      providers: [],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listModelOptions({ profile: null })).resolves.toMatchObject({
      profile: null,
      current: null,
      sessionCurrent: null,
      deferred: null,
      providers: [],
    });
  });

  it.each([
    { provider: undefined },
    { provider: ' ' },
    { provider: 'openai', model: '' },
    { current: { provider: '', model: 'z-ai/glm-5.3' } },
    { providers: [null] },
    { providers: [{ slug: 'openai', name: 'OpenAI', models: ['m'], is_current: true }] },
  ])(
    'rejects malformed authority instead of treating it as an unconfigured Profile (%j)',
    async (override) => {
      const stub = stubSupervisor();
      stub.port.request.mockResolvedValue({
        profile: null,
        provider: '',
        model: 'z-ai/glm-5.3',
        providers: [],
        ...override,
      });
      const service = createOriaCoreRuntimeService(stub.port);

      await expect(service.listModelOptions({ profile: null })).rejects.toThrow(
        /invalid model catalog authority/i
      );
    }
  );

  it('maps the Profile-qualified model authority catalog from snake_case without changing identities', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method !== 'model.options') return { accepted: true };
        return {
          profile: params.profile,
          provider: 'anthropic',
          model: 'claude-opus-4-6',
          session_current: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
          deferred: { provider: 'anthropic', model: 'claude-opus-4-6' },
          refreshed_at: '2026-08-16T04:05:06Z',
          providers: [
            {
              slug: 'anthropic',
              name: 'Anthropic',
              source: 'built-in',
              authenticated: true,
              is_current: true,
              is_user_defined: false,
              auth_type: 'oauth',
              warning: null,
              models: ['claude-opus-4-6', 'claude-sonnet-4-5'],
              featured_models: ['claude-opus-4-6'],
              capabilities: {
                'claude-opus-4-6': { fast: false, reasoning: true },
                'claude-sonnet-4-5': { fast: true, reasoning: true },
              },
              context_windows: {
                'claude-opus-4-6': 200_000,
                'claude-sonnet-4-5': null,
              },
              pricing: {
                'claude-opus-4-6': { input: '$5.00', output: '$25.00' },
                'claude-sonnet-4-5': { input: null, output: null },
              },
            },
          ],
        };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.listModelOptions({
        profile: 'qa',
        includeUnconfigured: true,
        refresh: true,
        explicitOnly: false,
      })
    ).resolves.toEqual({
      profile: 'qa',
      current: { provider: 'anthropic', model: 'claude-opus-4-6' },
      sessionCurrent: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
      deferred: { provider: 'anthropic', model: 'claude-opus-4-6' },
      providers: [
        {
          slug: 'anthropic',
          name: 'Anthropic',
          source: 'builtin',
          configured: true,
          authenticated: true,
          available: true,
          current: true,
          userDefined: false,
          authKind: 'oauth',
          warning: null,
          models: [
            {
              provider: 'anthropic',
              model: 'claude-opus-4-6',
              name: 'claude-opus-4-6',
              featured: true,
              supportsFast: false,
              supportsReasoning: true,
              contextWindow: 200_000,
              inputPrice: 5,
              outputPrice: 25,
              warning: null,
            },
            {
              provider: 'anthropic',
              model: 'claude-sonnet-4-5',
              name: 'claude-sonnet-4-5',
              featured: false,
              supportsFast: true,
              supportsReasoning: true,
              contextWindow: null,
              inputPrice: null,
              outputPrice: null,
              warning: null,
            },
          ],
        },
      ],
      refreshedAt: '2026-08-16T04:05:06.000Z',
    });
    expect(stub.requests).toContainEqual({
      method: 'model.options',
      params: {
        profile: 'qa',
        include_unconfigured: true,
        refresh: true,
        explicit_only: false,
      },
    });
  });

  it('keeps selected Profile routing while using the global provider library and credentials', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        return {
          profile: params.profile,
          provider: params.profile === null ? 'global-default' : 'custom:shared',
          model: params.profile === null ? 'global-model' : 'profile-model',
          session_current:
            params.profile === null ? null : { provider: 'custom:shared', model: 'session-model' },
          deferred:
            params.profile === null ? null : { provider: 'custom:shared', model: 'next-model' },
          providers:
            params.profile === null
              ? [
                  {
                    slug: 'custom:shared',
                    name: 'Shared',
                    authenticated: true,
                    is_current: false,
                    is_user_defined: true,
                    models: ['profile-model', 'session-model'],
                  },
                ]
              : [{ slug: 'obsolete-profile-provider', models: ['local-only'] }],
        };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const catalog = await service.listModelOptions({
      profile: 'qa',
      refresh: true,
      explicitOnly: true,
    });
    expect(catalog).toMatchObject({
      profile: 'qa',
      current: { provider: 'custom:shared', model: 'profile-model' },
      sessionCurrent: { provider: 'custom:shared', model: 'session-model' },
      deferred: { provider: 'custom:shared', model: 'next-model' },
      providers: [{ slug: 'custom:shared', configured: true, authenticated: true, current: true }],
    });
    expect(catalog.providers).toHaveLength(1);
    expect(stub.requests).toEqual([
      { method: 'model.options', params: { profile: 'qa', refresh: true, explicit_only: true } },
      { method: 'model.options', params: { profile: null, refresh: true, explicit_only: true } },
    ]);
  });

  it('rejects a global provider library response stamped with a named Profile', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: 'qa',
      provider: 'anthropic',
      model: 'm',
      providers: [],
    });
    const service = createOriaCoreRuntimeService(stub.port);
    await expect(service.listModelOptions({ profile: 'qa' })).rejects.toThrow(
      /global model library.*mismatched Profile/i
    );
  });

  it.each([
    ['profile', { profile: 4, provider: 'anthropic', model: 'm', providers: [] }],
    ['empty Profile', { profile: '', provider: 'anthropic', model: 'm', providers: [] }],
    ['current provider', { profile: null, provider: ' ', model: 'm', providers: [] }],
    ['current model', { profile: null, provider: 'anthropic', model: '', providers: [] }],
    ['providers', { profile: null, provider: 'anthropic', model: 'm', providers: {} }],
  ])('rejects a malformed required model authority %s', async (_label, response) => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue(response);
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listModelOptions({ profile: null })).rejects.toThrow(
      /invalid model catalog/i
    );
  });

  it('rejects a model authority catalog returned for a different nullable Profile', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: null,
      provider: 'anthropic',
      model: 'm',
      providers: [],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listModelOptions({ profile: 'qa' })).rejects.toThrow(
      /mismatched Profile/i
    );
  });

  it('keeps user-defined loopback providers editable while preserving local authentication', async () => {
    const stub = stubSupervisor();
    const provider = {
      slug: 'loopback-fixture',
      name: 'Loopback Fixture',
      is_current: false,
      is_user_defined: true,
      models: ['fixture-model'],
      source: 'user-config',
      api_url: 'http://127.0.0.1:18740/v1',
      authenticated: true,
      auth_type: 'local',
      custom_config: {
        base_url: 'http://127.0.0.1:18740/v1',
        api_mode: 'chat_completions',
        default_model: 'fixture-model',
        models: ['fixture-model'],
        discovery: false,
      },
    };
    stub.port.request.mockResolvedValueOnce({ provider }).mockResolvedValueOnce({
      profile: null,
      provider: '',
      model: 'z-ai/glm-5.3',
      providers: [provider],
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const input = {
      profile: null,
      name: provider.name,
      baseUrl: provider.api_url,
      apiMode: 'chat_completions' as const,
      defaultModel: 'fixture-model',
      models: ['fixture-model'],
      discovery: false,
    };
    const expected = {
      slug: 'loopback-fixture',
      source: 'custom',
      authKind: 'local',
      configured: true,
      current: false,
      customConfig: { baseUrl: input.baseUrl, defaultModel: input.defaultModel },
    };

    await expect(service.upsertCustomModelProvider(input)).resolves.toMatchObject(expected);
    await expect(service.listModelOptions({ profile: null })).resolves.toMatchObject({
      current: null,
      providers: [expected],
    });
  });

  it('maps only exact canonical non-secret custom provider edit metadata', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: null,
      provider: 'exact-custom',
      model: 'model-b',
      providers: [
        {
          slug: 'exact-custom',
          name: 'Exact Custom',
          source: 'user-config',
          authenticated: true,
          is_current: true,
          is_user_defined: true,
          auth_type: 'api_key',
          models: ['model-a', 'model-b'],
          custom_config: {
            base_url: 'https://custom.example/v1',
            api_mode: 'anthropic_messages',
            default_model: 'model-b',
            models: ['model-a', 'model-b'],
            discovery: false,
          },
        },
        {
          slug: 'builtin',
          name: 'Built in',
          source: 'built-in',
          authenticated: true,
          is_user_defined: false,
          auth_type: 'oauth',
          models: ['built-in-model'],
        },
      ],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    const catalog = await service.listModelOptions({ profile: null });

    expect(catalog.providers[0]).toMatchObject({
      slug: 'exact-custom',
      customConfig: {
        baseUrl: 'https://custom.example/v1',
        apiMode: 'anthropic_messages',
        defaultModel: 'model-b',
        models: ['model-a', 'model-b'],
        discovery: false,
      },
    });
    expect(catalog.providers[1]).not.toHaveProperty('customConfig');
  });

  it.each([
    ['oauth_external', 'oauth'],
    ['oauth_device_code', 'oauth'],
    ['oauth_minimax', 'oauth'],
    ['external_process', 'local'],
  ] as const)(
    'maps authenticated Hermes auth type %s to desktop %s',
    async (authType, expected) => {
      const stub = stubSupervisor();
      stub.port.request.mockResolvedValue({
        profile: null,
        provider: 'account-provider',
        model: 'model-a',
        providers: [
          {
            slug: 'account-provider',
            name: 'Account Provider',
            source: 'built-in',
            authenticated: true,
            auth_type: authType,
            models: ['model-a'],
          },
        ],
      });
      const service = createOriaCoreRuntimeService(stub.port);

      await expect(service.listModelOptions({ profile: null })).resolves.toMatchObject({
        providers: [{ slug: 'account-provider', authKind: expected }],
      });
    }
  );

  it.each([
    ['credentials in URL', { base_url: 'https://secret@example.com/v1' }],
    ['unsupported API mode', { api_mode: 'responses' }],
    ['default outside models', { default_model: 'model-c' }],
    ['duplicate models', { models: ['model-a', 'model-a'] }],
    ['non-boolean discovery', { discovery: 'false' }],
    ['extra field', { api_key: 'must-not-cross' }],
  ])(
    'omits the entire optional provider row for malformed custom metadata: %s',
    async (_label, override) => {
      const stub = stubSupervisor();
      stub.port.request.mockResolvedValue({
        profile: null,
        provider: 'builtin',
        model: 'built-in-model',
        providers: [
          {
            slug: 'malformed-custom',
            name: 'Malformed Custom',
            source: 'user-config',
            authenticated: true,
            is_user_defined: true,
            auth_type: 'api_key',
            models: ['model-a'],
            custom_config: {
              base_url: 'https://custom.example/v1',
              api_mode: 'chat_completions',
              default_model: 'model-a',
              models: ['model-a'],
              discovery: true,
              ...override,
            },
          },
          {
            slug: 'builtin',
            source: 'built-in',
            authenticated: true,
            models: ['built-in-model'],
          },
        ],
      });
      const service = createOriaCoreRuntimeService(stub.port);

      await expect(service.listModelOptions({ profile: null })).resolves.toMatchObject({
        providers: [{ slug: 'builtin' }],
      });
    }
  );

  it('rejects a calendar-overflow model authority catalog timestamp', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: null,
      provider: 'anthropic',
      model: 'm',
      providers: [],
      refreshed_at: '2026-02-30T00:00:00Z',
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listModelOptions({ profile: null })).rejects.toThrow(
      /invalid model catalog timestamp/i
    );
  });

  it.each([
    ['session_current', { provider: 'anthropic', model: '' }],
    ['deferred', { provider: 42, model: 'future-model' }],
  ])('rejects a provided malformed model authority %s identity', async (field, malformed) => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: null,
      provider: 'anthropic',
      model: 'current-model',
      providers: [],
      [field]: malformed,
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listModelOptions({ profile: null })).rejects.toThrow(
      /invalid model catalog authority/i
    );
  });

  it('omits malformed optional model authority provider and model rows', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: null,
      provider: 'local',
      model: 'good-model',
      refreshed_at: '2026-08-16T04:05:06Z',
      providers: [
        { slug: '', name: 'Invalid provider', models: ['ignored'] },
        { slug: 'invalid-models', name: 'Invalid models', models: 'not-an-array' },
        { slug: 'invalid-auth', name: 'Invalid auth', auth_type: 'cookie', models: ['ignored'] },
        {
          slug: 'local',
          name: 'Local',
          source: 'user-config',
          authenticated: true,
          is_current: true,
          is_user_defined: true,
          auth_type: 'local',
          api_url: 'http://localhost:11434/v1',
          models: [
            'good-model',
            '',
            42,
            { id: 'bad-metadata', context_window: 'many' },
            {
              id: 'object-model',
              name: 'Object Model',
              featured: false,
              supports_fast: false,
              supports_reasoning: true,
              context_window: null,
              input_price: 0,
              output_price: null,
              warning: null,
            },
          ],
        },
      ],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listModelOptions({ profile: null })).resolves.toMatchObject({
      profile: null,
      providers: [
        {
          slug: 'local',
          source: 'local',
          models: [
            { provider: 'local', model: 'good-model' },
            {
              provider: 'local',
              model: 'object-model',
              name: 'Object Model',
              contextWindow: null,
              inputPrice: 0,
              outputPrice: null,
            },
          ],
        },
      ],
    });
  });

  it('omits a model authority row whose formatted price overflows to infinity', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      profile: null,
      provider: 'anthropic',
      model: 'safe-model',
      providers: [
        {
          slug: 'anthropic',
          models: ['overflow-price'],
          pricing: {
            'overflow-price': { input: `$${'9'.repeat(400)}`, output: '$1.00' },
          },
        },
      ],
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(service.listModelOptions({ profile: null })).resolves.toMatchObject({
      providers: [{ slug: 'anthropic', models: [] }],
    });
  });

  it('routes model authority switching through the public live session mapping only', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            session_id: 'gateway-live',
            stored_session_id: 'durable-private',
            info: { cwd: process.cwd() },
          };
        }
        if (method === 'model.options') {
          return {
            profile: params.profile,
            provider: 'anthropic',
            model: 'claude-opus-4-6',
            providers: [],
          };
        }
        if (method === 'model.set') {
          return {
            provider: 'anthropic',
            model: 'claude-opus-4-6',
            scope: 'session',
            deferred: true,
            confirmation_required: false,
            message: null,
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const created = await service.createSession(7, {
      workspaceKind: 'projectless',
      profile: 'qa',
    });

    await service.listModelOptions({ profile: 'qa', sessionId: created.sessionId });
    await expect(
      service.setModel({
        profile: 'qa',
        sessionId: created.sessionId,
        scope: 'session',
        provider: 'anthropic',
        model: 'claude-opus-4-6',
        confirmExpensiveModel: true,
      })
    ).resolves.toEqual({
      provider: 'anthropic',
      model: 'claude-opus-4-6',
      scope: 'session',
      deferred: true,
      confirmationRequired: false,
      confirmationMessage: null,
    });

    const modelRequests = stub.requests.filter(({ method }) => method.startsWith('model.'));
    expect(modelRequests).toEqual([
      {
        method: 'model.options',
        params: { profile: 'qa', session_id: 'gateway-live' },
      },
      {
        method: 'model.options',
        params: { profile: null },
      },
      {
        method: 'model.set',
        params: {
          profile: 'qa',
          session_id: 'gateway-live',
          scope: 'session',
          provider: 'anthropic',
          model: 'claude-opus-4-6',
          confirm_expensive_model: true,
        },
      },
    ]);
    for (const request of modelRequests) {
      expect(request.params).not.toMatchObject({ stored_session_id: expect.anything() });
      expect(JSON.stringify(request)).not.toContain('durable-private');
    }
  });

  it('treats the runtime default Profile as the public launch Profile for a new session', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            session_id: 'gateway-live',
            stored_session_id: 'durable-private',
            info: { cwd: process.cwd(), profile_name: 'default' },
          };
        }
        if (method === 'session.list') {
          return {
            sessions: [
              {
                id: 'gateway-live',
                stored_session_id: 'durable-private',
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                profile: null,
              },
            ],
          };
        }
        if (method === 'model.options') {
          return {
            profile: 'default',
            provider: 'anthropic',
            model: 'claude-opus-4-6',
            providers: [],
          };
        }
        if (method === 'model.session.repair') {
          return {
            status: 'repaired',
            profile: 'default',
            session_id: 'durable-private',
            provider: 'anthropic',
            model: 'claude-opus-4-6',
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const created = await service.createSession(7, { workspaceKind: 'projectless' });
    await service.listSessions(7);

    await expect(
      service.listModelOptions({ profile: null, sessionId: created.sessionId })
    ).resolves.toMatchObject({ profile: null });
    expect(stub.requests).toContainEqual({
      method: 'model.options',
      params: { profile: null, session_id: 'gateway-live' },
    });
    await expect(
      service.repairSessionModelIdentity({
        profile: null,
        sessionId: created.sessionId,
        provider: 'anthropic',
      })
    ).resolves.toMatchObject({ profile: null, sessionId: 'gateway-live' });
  });

  it('routes live model capabilities through config.set with only the public session authority', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            session_id: 'gateway-live',
            stored_session_id: 'durable-private',
            info: { cwd: process.cwd() },
          };
        }
        if (method === 'config.set') {
          return { key: params.key, value: params.value };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const created = await service.createSession(7, {
      workspaceKind: 'projectless',
      profile: 'qa',
    });

    await expect(
      service.setSessionModelCapability({
        profile: 'qa',
        sessionId: created.sessionId,
        capability: 'fast',
        value: true,
      })
    ).resolves.toEqual({
      profile: 'qa',
      sessionId: created.sessionId,
      capability: 'fast',
      value: true,
    });
    await expect(
      service.setSessionModelCapability({
        profile: 'qa',
        sessionId: created.sessionId,
        capability: 'reasoning',
        value: 'none',
      })
    ).resolves.toEqual({
      profile: 'qa',
      sessionId: created.sessionId,
      capability: 'reasoning',
      value: 'none',
    });

    const configRequests = stub.requests.filter(({ method }) => method === 'config.set');
    expect(configRequests).toEqual([
      {
        method: 'config.set',
        params: { session_id: 'gateway-live', key: 'fast', value: 'fast' },
      },
      {
        method: 'config.set',
        params: { session_id: 'gateway-live', key: 'reasoning', value: 'none' },
      },
    ]);
    expect(JSON.stringify(configRequests)).not.toContain('durable-private');
    await expect(
      service.setSessionModelCapability({
        profile: 'other',
        sessionId: created.sessionId,
        capability: 'fast',
        value: false,
      })
    ).rejects.toThrow('does not belong to the requested Profile');
    expect(stub.requests.filter(({ method }) => method === 'config.set')).toHaveLength(2);
  });

  it('rejects a mismatched config.set acknowledgement for a live model capability', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.create') {
          return {
            workspace_kind: params.workspace_kind,
            project_id: params.workspace_kind === 'project' ? params.project_id : null,
            cwd: params.workspace_kind === 'project' ? params.cwd : null,
            session_id: 'gateway-live',
            stored_session_id: 'durable-private',
            info: { cwd: process.cwd() },
          };
        }
        if (method === 'config.set') return { key: 'fast', value: 'normal' };
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const created = await service.createSession(7, {
      workspaceKind: 'projectless',
      profile: 'qa',
    });

    await expect(
      service.setSessionModelCapability({
        profile: 'qa',
        sessionId: created.sessionId,
        capability: 'fast',
        value: true,
      })
    ).rejects.toThrow('mismatched live model capability');
  });

  it('maps model authentication lifecycle and never returns or logs submitted secrets', async () => {
    const secret = 'super-secret-provider-key';
    const loggerOutput: string[] = [];
    const diagnostic = vi.spyOn(console, 'error').mockImplementation((...values) => {
      loggerOutput.push(values.map(String).join(' '));
    });
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'model.auth.start') {
          return {
            attempt_id: 'attempt-1',
            kind: 'browser',
            authorization_url: 'https://auth.example/authorize',
            user_code: null,
            expires_at: '2026-08-16T05:00:00Z',
          };
        }
        if (method === 'model.auth.status' || method === 'model.auth.complete') {
          return { attempt_id: 'attempt-1', status: 'connected' };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);

    const saved = await service.saveModelProviderKey({
      profile: null,
      provider: 'anthropic',
      apiKey: secret,
    });
    const attempt = await service.startModelProviderAuth({
      profile: null,
      provider: 'anthropic',
    });
    const status = await service.getModelProviderAuthStatus({
      profile: null,
      provider: 'anthropic',
      attemptId: attempt.attemptId,
    });
    const completed = await service.completeModelProviderAuth({
      profile: null,
      provider: 'anthropic',
      attemptId: attempt.attemptId,
      authorizationCode: secret,
    });
    const cancelled = await service.cancelModelProviderAuth({
      profile: null,
      provider: 'anthropic',
      attemptId: attempt.attemptId,
    });
    const disconnected = await service.disconnectModelProvider({
      profile: null,
      provider: 'anthropic',
    });

    expect(saved).toBeUndefined();
    expect(attempt).toEqual({
      attemptId: 'attempt-1',
      kind: 'browser',
      authorizationUrl: 'https://auth.example/authorize',
      userCode: null,
      expiresAt: '2026-08-16T05:00:00.000Z',
    });
    expect(status).toEqual({ attemptId: 'attempt-1', status: 'connected' });
    expect(completed).toEqual({ attemptId: 'attempt-1', status: 'connected' });
    expect(cancelled).toBeUndefined();
    expect(disconnected).toBeUndefined();
    expect(
      JSON.stringify({ saved, attempt, status, completed, cancelled, disconnected })
    ).not.toContain(secret);
    expect(loggerOutput.join('\n')).not.toContain(secret);
    expect(stub.requests).toContainEqual({
      method: 'model.save_key',
      params: { profile: null, provider: 'anthropic', api_key: secret },
    });
    expect(stub.requests).toContainEqual({
      method: 'model.auth.complete',
      params: {
        profile: null,
        provider: 'anthropic',
        attempt_id: 'attempt-1',
        authorization_code: secret,
      },
    });
    diagnostic.mockRestore();
  });

  it.each([
    [
      'timestamp',
      'model.auth.start',
      {
        attempt_id: 'attempt-1',
        kind: 'browser',
        authorization_url: 'https://auth.example/authorize',
        user_code: null,
        expires_at: 'not-a-timestamp',
      },
    ],
    ['status enum', 'model.auth.status', { attempt_id: 'attempt-1', status: 'unknown' }],
  ])('rejects an invalid model authentication %s', async (_label, method, response) => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue(response);
    const service = createOriaCoreRuntimeService(stub.port);

    if (method === 'model.auth.start') {
      await expect(
        service.startModelProviderAuth({ profile: null, provider: 'anthropic' })
      ).rejects.toThrow(/invalid model authentication/i);
    } else {
      await expect(
        service.getModelProviderAuthStatus({
          profile: null,
          provider: 'anthropic',
          attemptId: 'attempt-1',
        })
      ).rejects.toThrow(/invalid model authentication/i);
    }
  });

  it('rejects a calendar-overflow model authentication expiry timestamp', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      attempt_id: 'attempt-1',
      kind: 'browser',
      authorization_url: 'https://auth.example/authorize',
      user_code: null,
      expires_at: '2026-02-30T00:00:00Z',
    });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.startModelProviderAuth({ profile: null, provider: 'anthropic' })
    ).rejects.toThrow(/invalid model authentication attempt/i);
  });

  it('rejects a malformed authoritative Profile copy provider outcome instead of dropping it', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({
      providers: [
        {
          provider: 'qa-proxy',
          ok: true,
          credential_effect: 'copied_by_oria_core',
        },
        {
          provider: 'missing',
          ok: false,
          credential_effect: 'credential-secret',
        },
      ],
      continuous_sync: false,
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const target = {
      sourceProfile: null,
      targetProfile: 'qa',
      providers: ['qa-proxy', 'missing'],
    };

    await expect(service.preflightCopyProfileModels(target)).rejects.toThrow(
      /invalid Profile model copy result/i
    );
    await expect(service.copyProfileModels(target)).rejects.toThrow(
      /invalid Profile model copy result/i
    );
  });

  it.each([
    [
      'duplicate',
      [
        { provider: 'qa-proxy', ok: true, credential_effect: 'unchanged' },
        { provider: 'qa-proxy', ok: true, credential_effect: 'unchanged' },
      ],
    ],
    ['missing', [{ provider: 'qa-proxy', ok: true, credential_effect: 'unchanged' }]],
    [
      'unexpected',
      [
        { provider: 'qa-proxy', ok: true, credential_effect: 'unchanged' },
        { provider: 'unexpected', ok: true, credential_effect: 'unchanged' },
      ],
    ],
  ])('rejects a %s provider in an authoritative Profile copy result', async (_label, providers) => {
    const stub = stubSupervisor();
    stub.port.request.mockResolvedValue({ providers, continuous_sync: false });
    const service = createOriaCoreRuntimeService(stub.port);

    await expect(
      service.copyProfileModels({
        sourceProfile: null,
        targetProfile: 'qa',
        providers: ['qa-proxy', 'missing'],
      })
    ).rejects.toThrow(/mismatched Profile model copy providers/i);
  });

  it('maps custom provider lifecycle payloads and exact Profile copy results', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'model.custom.test') {
          return { ok: true, reachable: true, models: ['qa/model'] };
        }
        if (method === 'model.custom.upsert') {
          return {
            provider: {
              slug: 'qa-proxy',
              name: 'QA Proxy',
              source: 'user-config',
              authenticated: true,
              is_current: false,
              is_user_defined: true,
              auth_type: 'api_key',
              warning: null,
              models: ['qa/model'],
            },
          };
        }
        if (method === 'model.custom.preflight_delete') {
          return {
            provider: 'qa-proxy',
            profile_default: true,
            session_count: 2,
            automation_count: 1,
            fallback_count: 1,
            auxiliary_count: 0,
            requires_confirmation: true,
            revision: 'revision-1',
          };
        }
        if (method === 'model.profile.copy_preflight' || method === 'model.profile.copy') {
          return {
            providers: [
              {
                provider: 'qa-proxy',
                ok: true,
                credential_effect: 'copied_by_hermes',
              },
              {
                provider: 'missing',
                ok: false,
                error: 'source_provider_missing',
                credential_effect: 'unchanged',
              },
            ],
            continuous_sync: false,
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const mutation = {
      profile: 'qa',
      provider: 'qa-proxy',
      name: 'QA Proxy',
      baseUrl: 'https://qa.example/v1',
      apiMode: 'chat_completions' as const,
      defaultModel: 'qa/model',
      models: ['qa/model'],
      discovery: true,
    };

    await expect(service.testCustomModelProvider(mutation)).resolves.toEqual({
      ok: true,
      reachable: true,
      models: ['qa/model'],
    });
    await expect(service.upsertCustomModelProvider(mutation)).resolves.toMatchObject({
      slug: 'qa-proxy',
      source: 'custom',
      models: [{ provider: 'qa-proxy', model: 'qa/model' }],
    });
    await expect(
      service.preflightDeleteCustomModelProvider({ profile: 'qa', provider: 'qa-proxy' })
    ).resolves.toEqual({
      provider: 'qa-proxy',
      profileDefault: true,
      sessionCount: 2,
      automationCount: 1,
      fallbackCount: 1,
      auxiliaryCount: 0,
      requiresConfirmation: true,
      revision: 'revision-1',
    });
    await expect(
      service.deleteCustomModelProvider({
        profile: 'qa',
        provider: 'qa-proxy',
        revision: 'revision-1',
        confirm: true,
      })
    ).resolves.toBeUndefined();

    const copyTarget = {
      sourceProfile: null,
      targetProfile: 'qa',
      providers: ['qa-proxy', 'missing'],
    };
    const expectedCopy = {
      providers: [
        {
          provider: 'qa-proxy',
          ok: true,
          credentialEffect: 'copied_by_oria_core',
        },
        {
          provider: 'missing',
          ok: false,
          error: 'source_provider_missing',
          credentialEffect: 'unchanged',
        },
      ],
      continuousSync: false,
    };
    await expect(service.preflightCopyProfileModels(copyTarget)).resolves.toEqual(expectedCopy);
    await expect(service.copyProfileModels(copyTarget)).resolves.toEqual(expectedCopy);

    expect(stub.requests).toContainEqual({
      method: 'model.custom.test',
      params: {
        profile: 'qa',
        name: 'QA Proxy',
        base_url: 'https://qa.example/v1',
        api_mode: 'chat_completions',
        default_model: 'qa/model',
        models: ['qa/model'],
        discovery: true,
      },
    });
    expect(stub.requests).toContainEqual({
      method: 'model.custom.upsert',
      params: {
        profile: 'qa',
        provider: 'qa-proxy',
        name: 'QA Proxy',
        base_url: 'https://qa.example/v1',
        api_mode: 'chat_completions',
        default_model: 'qa/model',
        models: ['qa/model'],
        discovery: true,
      },
    });
    expect(stub.requests).toContainEqual({
      method: 'model.profile.copy',
      params: {
        source_profile: null,
        target_profile: 'qa',
        providers: ['qa-proxy', 'missing'],
      },
    });
  });

  it('routes model identity repair through the durable owner while keeping stored_session_id private', async () => {
    const stub = stubSupervisor();
    stub.port.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        stub.requests.push({ method, params });
        if (method === 'session.list') {
          return {
            sessions: [
              {
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                id: 'stored-qa-session',
                stored_session_id: 'stored-qa-session',
                profile: 'qa',
              },
            ],
          };
        }
        if (method === 'model.session.repair') {
          return {
            status: 'repaired',
            profile: 'qa',
            session_id: 'stored-qa-session',
            provider: 'qa-proxy',
            model: 'qa/model',
          };
        }
        return { accepted: true };
      }
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [session] = await service.listSessions(7, { profile: 'qa' });

    await expect(
      service.repairSessionModelIdentity({
        profile: 'qa',
        sessionId: session.sessionId,
        provider: 'qa-proxy',
      })
    ).resolves.toEqual({
      status: 'repaired',
      profile: 'qa',
      sessionId: session.sessionId,
      provider: 'qa-proxy',
      model: 'qa/model',
    });
    const request = stub.requests.find(({ method }) => method === 'model.session.repair');
    expect(request).toEqual({
      method: 'model.session.repair',
      params: { profile: 'qa', session_id: 'stored-qa-session', provider: 'qa-proxy' },
    });
    expect(request?.params).not.toMatchObject({ stored_session_id: expect.anything() });

    await expect(
      service.repairSessionModelIdentity({
        profile: null,
        sessionId: session.sessionId,
        provider: 'qa-proxy',
      })
    ).rejects.toThrow(/Profile/i);
    expect(stub.requests.filter(({ method }) => method === 'model.session.repair')).toHaveLength(1);
  });
});

describe('OriaCoreRuntimeService persisted session model activation', () => {
  function storedModelSession(profile: string | null = 'work') {
    const stub = stubSupervisor();
    let live = false;
    let resumeCount = 0;
    let modelError: Error | null = null;
    stub.port.request.mockImplementation(async (method, params) => {
      stub.requests.push({ method, params });
      if (method === 'session.list') {
        return {
          sessions: [
            {
              session_id: 'stored-history',
              stored_session_id: 'stored-history',
              profile,
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
            },
          ],
        };
      }
      if (method === 'session.resume') {
        expect(params).toEqual({
          session_id: 'stored-history',
          omit_messages: true,
          source: 'desktop',
          ...(profile ? { profile } : {}),
        });
        live = true;
        resumeCount += 1;
        return {
          session_id: `model-live-${resumeCount}`,
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          info: { cwd: process.cwd() },
        };
      }
      if (method === 'model.set') {
        if (modelError) throw modelError;
        if (!live || params.session_id !== `model-live-${resumeCount}`) {
          throw new OriaCoreJsonRpcError(4001, 'session not found');
        }
        return {
          provider: 'anthropic',
          model: 'claude-sonnet-4-6',
          scope: params.scope,
          deferred: false,
          confirmation_required: false,
          message: null,
        };
      }
      if (method === 'session.history') return { messages: [] };
      return { accepted: true };
    });
    return {
      ...stub,
      expireLiveSession() {
        live = false;
      },
      failModelSelection(error: Error) {
        modelError = error;
      },
    };
  }

  it.each([null, 'work'])(
    'activates persisted history in profile %s before setting its model',
    async (profile) => {
      const stub = storedModelSession(profile);
      const service = createOriaCoreRuntimeService(stub.port);
      const [listed] = await service.listSessions(61, profile ? { profile } : {});
      const publicId = profile ? 'oria-core-profile:work:stored-history' : 'stored-history';
      expect(listed.sessionId).toBe(publicId);
      await expect(
        service.setModel({
          profile,
          sessionId: publicId,
          scope: 'session',
          provider: 'anthropic',
          model: 'claude-sonnet-4-6',
        })
      ).resolves.toEqual({
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        scope: 'session',
        deferred: false,
        confirmationRequired: false,
        confirmationMessage: null,
      });
      expect(stub.requests.filter(({ method }) => method === 'model.set')).toEqual([
        {
          method: 'model.set',
          params: {
            profile,
            session_id: 'model-live-1',
            scope: 'session',
            provider: 'anthropic',
            model: 'claude-sonnet-4-6',
          },
        },
      ]);
      const events: unknown[] = [];
      service.onEvent((event) => events.push(event));
      stub.emitEvent({
        type: 'message.delta',
        session_id: 'model-live-1',
        payload: { text: 'ok' },
      });
      expect(events).toEqual([expect.objectContaining({ ownerId: 61, session_id: publicId })]);
    }
  );

  it('recovers a missing Gateway live session once while preserving public identity and owners', async () => {
    const stub = storedModelSession();
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await service.activateSession(61, listed.sessionId);
    await service.activateSession(62, listed.sessionId);
    stub.expireLiveSession();
    await expect(
      service.setModel({
        profile: 'work',
        sessionId: listed.sessionId,
        scope: 'once',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
      })
    ).resolves.toMatchObject({ scope: 'once' });
    expect(
      stub.requests
        .filter(({ method }) => method === 'model.set')
        .map(({ params }) => params.session_id)
    ).toEqual(['model-live-1', 'model-live-2']);
    const events: unknown[] = [];
    service.onEvent((event) => events.push(event));
    stub.emitEvent({
      type: 'message.delta',
      session_id: 'model-live-1',
      payload: { text: 'stale' },
    });
    expect(events).toEqual([]);
    stub.emitEvent({
      type: 'message.delta',
      session_id: 'model-live-2',
      payload: { text: 'current' },
    });
    expect(events).toEqual([
      expect.objectContaining({ ownerId: 61, session_id: listed.sessionId }),
      expect.objectContaining({ ownerId: 62, session_id: listed.sessionId }),
    ]);
    await expect(service.getHistory(62, listed.sessionId)).resolves.toEqual([]);
  });

  it.each([
    new OriaCoreJsonRpcError(4001, 'provider is required'),
    new OriaCoreJsonRpcError(4006, 'session does not belong to the requested Profile'),
    new OriaCoreJsonRpcError(5033, 'provider unavailable'),
    new Error('session not found'),
  ])('propagates unrelated model errors without resuming: %s', async (failure) => {
    const stub = storedModelSession();
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await service.activateSession(61, listed.sessionId);
    stub.failModelSelection(failure);
    await expect(
      service.setModel({
        profile: 'work',
        sessionId: listed.sessionId,
        scope: 'session',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
      })
    ).rejects.toBe(failure);
    expect(stub.requests.filter(({ method }) => method === 'session.resume')).toHaveLength(1);
  });

  it('rejects a mismatched profile before activating persisted history', async () => {
    const stub = storedModelSession();
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await expect(
      service.setModel({
        profile: null,
        sessionId: listed.sessionId,
        scope: 'session',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
      })
    ).rejects.toThrow(/does not belong to the requested Profile/);
    expect(stub.requests.map(({ method }) => method)).toEqual(['session.list', 'profiles.list']);
  });

  it('drops old live events after recovering a created session whose public ID was its live ID', async () => {
    const stub = stubSupervisor();
    let liveId = 'created-live';
    stub.port.request.mockImplementation(async (method, params) => {
      stub.requests.push({ method, params });
      if (method === 'session.create')
        return {
          session_id: 'created-live',
          stored_session_id: 'created-stored',
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          info: { cwd: process.cwd() },
        };
      if (method === 'session.resume') {
        expect(params.session_id).toBe('created-stored');
        liveId = 'recovered-live';
        return {
          session_id: liveId,
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          info: { cwd: process.cwd() },
        };
      }
      if (method === 'model.set') {
        if (params.session_id !== 'recovered-live')
          throw new OriaCoreJsonRpcError(4001, 'session not found');
        return {
          provider: 'anthropic',
          model: 'claude-sonnet-4-6',
          scope: 'session',
          deferred: false,
          confirmation_required: false,
          message: null,
        };
      }
      return { accepted: true };
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const created = await service.createSession(61, { workspaceKind: 'projectless' });
    await service.setModel({
      profile: null,
      sessionId: created.sessionId,
      scope: 'session',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
    });
    const events: unknown[] = [];
    service.onEvent((event) => events.push(event));
    stub.emitEvent({
      type: 'message.delta',
      session_id: 'created-live',
      payload: { text: 'stale' },
    });
    expect(events).toEqual([]);
    stub.emitEvent({ type: 'message.delta', session_id: liveId, payload: { text: 'current' } });
    expect(events).toEqual([expect.objectContaining({ ownerId: 61, session_id: 'created-live' })]);
  });

  it('propagates a repeated exact missing-session error after one recovery attempt', async () => {
    const stub = storedModelSession();
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    const failure = new OriaCoreJsonRpcError(4001, 'session not found');
    stub.failModelSelection(failure);
    await expect(
      service.setModel({
        profile: 'work',
        sessionId: listed.sessionId,
        scope: 'session',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
      })
    ).rejects.toBe(failure);
    expect(stub.requests.filter(({ method }) => method === 'session.resume')).toHaveLength(2);
    expect(stub.requests.filter(({ method }) => method === 'model.set')).toHaveLength(2);
  });

  function canonicalModelSession() {
    const stub = storedModelSession();
    const request = stub.port.request.getMockImplementation()!;
    let selected = { provider: 'qwen', model: 'qwen3' };
    let mutationResult: Record<string, unknown> | null = null;
    let mutationError: Error | null = null;
    let failOnce = false;
    stub.port.request.mockImplementation(async (method, params) => {
      if (method === 'session.resume') {
        const result = await request(method, params);
        return { ...result, session_id: 'stored-history', revision: 7, execution_generation: 3 };
      }
      if (method === 'model.set' || method === 'config.set') {
        stub.requests.push({ method, params });
        throw new OriaCoreJsonRpcError(4001, 'session not found');
      }
      if (method === 'session.mutate') {
        stub.requests.push({ method, params });
        // The dispatcher consumes profile before validating the closed mutation
        // shape. Without that routing envelope it addresses the default owner.
        if (params.profile !== 'work') throw new OriaCoreJsonRpcError(4001, 'not_found');
        if (mutationError) {
          const error = mutationError;
          if (failOnce) mutationError = null;
          throw error;
        }
        const payload = params.payload as Record<string, string>;
        if (mutationResult) return mutationResult;
        if (params.operation === 'model')
          selected = { provider: payload.provider, model: payload.model };
        return {
          session_id: 'stored-history',
          operation: params.operation,
          revision: 8,
          execution_generation: 4,
          ...(params.operation === 'model' ? selected : { effort: payload.effort }),
        };
      }
      if (method === 'model.options') {
        stub.requests.push({ method, params });
        return {
          profile: params.profile,
          current: params.session_id ? selected : { provider: 'qwen', model: 'qwen3' },
          providers: [],
        };
      }
      return request(method, params);
    });
    return {
      ...stub,
      setMutationResult(value: Record<string, unknown> | null) {
        mutationResult = value;
      },
      failMutation(value: Error, once = false) {
        mutationError = value;
        failOnce = once;
      },
    };
  }

  it('switches canonical history through a fenced model mutation and reads the selected catalog', async () => {
    const stub = canonicalModelSession();
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await expect(
      service.setModel({
        profile: 'work',
        sessionId: listed.sessionId,
        scope: 'session',
        provider: 'mimo',
        model: 'mimo-v2',
      })
    ).resolves.toEqual({
      provider: 'mimo',
      model: 'mimo-v2',
      scope: 'session',
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    });
    expect(stub.requests.find(({ method }) => method === 'session.mutate')).toEqual({
      method: 'session.mutate',
      params: {
        session_id: 'stored-history',
        profile: 'work',
        operation: 'model',
        payload: { provider: 'mimo', model: 'mimo-v2' },
        request_id: expect.any(String),
        expected_revision: 7,
        expected_generation: 3,
      },
    });
    expect(
      await service.listModelOptions({ profile: 'work', sessionId: listed.sessionId })
    ).toMatchObject({ current: { provider: 'mimo', model: 'mimo-v2' } });
    expect(await service.listModelOptions({ profile: 'work' })).toMatchObject({
      current: { provider: 'qwen', model: 'qwen3' },
    });
  });

  it.each(['deferred', 'confirmation_required'])(
    'maps canonical %s without reporting an applied selection',
    async (status) => {
      const stub = canonicalModelSession();
      stub.setMutationResult({
        session_id: 'stored-history',
        operation: 'model',
        status,
        ...(status === 'deferred'
          ? { model: 'mimo-v2', revision: 7, execution_generation: 3 }
          : {
              target_provider: 'mimo',
              target_model: 'mimo-v2',
              confirm: 'bound-token',
              confirm_message: 'Please confirm',
            }),
      });
      const service = createOriaCoreRuntimeService(stub.port);
      const [listed] = await service.listSessions(61, { profile: 'work' });
      const result = await service.setModel({
        profile: 'work',
        sessionId: listed.sessionId,
        scope: 'session',
        provider: 'mimo',
        model: 'mimo-v2',
      });
      expect(result).toMatchObject({
        deferred: status === 'deferred',
        confirmationRequired: status === 'confirmation_required',
      });
      expect(
        await service.listModelOptions({ profile: 'work', sessionId: listed.sessionId })
      ).toMatchObject({ current: { provider: 'qwen', model: 'qwen3' } });
      if (status === 'confirmation_required') {
        await service.setModel({
          profile: 'work',
          sessionId: listed.sessionId,
          scope: 'session',
          provider: 'mimo',
          model: 'mimo-v2',
          confirmExpensiveModel: true,
        });
        expect(
          stub.requests.filter(({ method }) => method === 'session.mutate').at(-1)?.params.payload
        ).toMatchObject({ confirm: 'bound-token' });
      }
    }
  );

  it.each(['method not found', 'unimplemented mock response'])(
    'preserves 4001 when a canonical gateway lacks session.mutate (%s)',
    async (mode) => {
      const stub = canonicalModelSession();
      if (mode === 'method not found')
        stub.failMutation(new OriaCoreJsonRpcError(-32601, 'method not found'));
      else stub.setMutationResult({ accepted: true });
      const service = createOriaCoreRuntimeService(stub.port);
      const [listed] = await service.listSessions(61, { profile: 'work' });
      await expect(
        service.setModel({
          profile: 'work',
          sessionId: listed.sessionId,
          scope: 'session',
          provider: 'mimo',
          model: 'mimo-v2',
        })
      ).rejects.toMatchObject({ code: 4001, message: 'session not found' });
    }
  );

  it('retains the exact deferred confirmation token for the owned public session until confirmed commit', async () => {
    const stub = canonicalModelSession();
    stub.setMutationResult({
      session_id: 'stored-history',
      operation: 'model',
      status: 'deferred',
      model: 'mimo-v2',
      revision: 7,
      execution_generation: 3,
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    const input = {
      profile: 'work',
      sessionId: listed.sessionId,
      scope: 'session' as const,
      provider: 'mimo',
      model: 'mimo-v2',
    };
    await expect(service.setModel(input)).resolves.toMatchObject({ deferred: true });
    const events: unknown[] = [];
    service.onEvent((event) => events.push(event));
    const confirmation = {
      operation: 'model',
      status: 'confirmation_required',
      target_provider: 'mimo',
      target_model: 'mimo-v2',
      confirm: 'deferred-token',
      confirm_message: 'Confirm after settlement',
      payload: { provider: 'mimo', model: 'mimo-v2' },
    };
    stub.emitEvent({
      type: 'session.updated',
      session_id: 'stored-history',
      payload: confirmation,
    });
    stub.emitEvent({
      type: 'session.updated',
      session_id: 'unowned-session',
      payload: { ...confirmation, confirm: 'foreign-token' },
    });
    expect(events).toEqual([
      expect.objectContaining({ ownerId: 61, session_id: listed.sessionId, payload: confirmation }),
    ]);
    stub.setMutationResult(null);
    const request = stub.port.request.getMockImplementation()!;
    stub.port.request.mockImplementation(async (method, params) => {
      if (
        method === 'session.mutate' &&
        (params.payload as Record<string, unknown>).confirm !== 'deferred-token'
      )
        throw new Error('confirmation token missing');
      return request(method, params);
    });
    await expect(
      service.setModel({ ...input, confirmExpensiveModel: true })
    ).resolves.toMatchObject({ model: 'mimo-v2', deferred: false, confirmationRequired: false });
    expect(
      await service.listModelOptions({ profile: 'work', sessionId: listed.sessionId })
    ).toMatchObject({ current: { provider: 'mimo', model: 'mimo-v2' } });
  });

  it('keeps a deferred confirmation event received before the mutation response', async () => {
    const stub = canonicalModelSession();
    stub.setMutationResult({
      session_id: 'stored-history',
      operation: 'model',
      status: 'deferred',
      model: 'mimo-v2',
      revision: 7,
      execution_generation: 3,
    });
    const request = stub.port.request.getMockImplementation()!;
    let first = true;
    stub.port.request.mockImplementation(async (method, params) => {
      const result = await request(method, params);
      if (method === 'session.mutate' && first) {
        first = false;
        stub.emitEvent({
          type: 'session.updated',
          session_id: 'stored-history',
          payload: {
            operation: 'model',
            status: 'confirmation_required',
            target_provider: 'mimo',
            target_model: 'mimo-v2',
            confirm: 'early-token',
            confirm_message: 'Confirm early event',
          },
        });
      }
      return result;
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    const input = {
      profile: 'work',
      sessionId: listed.sessionId,
      scope: 'session' as const,
      provider: 'mimo',
      model: 'mimo-v2',
    };
    await service.setModel(input);
    stub.setMutationResult(null);
    await service.setModel({ ...input, confirmExpensiveModel: true });
    expect(
      stub.requests.filter(({ method }) => method === 'session.mutate').at(-1)?.params.payload
    ).toMatchObject({ confirm: 'early-token' });
  });

  it('changes canonical reasoning through its fenced policy mutation', async () => {
    const stub = canonicalModelSession();
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await expect(
      service.setSessionModelCapability({
        profile: 'work',
        sessionId: listed.sessionId,
        capability: 'reasoning',
        value: 'none',
      })
    ).resolves.toMatchObject({ value: 'none' });
    expect(stub.requests.find(({ method }) => method === 'session.mutate')).toEqual({
      method: 'session.mutate',
      params: {
        session_id: 'stored-history',
        profile: 'work',
        operation: 'reasoning',
        payload: { effort: 'none' },
        request_id: expect.any(String),
        expected_revision: 7,
        expected_generation: 3,
      },
    });
  });

  it('retries a refused canonical mutation once with the gateway conflict fences', async () => {
    const stub = canonicalModelSession();
    stub.failMutation(
      new OriaCoreJsonRpcError(-32000, 'revision_conflict', {
        reason: 'revision_conflict',
        revision: 9,
        execution_generation: 5,
      }),
      true
    );
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await expect(
      service.setModel({
        profile: 'work',
        sessionId: listed.sessionId,
        scope: 'session',
        provider: 'mimo',
        model: 'mimo-v2',
      })
    ).resolves.toMatchObject({ model: 'mimo-v2' });
    const mutations = stub.requests.filter(({ method }) => method === 'session.mutate');
    expect(mutations).toHaveLength(2);
    expect(mutations[1].params).toMatchObject({ expected_revision: 9, expected_generation: 5 });
  });

  it('activates canonical history before setting its supported Fast config', async () => {
    const stub = canonicalModelSession();
    const request = stub.port.request.getMockImplementation()!;
    let mounted = false;
    stub.port.request.mockImplementation(async (method, params) => {
      if (method === 'session.resume') {
        const result = await request(method, params);
        mounted = true;
        return result;
      }
      if (
        method === 'config.set' &&
        mounted &&
        params.session_id === 'stored-history' &&
        params.profile === 'work'
      ) {
        stub.requests.push({ method, params });
        return { key: params.key, value: params.value };
      }
      return request(method, params);
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await expect(
      service.setSessionModelCapability({
        profile: 'work',
        sessionId: listed.sessionId,
        capability: 'fast',
        value: true,
      })
    ).resolves.toMatchObject({ value: true });
    expect(stub.requests.find(({ method }) => method === 'config.set')?.params).toEqual({
      session_id: 'stored-history',
      profile: 'work',
      key: 'fast',
      value: 'fast',
    });
    expect(stub.requests.some(({ method }) => method === 'session.mutate')).toBe(false);
  });

  it('clears obsolete turn and prompt authority when replacing a missing live session', async () => {
    const stub = storedModelSession();
    const request = stub.port.request.getMockImplementation()!;
    stub.port.request.mockImplementation(async (method, params) => {
      if (method === 'session.interrupt') {
        stub.requests.push({ method, params });
        return { status: 'interrupted' };
      }
      if (method === 'session.workspace.move') {
        return { workspace_kind: 'projectless', project_id: null, cwd: process.cwd() };
      }
      return request(method, params);
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await service.activateSession(61, listed.sessionId);
    await service.submitPrompt(61, { sessionId: listed.sessionId, text: 'old turn' });
    stub.emitEvent({
      type: 'message.start',
      session_id: 'model-live-1',
      execution_generation: 9,
      payload: {},
    });
    stub.emitEvent({
      type: 'clarify.request',
      session_id: 'model-live-1',
      payload: {
        prompt_id: 'old-prompt',
        execution_generation: 9,
        question: 'Old question?',
      },
    });
    const events: unknown[] = [];
    service.onEvent((event) => events.push(event));
    stub.expireLiveSession();
    await service.setModel({
      profile: 'work',
      sessionId: listed.sessionId,
      scope: 'session',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'host.prompt.withdrawn',
        payload: { request_id: 'worker-clarify:9:old-prompt' },
      })
    );
    await service.interrupt(61, listed.sessionId);
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.interrupt',
      params: { session_id: 'model-live-2' },
    });
    await expect(
      service.reassignSessionWorkspace(61, {
        sessionId: listed.sessionId,
        target: { workspaceKind: 'projectless' },
      })
    ).resolves.toMatchObject({ sessionId: listed.sessionId, workspaceKind: 'projectless' });
  });

  it.each([true, false])(
    'shares the resumed running=%s snapshot and restores scoped Stop only for a live turn',
    async (running) => {
      const stub = storedModelSession();
      const request = stub.port.request.getMockImplementation()!;
      stub.port.request.mockImplementation(async (method, params) => {
        const response = await request(method, params);
        if (method === 'session.resume') return { ...response, running, execution_generation: 9 };
        if (method === 'session.interrupt') return { status: 'interrupted' };
        return response;
      });
      const service = createOriaCoreRuntimeService(stub.port);
      const [listed] = await service.listSessions(61, { profile: 'work' });
      await service.listSessions(62, { profile: 'work' });
      const results = await Promise.all([
        service.activateSession(61, listed.sessionId),
        service.activateSession(62, listed.sessionId),
      ]);
      expect(results).toEqual([{ running }, { running }]);
      expect(stub.requests.filter(({ method }) => method === 'session.resume')).toHaveLength(1);
      await expect(service.activateSession(61, listed.sessionId)).resolves.toBeUndefined();
      if (running) {
        const events = vi.fn();
        service.onEvent(events);
        stub.emitEvent({
          type: 'message.start',
          session_id: 'model-live-1',
          execution_generation: 8,
        });
        stub.emitEvent({
          type: 'message.complete',
          session_id: 'model-live-1',
          execution_generation: 8,
        });
        expect(events).not.toHaveBeenCalled();
      }
      await service.interrupt(62, listed.sessionId);
      expect(stub.requests.at(-1)).toEqual({
        method: 'session.interrupt',
        params: {
          session_id: 'model-live-1',
          ...(running
            ? { profile: 'work', execution_generation: 9, pause_desktop_queue: true }
            : {}),
        },
      });
      const exits: number[] = [];
      service.onEvent((event) => {
        if (event.type === 'host.runtime-exit') exits.push(event.ownerId);
      });
      stub.emitStatus({ state: 'restarting', ...runtimeIdentity });
      expect(exits).toEqual(running ? [61, 62] : []);
    }
  );

  it('keeps a completion delivered during resume authoritative for both the snapshot and Stop', async () => {
    const stub = storedModelSession();
    const request = stub.port.request.getMockImplementation()!;
    stub.port.request.mockImplementation(async (method, params) => {
      const response = await request(method, params);
      if (method === 'session.resume')
        return { ...response, running: true, execution_generation: 9 };
      if (method === 'session.interrupt') return { status: 'interrupted' };
      return response;
    });
    Object.assign(stub.port, {
      replayServerRequests: () =>
        stub.emitEvent({
          type: 'message.complete',
          session_id: 'model-live-1',
          execution_generation: 9,
          payload: { status: 'complete' },
        }),
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await expect(service.activateSession(61, listed.sessionId)).resolves.toEqual({
      running: false,
    });
    await service.interrupt(61, listed.sessionId);
    expect(stub.requests.at(-1)).toEqual({
      method: 'session.interrupt',
      params: { session_id: 'model-live-1' },
    });
  });

  it('does not join or bind a late resume from the previous connection', async () => {
    const stub = storedModelSession();
    const request = stub.port.request.getMockImplementation()!;
    const gate = Promise.withResolvers<void>();
    stub.port.request.mockImplementation(async (method, params) => {
      const response = await request(method, params);
      if (method !== 'session.resume') return response;
      const old = response.session_id === 'model-live-1';
      if (old) await gate.promise;
      return { ...response, running: old, execution_generation: old ? 9 : 10 };
    });
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    const old = service.activateSession(61, listed.sessionId);
    stub.emitStatus({ state: 'restarting', ...runtimeIdentity });
    stub.emitStatus({ state: 'ready', ...runtimeIdentity });
    await service.listSessions(62, { profile: 'work' });
    await expect(service.activateSession(62, listed.sessionId)).resolves.toEqual({
      running: false,
    });
    gate.resolve();
    await expect(old).rejects.toThrow(/connection changed/);
    expect(() => service.getOwnedSessionCwd(61, listed.sessionId)).toThrow(/does not own/);
    expect(service.getOwnedSessionCwd(62, listed.sessionId)).toBe(process.cwd());
  });

  it('shares one live activation between concurrent model selection and session activation', async () => {
    const stub = storedModelSession();
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await service.listSessions(62, { profile: 'work' });
    await Promise.all([
      service.setModel({
        profile: 'work',
        sessionId: listed.sessionId,
        scope: 'session',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
      }),
      service.activateSession(62, listed.sessionId),
    ]);
    expect(stub.requests.filter(({ method }) => method === 'session.resume')).toHaveLength(1);
    const events: unknown[] = [];
    service.onEvent((event) => events.push(event));
    stub.emitEvent({
      type: 'message.delta',
      session_id: 'model-live-1',
      payload: { text: 'shared' },
    });
    expect(events).toEqual([
      expect.objectContaining({ ownerId: 61, session_id: listed.sessionId }),
      expect.objectContaining({ ownerId: 62, session_id: listed.sessionId }),
    ]);
  });

  function pauseNextModelSessionResume(stub: ReturnType<typeof storedModelSession>) {
    const request = stub.port.request.getMockImplementation()!;
    let markStarted!: () => void;
    let complete!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      complete = resolve;
    });
    stub.port.request.mockImplementation(async (method, params) => {
      if (method === 'session.resume') {
        markStarted();
        await resume;
      }
      return request(method, params);
    });
    return { started, complete };
  }

  it.each(['cold activation', 'missing-live recovery'])(
    'does not resurrect a released owner during %s',
    async (phase) => {
      const stub = storedModelSession();
      const service = createOriaCoreRuntimeService(stub.port);
      const [listed] = await service.listSessions(61, { profile: 'work' });
      if (phase === 'missing-live recovery') {
        await service.activateSession(61, listed.sessionId);
        stub.expireLiveSession();
      }
      const gate = pauseNextModelSessionResume(stub);
      const selection = service.setModel({
        profile: 'work',
        sessionId: listed.sessionId,
        scope: 'session',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
      });
      const rejected = expect(selection).rejects.toThrow(/invalidated|released/);
      await gate.started;
      await service.releaseOwner(61);
      expect(() => service.getOwnedSessionCwd(61, listed.sessionId)).toThrow(/does not own/);
      gate.complete();
      await rejected;
      expect(() => service.getOwnedSessionCwd(61, listed.sessionId)).toThrow(/does not own/);
      const discardedLiveId = phase === 'cold activation' ? 'model-live-1' : 'model-live-2';
      expect(stub.requests).toContainEqual({
        method: 'session.close',
        params: { session_id: discardedLiveId, profile: 'work' },
      });
      expect(stub.requests.filter(({ method }) => method === 'model.set')).toHaveLength(
        phase === 'cold activation' ? 0 : 1
      );
    }
  );

  it.each([61, 62])(
    'keeps the valid resume waiter when renderer %s releases its authority',
    async (releasedOwner) => {
      const stub = storedModelSession();
      const service = createOriaCoreRuntimeService(stub.port);
      const [listed] = await service.listSessions(61, { profile: 'work' });
      await service.listSessions(62, { profile: 'work' });
      const gate = pauseNextModelSessionResume(stub);
      const first = service.activateSession(61, listed.sessionId);
      await gate.started;
      const second = service.activateSession(62, listed.sessionId);
      const released = releasedOwner === 61 ? first : second;
      const retained = releasedOwner === 61 ? second : first;
      const rejected = expect(released).rejects.toThrow(/invalidated|released/);
      await service.releaseOwner(releasedOwner);
      gate.complete();
      await Promise.all([rejected, retained]);
      expect(() => service.getOwnedSessionCwd(releasedOwner, listed.sessionId)).toThrow(
        /does not own/
      );
      const retainedOwner = releasedOwner === 61 ? 62 : 61;
      expect(service.getOwnedSessionCwd(retainedOwner, listed.sessionId)).toBe(process.cwd());
      expect(stub.requests.filter(({ method }) => method === 'session.close')).toEqual([]);
      const events: unknown[] = [];
      service.onEvent((event) => events.push(event));
      stub.emitEvent({
        type: 'message.delta',
        session_id: 'model-live-1',
        payload: { text: 'retained' },
      });
      expect(events).toEqual([
        expect.objectContaining({ ownerId: retainedOwner, session_id: listed.sessionId }),
      ]);
    }
  );

  it('retains an existing owner while rejecting the released model recovery caller', async () => {
    const stub = storedModelSession();
    const service = createOriaCoreRuntimeService(stub.port);
    const [listed] = await service.listSessions(61, { profile: 'work' });
    await service.activateSession(61, listed.sessionId);
    await service.activateSession(62, listed.sessionId);
    stub.expireLiveSession();
    const gate = pauseNextModelSessionResume(stub);
    const selection = service.setModel({
      profile: 'work',
      sessionId: listed.sessionId,
      scope: 'session',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
    });
    const rejected = expect(selection).rejects.toThrow(/invalidated|released/);
    await gate.started;
    await service.releaseOwner(61);
    gate.complete();
    await rejected;
    expect(() => service.getOwnedSessionCwd(61, listed.sessionId)).toThrow(/does not own/);
    expect(service.getOwnedSessionCwd(62, listed.sessionId)).toBe(process.cwd());
    expect(stub.requests.filter(({ method }) => method === 'model.set')).toHaveLength(1);
    expect(stub.requests.filter(({ method }) => method === 'session.close')).toEqual([]);
    const events: unknown[] = [];
    service.onEvent((event) => events.push(event));
    stub.emitEvent({
      type: 'message.delta',
      session_id: 'model-live-2',
      payload: { text: 'retained' },
    });
    expect(events).toEqual([
      expect.objectContaining({ ownerId: 62, session_id: listed.sessionId }),
    ]);
  });
});

it('binds vault requests to the live project and profile, hides the grant from prompt frames and scrubs tool events', async () => {
  const stub = stubSupervisor();
  type Request = import('../../electron/modules/oria-engine/json-rpc-client').OriaCoreServerRequest;
  let peer!: (request: Request) => boolean;
  const vault = {
    resolveAuthorizedSecretsForExecution: vi.fn(() => ({ STRIPE_SECRET_KEY: 'opaque-fixture' })),
    redactVaultSecrets: (value: string) =>
      value.replaceAll('opaque-fixture', '[REDACTED:STRIPE_SECRET_KEY]'),
  };
  const service = createOriaCoreRuntimeService(
    {
      ...stub.port,
      onServerRequest: (handler) => {
        peer = handler;
        return () => {};
      },
    },
    undefined,
    undefined,
    undefined,
    vault
  );
  const events = vi.fn();
  service.onEvent(events);
  await service.createSession(7, {
    workspaceKind: 'project',
    cwd: process.cwd(),
    projectId: 'project-one',
    profile: 'cashier',
  });
  const respond = vi.fn(() => true);
  const request = {
    id: 'srq-abc123abc123',
    params: { session_id: 's1', profile: 'cashier' },
    respond,
  };
  expect(
    peer({
      ...request,
      method: 'oria.vault.execution',
      params: { ...request.params, profile: 'stranger' },
    })
  ).toBe(false);
  expect(vault.resolveAuthorizedSecretsForExecution).not.toHaveBeenCalled();

  // Unbound / restarted background session: redaction stays available and execution grants zero secrets.
  const unboundRespond = vi.fn(() => true);
  expect(
    peer({
      id: 'srq-unbound-redact',
      method: 'oria.vault.redact',
      params: { session_id: 's-bg-restarted', profile: 'default', output: 'hello opaque-fixture' },
      respond: unboundRespond,
    })
  ).toBe(true);
  expect(unboundRespond.mock.lastCall?.[0]).toEqual({
    output: 'hello [REDACTED:STRIPE_SECRET_KEY]',
  });
  expect(
    peer({
      id: 'srq-unbound-exec',
      method: 'oria.vault.execution',
      params: { session_id: 's-bg-restarted', profile: 'default' },
      respond: unboundRespond,
    })
  ).toBe(true);
  expect(unboundRespond.mock.lastCall?.[0]).toEqual({ env: {} });
  expect(vault.resolveAuthorizedSecretsForExecution).not.toHaveBeenCalled();
  const recovered = {
    ...request,
    method: 'oria.vault.execution',
    params: { ...request.params, resume_generation: 3 },
  };
  expect(peer(recovered)).toBe(true);
  expect(respond).toHaveBeenLastCalledWith({ pending: true });
  stub.emitEvent({ type: 'message.start', session_id: 's1', execution_generation: 3, payload: {} });
  expect(peer({ ...recovered, params: { ...request.params, resume_generation: 4 } })).toBe(false);
  expect(vault.resolveAuthorizedSecretsForExecution).not.toHaveBeenCalled();
  expect(peer(recovered)).toBe(true);
  expect(respond).toHaveBeenLastCalledWith({ env: { STRIPE_SECRET_KEY: 'opaque-fixture' } });
  events.mockClear();
  vault.resolveAuthorizedSecretsForExecution.mockClear();
  respond.mockClear();

  expect(peer({ ...request, method: 'oria.vault.execution' })).toBe(true);
  expect(vault.resolveAuthorizedSecretsForExecution).toHaveBeenCalledWith({
    profile: 'cashier',
    projectPath: process.cwd(),
  });
  expect(respond.mock.lastCall?.[0]).toEqual({ env: { STRIPE_SECRET_KEY: 'opaque-fixture' } });
  expect(
    peer({
      ...request,
      method: 'secret',
      params: { ...request.params, env_var: 'STRIPE_SECRET_KEY', metadata: { oria_vault: true } },
    })
  ).toBe(true);
  const answer = {
    kind: 'secret',
    sessionId: 's1',
    requestId: request.id,
    vaultEnvVar: 'STRIPE_SECRET_KEY',
  } as const;
  await expect(
    service.respond(7, {
      kind: 'secret',
      sessionId: 's1',
      requestId: request.id,
      value: 'raw-fixture',
    })
  ).rejects.toThrow(/vault/);
  await expect(
    service.respond(7, { ...answer, vaultEnvVar: 'UNREQUESTED_TOKEN' })
  ).rejects.toThrow();
  await expect(service.respond(8, answer)).rejects.toThrow();
  await service.respond(7, answer);
  expect(respond.mock.lastCall?.[0]).toEqual({ vaultEnvVar: 'STRIPE_SECRET_KEY' });
  await expect(service.respond(7, answer)).rejects.toThrow();
  stub.emitEvent({
    session_id: 's1',
    type: 'tool.complete',
    payload: { stdout: 'opaque-fixture', stderr: ['opaque-fixture'] },
  });
  expect(events.mock.lastCall?.[0].payload).toEqual({
    stdout: '[REDACTED:STRIPE_SECRET_KEY]',
    stderr: ['[REDACTED:STRIPE_SECRET_KEY]'],
  });
  expect(JSON.stringify(events.mock.calls)).not.toContain('opaque-fixture');
});

it('acknowledges an owned legacy secret event only while its exact grant and request are live', async () => {
  const stub = stubSupervisor();
  let authorized = true;
  const vault = {
    resolveAuthorizedSecretsForExecution: (): Record<string, string> =>
      authorized ? { PAYMENT_TOKEN: 'value-in-vault' } : {},
    redactVaultSecrets: (value: string) => value.replaceAll('value-in-vault', '[REDACTED]'),
  };
  const service = createOriaCoreRuntimeService(stub.port, undefined, undefined, undefined, vault);
  const events = vi.fn();
  service.onEvent(events);
  await service.createSession(7, { workspaceKind: 'projectless' });
  const answer = {
    kind: 'secret',
    sessionId: 's1',
    requestId: 'a123456b',
    vaultEnvVar: 'PAYMENT_TOKEN',
  } as const;
  const event = {
    type: 'secret.request',
    session_id: 's1',
    payload: {
      request_id: answer.requestId,
      env_var: answer.vaultEnvVar,
      prompt: 'Enter token',
      metadata: { oria_vault: true },
    },
  };
  const emit = () => stub.emitEvent(event);
  await expect(service.respond(7, answer)).rejects.toThrow();
  emit();
  expect(events.mock.lastCall?.[0].payload.vaultSupported).toBe(true);
  await expect(service.respond(8, answer)).rejects.toThrow();
  await expect(service.respond(7, { ...answer, vaultEnvVar: 'WRONG_KEY' })).rejects.toThrow();
  await expect(
    service.respond(7, {
      kind: 'secret',
      sessionId: 's1',
      requestId: answer.requestId,
      value: 'raw',
    })
  ).rejects.toThrow();
  authorized = false;
  await expect(service.respond(7, answer)).rejects.toThrow(/revoked/);
  authorized = true;
  await service.respond(7, answer);
  expect(stub.port.request).toHaveBeenLastCalledWith('secret.respond', {
    session_id: 's1',
    request_id: answer.requestId,
    value: { vaultEnvVar: answer.vaultEnvVar },
  });
  await expect(service.respond(7, answer)).rejects.toThrow();
  emit();
  stub.emitEvent({
    type: 'secret.expire',
    session_id: 's1',
    payload: { request_id: answer.requestId },
  });
  await expect(service.respond(7, answer)).rejects.toThrow();
  emit();
  await service.releaseOwner(7);
  await expect(service.respond(7, answer)).rejects.toThrow();
  expect(JSON.stringify(events.mock.calls)).not.toContain('value-in-vault');
});
