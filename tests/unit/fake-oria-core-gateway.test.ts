import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

interface RpcFrame {
  id?: number;
  method?: string;
  params?: {
    type?: string;
    session_id?: string;
    payload?: Record<string, unknown>;
  };
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

const children = new Set<ReturnType<typeof spawn>>();
const tempDirs = new Set<string>();

afterEach(async () => {
  for (const child of children) child.kill();
  children.clear();
  await Promise.all(
    [...tempDirs].map((directory) => rm(directory, { recursive: true, force: true }))
  );
  tempDirs.clear();
});

async function launchFixture(env: NodeJS.ProcessEnv = {}) {
  const fixturePath = path.resolve('tests/fixtures/oria-core/fake-tui-gateway.mjs');
  const child = spawn(process.execPath, [fixturePath], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.add(child);
  const frames: RpcFrame[] = [];
  const waiters = new Map<number, (frame: RpcFrame) => void>();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const frame = JSON.parse(line) as RpcFrame;
    frames.push(frame);
    if (frame.id !== undefined) {
      waiters.get(frame.id)?.(frame);
      waiters.delete(frame.id);
    }
  });
  await expect.poll(() => frames.some((frame) => frame.method === 'event')).toBe(true);

  let nextId = 1;
  return {
    child,
    frames,
    request(method: string, params: Record<string, unknown>) {
      const id = nextId++;
      const result = new Promise<RpcFrame>((resolve) => waiters.set(id, resolve));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return result;
    },
    event(type: string, requestId?: string) {
      return frames.find(
        (frame) =>
          frame.method === 'event' &&
          frame.params?.type === type &&
          (requestId === undefined || frame.params.payload?.request_id === requestId)
      );
    },
  };
}

describe('fake Hermes Gateway session contract', () => {
  it('keeps the session model isolated and rejects an unconfigured choice', async () => {
    const fixture = await launchFixture();
    const created = await fixture.request('session.create', {
      workspace_kind: 'projectless',
      profile: 'work',
    });
    const owner = { session_id: created.result?.session_id, profile: 'work' };
    const selection = { ...owner, provider: 'fixture', model: 'default', scope: 'session' };
    await expect(fixture.request('model.options', owner)).resolves.toMatchObject({
      result: { session_current: null },
    });
    await expect(
      fixture.request('model.set', { ...selection, profile: 'other' })
    ).resolves.toMatchObject({ error: { code: 4007 } });
    await expect(fixture.request('model.set', selection)).resolves.toMatchObject({
      result: { provider: 'fixture', model: 'default', scope: 'session', deferred: false },
    });
    await expect(
      fixture.request('model.set', { ...selection, model: 'not-in-catalog' })
    ).resolves.toMatchObject({ error: { code: 4018 } });
    await expect(
      fixture.request('model.options', { ...owner, profile: 'other' })
    ).resolves.toMatchObject({ error: { code: 4007 } });
    await expect(fixture.request('model.options', owner)).resolves.toMatchObject({
      result: { session_current: { provider: 'fixture', model: 'default' } },
    });
  });

  it('applies profile edits to the selected profile only', async () => {
    const fixture = await launchFixture({ FAKE_ORIA_CORE_MODE: 'agents-and-channels' });
    const before = await fixture.request('profiles.describe', { name: 'research' });
    expect(before.result?.name).toBe('research');
    await expect(
      fixture.request('profiles.configure', { name: 'missing', soul: 'ignored' })
    ).resolves.toMatchObject({ error: { code: 4004 } });
    await expect(
      fixture.request('profiles.configure', { name: 'work', soul: 'Writer', description: 'Drafts' })
    ).resolves.toMatchObject({ result: { ok: true, applied: { description: true, soul: true } } });
    await expect(fixture.request('profiles.describe', { name: 'work' })).resolves.toMatchObject({
      result: { name: 'work', soul: 'Writer', description: 'Drafts' },
    });
    expect((await fixture.request('profiles.describe', { name: 'research' })).result).toEqual(
      before.result
    );
  });

  it('acknowledges the requested policy and preserves the last valid mode on a mismatch', async () => {
    const fixture = await launchFixture();
    const created = await fixture.request('session.create', { workspace_kind: 'projectless' });
    const session_id = created.result?.session_id;
    for (const policy of ['trusted', 'full-auto']) {
      await expect(
        fixture.request('session.mode.set', {
          session_id,
          mode_id: 'dont_ask',
          execution_policy: policy,
        })
      ).resolves.toMatchObject({
        result: { current_mode_id: 'dont_ask', execution_policy: policy },
      });
    }
    await expect(
      fixture.request('session.mode.set', {
        session_id,
        mode_id: 'default',
        execution_policy: 'trusted',
      })
    ).resolves.toMatchObject({ error: { code: 4004 } });
    await expect(fixture.request('session.mode.get', { session_id })).resolves.toMatchObject({
      result: { current_mode_id: 'dont_ask', execution_policy: 'full-auto' },
    });
    await expect(
      fixture.request('session.mode.set', { session_id, mode_id: 'default' })
    ).resolves.toMatchObject({
      result: { current_mode_id: 'default', execution_policy: 'strict' },
    });
  });

  it('treats an omitted queue profile as default while keeping named queues isolated', async () => {
    const fixture = await launchFixture();
    for (const profile of [undefined, 'research']) {
      const created = await fixture.request('session.create', {
        workspace_kind: 'projectless',
        profile,
      });
      const session_id = created.result?.session_id;
      await expect(
        fixture.request('session.queue.list', { session_id, profile: profile ?? 'default' })
      ).resolves.toMatchObject({ result: { queue: { items: [] } } });
      await expect(
        fixture.request('session.queue.list', {
          session_id,
          profile: profile ? 'default' : 'research',
        })
      ).resolves.toMatchObject({ error: { code: 4404 } });
    }
  });

  it('does not persist a provisional create before the first prompt', async () => {
    const fixture = await launchFixture();
    const created = await fixture.request('session.create', {
      workspace_kind: 'projectless',
      title: 'Uncommitted fixture',
    });

    expect(created.result?.session_id).toEqual(expect.any(String));
    await expect(fixture.request('session.list', {})).resolves.toMatchObject({
      result: { sessions: [] },
    });
  });

  it('records backend-only managed work and outputs paths for projectless sessions', async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'new-cc-fake-managed-scope-'));
    tempDirs.add(temp);
    const statePath = path.join(temp, 'state.json');
    const fixture = await launchFixture({ FAKE_ORIA_CORE_STATE_PATH: statePath });

    const created = await fixture.request('session.create', {
      workspace_kind: 'projectless',
      title: 'Managed fixture',
    });
    expect(created.result).toMatchObject({
      cwd: null,
      info: { cwd: expect.stringMatching(/\/work$/) },
    });

    const state = JSON.parse(await readFile(statePath, 'utf8')) as {
      managedProjectlessWorkspaces: Array<{
        storedSessionId: string;
        work: string;
        outputs: string;
      }>;
    };
    const managed = state.managedProjectlessWorkspaces.find(
      (entry) => entry.storedSessionId === created.result?.stored_session_id
    );
    expect(managed).toMatchObject({
      work: expect.stringMatching(/\/work$/),
      outputs: expect.stringMatching(/\/outputs$/),
    });
    await expect(access(managed!.work)).resolves.toBeUndefined();
    await expect(access(managed!.outputs)).resolves.toBeUndefined();
  });

  it('branches durable history while preserving projectless identity and managed output scope', async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'new-cc-fake-branch-scope-'));
    tempDirs.add(temp);
    const statePath = path.join(temp, 'state.json');
    const fixture = await launchFixture({
      FAKE_ORIA_CORE_MODE: 'agents-and-channels',
      FAKE_ORIA_CORE_STATE_PATH: statePath,
    });
    const parent = await fixture.request('session.create', {
      workspace_kind: 'projectless',
      profile: 'work',
      title: 'Branch source',
    });
    await fixture.request('prompt.submit', {
      session_id: parent.result?.session_id,
      text: 'Inherited conversation',
    });

    const branch = await fixture.request('session.branch', {
      session_id: parent.result?.session_id,
    });

    expect(branch.result).toMatchObject({
      parent: parent.result?.stored_session_id,
      workspace_kind: 'projectless',
      project_id: null,
      cwd: null,
      info: { profile_name: 'work', cwd: expect.stringMatching(/\/work$/) },
    });
    const history = await fixture.request('session.history', {
      session_id: branch.result?.session_id,
    });
    expect(history.result?.messages).toEqual(
      expect.arrayContaining([{ row_id: 1, role: 'user', content: 'Inherited conversation' }])
    );
    const state = JSON.parse(await readFile(statePath, 'utf8')) as {
      sessions: Array<Record<string, unknown>>;
      managedProjectlessWorkspaces: Array<{
        storedSessionId: string;
        work: string;
        outputs: string;
      }>;
    };
    const parentManaged = state.managedProjectlessWorkspaces.find(
      (entry) => entry.storedSessionId === parent.result?.stored_session_id
    );
    const branchManaged = state.managedProjectlessWorkspaces.find(
      (entry) => entry.storedSessionId === branch.result?.stored_session_id
    );
    expect(branchManaged).toMatchObject({
      work: parentManaged?.work,
      outputs: parentManaged?.outputs,
    });
    expect(state.sessions).toHaveLength(2);
  });

  it('atomically discards a durable branch by live id across fixture relaunch', async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'new-cc-fake-branch-discard-'));
    tempDirs.add(temp);
    const statePath = path.join(temp, 'state.json');
    const fixture = await launchFixture({
      FAKE_ORIA_CORE_MODE: 'agents-and-channels',
      FAKE_ORIA_CORE_STATE_PATH: statePath,
    });
    const parent = await fixture.request('session.create', {
      workspace_kind: 'projectless',
      profile: 'work',
      title: 'Discard source',
    });
    await fixture.request('prompt.submit', {
      session_id: parent.result?.session_id,
      text: 'Inherited conversation',
    });
    const branch = await fixture.request('session.branch', {
      session_id: parent.result?.session_id,
    });

    await expect(
      fixture.request('session.branch.discard', { session_id: branch.result?.session_id })
    ).resolves.toMatchObject({
      result: { discarded: true, session_id: branch.result?.session_id },
    });
    await expect(fixture.request('session.list', { profile: 'work' })).resolves.toMatchObject({
      result: {
        sessions: [expect.objectContaining({ session_id: parent.result?.stored_session_id })],
      },
    });

    fixture.child.kill();
    children.delete(fixture.child);
    await new Promise<void>((resolve) => fixture.child.once('exit', () => resolve()));
    const relaunched = await launchFixture({
      FAKE_ORIA_CORE_MODE: 'agents-and-channels',
      FAKE_ORIA_CORE_STATE_PATH: statePath,
    });
    const listed = await relaunched.request('session.list', { profile: 'work' });
    expect(listed.result?.sessions).toEqual([
      expect.objectContaining({ session_id: parent.result?.stored_session_id }),
    ]);
    const persisted = JSON.parse(await readFile(statePath, 'utf8')) as {
      sessions: Array<{ session_id: string }>;
      managedProjectlessWorkspaces: Array<{ storedSessionId: string }>;
    };
    expect(
      persisted.sessions.some((row) => row.session_id === branch.result?.stored_session_id)
    ).toBe(false);
    expect(
      persisted.managedProjectlessWorkspaces.some(
        (entry) => entry.storedSessionId === branch.result?.stored_session_id
      )
    ).toBe(false);
  });

  it('publishes authoritative project and projectless workspace contracts', async () => {
    const fixture = await launchFixture();
    const project = await fixture.request('session.create', {
      workspace_kind: 'project',
      project_id: process.cwd(),
      cwd: process.cwd(),
      title: 'Project fixture',
    });
    await fixture.request('prompt.submit', {
      session_id: project.result?.session_id,
      text: 'persist fixture',
    });
    await fixture.request('session.close', { session_id: project.result?.session_id });
    const projectless = await fixture.request('session.create', {
      workspace_kind: 'projectless',
      title: 'Projectless fixture',
    });
    await fixture.request('prompt.submit', {
      session_id: projectless.result?.session_id,
      text: 'persist fixture',
    });
    await fixture.request('session.close', { session_id: projectless.result?.session_id });

    const listed = await fixture.request('session.list', {});
    const sessions = listed.result?.sessions as Array<Record<string, unknown>>;
    expect(sessions).toHaveLength(2);
    expect(project.result).toMatchObject({ workspace_kind: 'project', cwd: process.cwd() });
    expect(projectless.result).toMatchObject({ workspace_kind: 'projectless', cwd: null });
    expect(sessions.find((session) => session.title === 'Project fixture')).toMatchObject({
      workspace_kind: 'project',
      cwd: process.cwd(),
    });
    expect(sessions.find((session) => session.title === 'Projectless fixture')).toMatchObject({
      workspace_kind: 'projectless',
      cwd: null,
    });

    const resumed = await fixture.request('session.resume', {
      session_id: project.result?.stored_session_id,
      omit_messages: true,
      source: 'desktop',
    });
    expect(resumed.result).toMatchObject({
      workspace_kind: 'project',
      cwd: process.cwd(),
      info: { cwd: process.cwd() },
    });

    const resumedProjectless = await fixture.request('session.resume', {
      session_id: projectless.result?.stored_session_id,
      omit_messages: true,
      source: 'desktop',
    });
    expect(resumedProjectless.result).toMatchObject({
      workspace_kind: 'projectless',
      cwd: null,
      info: { cwd: expect.any(String) },
    });
  });

  it('retains workspace kind when continuing a semantic archive', async () => {
    const fixture = await launchFixture();
    const project = await fixture.request('session.create', {
      workspace_kind: 'project',
      project_id: process.cwd(),
      cwd: process.cwd(),
      title: 'Project archive source',
    });
    await fixture.request('prompt.submit', {
      session_id: project.result?.session_id,
      text: 'persist project source',
    });
    const projectless = await fixture.request('session.create', {
      workspace_kind: 'projectless',
      title: 'Projectless archive source',
    });
    await fixture.request('prompt.submit', {
      session_id: projectless.result?.session_id,
      text: 'persist projectless source',
    });

    const projectPreviewResponse = await fixture.request('session.semantic_archive.create', {
      session_id: project.result?.stored_session_id,
    });
    const projectPreview = projectPreviewResponse.result?.preview as Record<string, unknown>;
    await fixture.request('session.semantic_archive.commit', {
      preview_token: projectPreview.preview_token,
    });
    const projectlessPreviewResponse = await fixture.request('session.semantic_archive.create', {
      session_id: projectless.result?.stored_session_id,
    });
    const projectlessPreview = projectlessPreviewResponse.result?.preview as Record<
      string,
      unknown
    >;
    await fixture.request('session.semantic_archive.commit', {
      preview_token: projectlessPreview.preview_token,
    });

    const projectContinuation = await fixture.request('session.semantic_archive.continue', {
      session_id: project.result?.stored_session_id,
    });
    const projectlessContinuation = await fixture.request('session.semantic_archive.continue', {
      session_id: projectless.result?.stored_session_id,
    });

    const listed = await fixture.request('session.list', {});
    const sessions = listed.result?.sessions as Array<Record<string, unknown>>;
    expect(
      sessions.find(
        (session) => session.session_id === projectContinuation.result?.stored_session_id
      )
    ).toMatchObject({ cwd: process.cwd() });
    expect(
      sessions.find(
        (session) => session.session_id === projectlessContinuation.result?.stored_session_id
      )
    ).toMatchObject({ cwd: null });
  });

  it('emits the independent preview target and each background presentation cue', async () => {
    const fixture = await launchFixture();
    const active = await fixture.request('session.create', {
      workspace_kind: 'project',
      project_id: process.cwd(),
      cwd: process.cwd(),
      title: 'Desktop surface fixture',
    });
    const background = await fixture.request('session.create', {
      workspace_kind: 'project',
      project_id: process.cwd(),
      cwd: process.cwd(),
      title: 'Desktop surface background fixture',
    });
    const activeSessionId = active.result?.session_id;
    const backgroundSessionId = background.result?.session_id;

    await fixture.request('prompt.submit', {
      session_id: activeSessionId,
      text: '[desktop-surface] preview-file',
    });
    await expect
      .poll(
        () =>
          fixture.frames.find(
            (frame) =>
              frame.method === 'event' &&
              frame.params?.type === 'preview.open' &&
              frame.params.session_id === activeSessionId
          )?.params?.payload?.url
      )
      .toBe('./fixture-agent-preview.md');

    const cases = [
      ['[desktop-surface] background preview https://preview.test', 'preview.open'],
      ['[desktop-surface] background pane files', 'pane.reveal'],
      ['[desktop-surface] background pane review', 'pane.reveal'],
      ['[desktop-surface] background pane terminal', 'pane.reveal'],
      ['[desktop-surface] background pane chat', 'pane.reveal'],
      ['[desktop-surface] background pane sessions', 'pane.reveal'],
      ['[desktop-surface] background agent-output', 'agent.terminal.output'],
      ['[desktop-surface] background terminal-close', 'terminal.close'],
      ['[desktop-surface] background reaction', 'message.reaction'],
    ] as const;
    for (const [cue, type] of cases) {
      const priorCount = fixture.frames.filter(
        (frame) => frame.method === 'event' && frame.params?.type === type
      ).length;
      await fixture.request('prompt.submit', { session_id: activeSessionId, text: cue });
      await expect
        .poll(
          () =>
            fixture.frames.filter(
              (frame) => frame.method === 'event' && frame.params?.type === type
            ).length
        )
        .toBe(priorCount + 1);
      const emitted = fixture.frames
        .filter((frame) => frame.method === 'event' && frame.params?.type === type)
        .at(-1);
      expect(emitted?.params?.session_id).toBe(backgroundSessionId);
    }
  });

  it('rejects unknown live sessions and unknown RPC methods', async () => {
    const fixture = await launchFixture();

    await expect(
      fixture.request('session.activate', { session_id: 'missing-live' })
    ).resolves.toMatchObject({ error: { code: 4007 } });
    await expect(
      fixture.request('session.close', { session_id: 'missing-live' })
    ).resolves.toMatchObject({ error: { code: 4007 } });
    await expect(fixture.request('session.not-real', {})).resolves.toMatchObject({
      error: { code: -32601 },
    });

    const created = await fixture.request('session.create', {
      workspace_kind: 'project',
      project_id: process.cwd(),
      cwd: process.cwd(),
      title: 'Fixture contract',
    });
    const liveId = created.result?.session_id;
    expect(liveId).toEqual(expect.any(String));
    await expect(
      fixture.request('session.activate', { session_id: liveId })
    ).resolves.toMatchObject({ result: { ok: true } });
    await expect(fixture.request('session.close', { session_id: liveId })).resolves.toMatchObject({
      result: { ok: true },
    });
    await expect(fixture.request('session.close', { session_id: liveId })).resolves.toMatchObject({
      error: { code: 4007 },
    });
  });

  it('requires one matching desktop read response and records request, response, and expiry', async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'new-cc-fake-gateway-'));
    tempDirs.add(temp);
    const markerPath = path.join(temp, 'desktop-reads.jsonl');
    const fixture = await launchFixture({ NEW_CC_ORIA_CORE_FIXTURE_MARKER_PATH: markerPath });
    const created = await fixture.request('session.create', {
      workspace_kind: 'project',
      project_id: process.cwd(),
      cwd: process.cwd(),
      title: 'Desktop surface fixture',
    });
    const sessionId = created.result?.session_id;
    expect(sessionId).toEqual(expect.any(String));

    await fixture.request('prompt.submit', {
      session_id: sessionId,
      text: '[desktop-surface] terminal-read',
    });
    await expect
      .poll(() => fixture.event('terminal.read.request', 'terminal-active')?.params?.session_id)
      .toBe(sessionId);
    await expect(
      fixture.request('terminal.read.respond', {
        request_id: 'terminal-active',
        text: '{"text":"terminal evidence"}',
      })
    ).resolves.toMatchObject({ result: { ok: true } });
    await expect(
      fixture.request('terminal.read.respond', {
        request_id: 'terminal-active',
        text: 'duplicate',
      })
    ).resolves.toMatchObject({ error: { code: 4009 } });
    await expect(
      fixture.request('preview.read.respond', { request_id: 'missing', text: '' })
    ).resolves.toMatchObject({ error: { code: 4009 } });

    await fixture.request('prompt.submit', {
      session_id: sessionId,
      text: '[desktop-surface] explicit-expiry',
    });
    await expect
      .poll(() => fixture.event('preview.read.expire', 'preview-expired')?.params?.session_id)
      .toBe(sessionId);
    await expect(
      fixture.request('preview.read.respond', { request_id: 'preview-expired', text: 'late' })
    ).resolves.toMatchObject({ error: { code: 4009 } });

    await expect
      .poll(async () => (await readFile(markerPath, 'utf8')).trim().split('\n').length)
      .toBeGreaterThanOrEqual(6);
    const marker = (await readFile(markerPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(marker).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          phase: 'request',
          kind: 'terminal',
          requestId: 'terminal-active',
          sessionId,
        }),
        expect.objectContaining({
          phase: 'response',
          kind: 'terminal',
          requestId: 'terminal-active',
          sessionId,
        }),
        expect.objectContaining({
          phase: 'rejection',
          code: 4009,
          requestId: 'terminal-active',
        }),
        expect.objectContaining({
          phase: 'expiry',
          kind: 'preview',
          requestId: 'preview-expired',
          sessionId,
        }),
      ])
    );
  });

  it('does not create lifecycle evidence unless the marker environment is explicit', async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'new-cc-fake-gateway-no-marker-'));
    tempDirs.add(temp);
    const markerPath = path.join(temp, 'must-not-exist.jsonl');
    const fixture = await launchFixture();
    const created = await fixture.request('session.create', {
      workspace_kind: 'project',
      project_id: process.cwd(),
      cwd: process.cwd(),
      title: 'No marker fixture',
    });
    await fixture.request('prompt.submit', {
      session_id: created.result?.session_id,
      text: '[desktop-surface] terminal-read',
    });
    await expect.poll(() => fixture.event('terminal.read.request')).toBeTruthy();
    await expect(readFile(markerPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
