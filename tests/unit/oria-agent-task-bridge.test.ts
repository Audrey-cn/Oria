import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  AgentTaskProposalStore,
  createAgentTaskPort,
  type AgentTaskPort,
} from '../../electron/modules/bot-task-ledger/agent-tasks';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { createSettingsServer } from '../../electron/modules/session-store/settings-bridge';

const token = 'b'.repeat(64);

function task(overrides: Partial<BotTaskRecord> = {}): BotTaskRecord {
  return {
    id: 'task-1',
    botId: 'scout',
    title: 'Nightly crawl',
    prompt: 'SECRET PROMPT BODY',
    tier: 'overnight',
    backend: 'oriaCore',
    status: 'running',
    budget: { maxDurationMs: 1, maxRetries: 1, checkpointIntervalMs: 1 },
    createdAt: 1,
    updatedAt: 2,
    retryCount: 0,
    approvals: [],
    tokenUsage: { input: 0, output: 0, total: 0 },
    eventSeq: 1,
    metadata: { profileId: 'scout' },
    ...overrides,
  };
}

function harness(tasks: BotTaskRecord[] = [task()]) {
  let clock = 1_000;
  const proposals = new AgentTaskProposalStore(() => clock);
  const runner = {
    steerTask: vi.fn(async (id: string) => ({
      task: tasks.find((item) => item.id === id)!,
      deliveredLive: true,
    })),
    cancelTask: vi.fn(async (id: string) => ({
      ...tasks.find((item) => item.id === id)!,
      status: 'cancelled' as const,
    })),
  };
  const ledger = {
    listTasks: vi.fn(async (filter?: { status?: readonly string[] }) =>
      tasks.filter((item) => !filter?.status || filter.status.includes(item.status))
    ),
    getTask: vi.fn(async (id: string) => tasks.find((item) => item.id === id)),
  };
  const port = createAgentTaskPort({ ledger, runner, proposals });
  return { port, proposals, runner, ledger, advance: (ms: number) => (clock += ms) };
}

describe('agent task port', () => {
  it('lists compact rows without prompts and filters by status and bot', async () => {
    const { port } = harness([
      task(),
      task({ id: 'task-2', status: 'completed', botId: 'default', metadata: { profileId: null } }),
    ]);
    const all = await port.list({});
    expect(all).toMatchObject({ ok: true, count: 2, truncated: false });
    expect(JSON.stringify(all)).not.toContain('SECRET PROMPT BODY');
    expect((await port.list({ status: 'active' })).count).toBe(1);
    const chief = (await port.list({ bot: 'default' })) as { tasks: Array<{ id: string }> };
    expect(chief.tasks.map((item) => item.id)).toEqual(['task-2']);
    expect(await port.list({ status: 'bogus' })).toMatchObject({ ok: false });
  });

  it('start only files a proposal, merges a repeated call, and validates input', async () => {
    const { port, proposals, runner } = harness();
    const first = await port.start({ bot: 'scout', prompt: ' do it ', mode: 'overnight' });
    expect(first).toMatchObject({ ok: true, requires_confirmation: true });
    const again = await port.start({ bot: 'scout', prompt: 'do it', mode: 'overnight' });
    expect(again).toMatchObject({ proposal_id: first.proposal_id, duplicate: true });
    expect(proposals.pending()).toHaveLength(1);
    expect(proposals.pending()[0]).toMatchObject({
      kind: 'start',
      mode: 'overnight',
      prompt: 'do it',
    });
    expect(runner.steerTask).not.toHaveBeenCalled();
    for (const bad of [
      { bot: '', prompt: 'x', mode: 'custody' },
      { bot: 'a', prompt: '', mode: 'custody' },
      { bot: 'a', prompt: 'x', mode: 'forever' },
      { bot: 'a', prompt: 'x'.repeat(8001), mode: 'custody' },
    ])
      expect(await port.start(bad)).toMatchObject({ ok: false });
  });

  it('steer is a soft note and refuses unknown or finished tasks', async () => {
    const { port, runner } = harness([task(), task({ id: 'done', status: 'completed' })]);
    expect(await port.steer({ task_id: 'task-1', note: 'check tests' })).toMatchObject({
      ok: true,
      delivered_live: true,
    });
    expect(runner.steerTask).toHaveBeenCalledWith('task-1', 'check tests');
    expect(await port.steer({ task_id: 'done', note: 'x' })).toMatchObject({ ok: false });
    expect(await port.steer({ task_id: 'nope', note: 'x' })).toMatchObject({ ok: false });
    expect(await port.steer({ task_id: 'task-1', note: ' ' })).toMatchObject({ ok: false });
  });

  it('cancel waits for the user: nothing stops until the proposal is confirmed once', async () => {
    const { port, proposals, runner } = harness();
    const filed = await port.cancel({ task_id: 'task-1' });
    expect(filed).toMatchObject({ ok: true, requires_confirmation: true });
    expect(runner.cancelTask).not.toHaveBeenCalled();
    const id = String(filed.proposal_id);
    expect(await port.resolve(id, 'confirmed')).toEqual({ ok: true, status: 'confirmed' });
    expect(runner.cancelTask).toHaveBeenCalledTimes(1);
    expect(runner.cancelTask).toHaveBeenCalledWith('task-1', 'agent_requested_user_confirmed');
    // A second confirmation (another window) must not cancel again.
    expect((await port.resolve(id, 'confirmed')).status).toBe('confirmed');
    expect(runner.cancelTask).toHaveBeenCalledTimes(1);
    expect(proposals.pending()).toEqual([]);
  });

  it('dismissed and expired proposals never run, and unknown ids are refused', async () => {
    const { port, runner, advance } = harness();
    const kept = await port.cancel({ task_id: 'task-1' });
    expect(await port.resolve(String(kept.proposal_id), 'dismissed')).toEqual({
      ok: true,
      status: 'dismissed',
    });
    const stale = await port.cancel({ task_id: 'task-1' });
    advance(31 * 60_000);
    expect(await port.resolve(String(stale.proposal_id), 'confirmed')).toEqual({
      ok: false,
      status: 'expired',
    });
    expect(await port.resolve('missing', 'confirmed')).toEqual({ ok: false, status: 'unknown' });
    expect(runner.cancelTask).not.toHaveBeenCalled();
  });

  it('notifies subscribers with the pending list', async () => {
    const { port, proposals } = harness();
    const seen: number[] = [];
    proposals.subscribe((pending) => seen.push(pending.length));
    const filed = await port.start({ bot: 'a', prompt: 'x', mode: 'custody' });
    await port.resolve(String(filed.proposal_id), 'confirmed');
    expect(seen).toEqual([1, 0]);
  });
});

async function call(tool: string, args: unknown, port?: AgentTaskPort, raw?: string) {
  const server = createSettingsServer(token, { getTaskPort: () => port });
  const req = Object.assign(Readable.from([Buffer.from(raw ?? JSON.stringify(args))]), {
    headers: { host: '127.0.0.1:4321', authorization: 'Bearer ' + token },
    method: 'POST',
    url: '/' + tool,
    socket: { localPort: 4321 },
  });
  return new Promise<{ status: number; body: Record<string, any> }>((resolve) => {
    const res = {
      writeHead: (status: number) => ({
        end: (body: string) => resolve({ status, body: JSON.parse(body) }),
      }),
    };
    server.emit('request', req, res);
  });
}

describe('settings bridge task routes', () => {
  const port = (): AgentTaskPort => ({
    list: vi.fn(async () => ({ ok: true, tasks: [] })),
    start: vi.fn(async () => ({ ok: true, requires_confirmation: true })),
    steer: vi.fn(async () => ({ ok: true })),
    cancel: vi.fn(async () => ({ ok: true, requires_confirmation: true })),
    resolve: vi.fn(),
  });

  it('dispatches each route to the port with validated string arguments', async () => {
    const p = port();
    expect((await call('oria_task_list', { status: 'active' }, p)).body).toEqual({
      ok: true,
      tasks: [],
    });
    expect(p.list).toHaveBeenCalledWith({ status: 'active' });
    expect(
      (await call('oria_task_start', { bot: 'a', prompt: 'p', mode: 'custody' }, p)).body
    ).toMatchObject({
      requires_confirmation: true,
    });
    expect(p.start).toHaveBeenCalledWith({ bot: 'a', prompt: 'p', mode: 'custody' });
    await call('oria_task_steer', { task_id: 't', note: 'n' }, p);
    expect(p.steer).toHaveBeenCalledWith({ task_id: 't', note: 'n' });
    await call('oria_task_cancel', { task_id: 't' }, p);
    expect(p.cancel).toHaveBeenCalledWith({ task_id: 't' });
  });

  it('rejects undeclared keys, non-strings and malformed JSON before reaching the port', async () => {
    const p = port();
    expect((await call('oria_task_cancel', { task_id: 't', force: 'yes' }, p)).status).toBe(400);
    expect((await call('oria_task_cancel', { task_id: 7 }, p)).status).toBe(400);
    expect((await call('oria_task_list', ['x'], p)).status).toBe(400);
    expect((await call('oria_task_list', null, p, '{nope')).status).toBe(400);
    expect(p.cancel).not.toHaveBeenCalled();
    expect(p.list).not.toHaveBeenCalled();
  });

  it('answers unavailable before the ledger is composed and survives a failing port', async () => {
    expect((await call('oria_task_list', {}, undefined)).body).toMatchObject({
      ok: false,
      unavailable: true,
    });
    const p = port();
    vi.mocked(p.list).mockRejectedValue(new Error('disk path /secret'));
    const failed = await call('oria_task_list', {}, p);
    expect(failed.status).toBe(200);
    expect(JSON.stringify(failed.body)).not.toContain('/secret');
  });

  it('accepts a long prompt on task routes but still caps the body', async () => {
    const p = port();
    const long = await call(
      'oria_task_start',
      { bot: 'a', prompt: 'x'.repeat(20_000), mode: 'custody' },
      p
    );
    expect(long.status).toBe(200);
    expect((await call('oria_task_start', { prompt: 'x'.repeat(70_000) }, p)).status).toBe(413);
  });

  it('keeps authentication in front of the new routes', async () => {
    const server = createSettingsServer(token, { getTaskPort: () => port() });
    const req = Object.assign(Readable.from([Buffer.from('{}')]), {
      headers: { host: '127.0.0.1:4321', authorization: 'Bearer wrong' },
      method: 'POST',
      url: '/oria_task_cancel',
      socket: { localPort: 4321 },
    });
    const status = await new Promise<number>((resolve) =>
      server.emit('request', req, {
        writeHead: (code: number) => ({ end: () => resolve(code) }),
      })
    );
    expect(status).toBe(403);
  });
});
