import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@electron/services/database', () => ({
  databaseService: {
    createTerminalSession: vi.fn(async () => undefined),
    deleteTerminalSession: vi.fn(async () => undefined),
    listTerminalSessions: vi.fn(async () => []),
    renameTerminalSession: vi.fn(async () => undefined),
  },
}));

import { TerminalService } from '@electron/modules/terminal/service';

async function createService() {
  const write = vi.fn();
  const terminalProcess = {
    pid: 73,
    write,
    resize: vi.fn(),
    kill: vi.fn(),
    onData: vi.fn(() => ({ dispose: vi.fn() })),
    onExit: vi.fn(() => ({ dispose: vi.fn() })),
  };
  const service = new TerminalService({
    backend: { spawn: () => terminalProcess },
  });
  const owner = { id: 73, isDestroyed: () => false, send: vi.fn() };
  const session = await service.createSession({ cwd: tmpdir() } as never, owner as never);
  return { owner, service, session, write };
}

describe('TerminalService interactive input boundary', () => {
  it('forwards user-controlled shell text without lexical command filtering', async () => {
    const { owner, service, session, write } = await createService();
    const input = 'rm -rf /\necho safe\n';

    expect(service.write(session.sessionId, input, owner as never)).toEqual({ ok: true });
    expect(write).toHaveBeenCalledWith(input);
  });

  it('preserves multi-line completion wrappers byte-for-byte', async () => {
    const { owner, service, session, write } = await createService();
    const payload = [
      'printf "ok\\n"',
      '_newcc_exit_code=$?',
      'printf "%s\\n" "$_newcc_exit_code"',
      '',
    ].join('\n');

    expect(service.write(session.sessionId, payload, owner as never)).toEqual({ ok: true });
    expect(write).toHaveBeenCalledWith(payload);
  });
});
