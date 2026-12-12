// @vitest-environment node
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { openSshTransport } from '../../electron/modules/ssh/connection';

it('routes adjacent SSH probe and listing replies in order and drops queued writes on disconnect', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
  });
  const write = vi.spyOn(child.stdin, 'write');
  const sent = () => write.mock.calls.map(([chunk]) => String(chunk));
  let marker = '';
  const spawnFixture = vi.fn((_file: string, args: string[]) => {
    const token = args.at(-1)?.match(/newcc-ssh-[a-f0-9]{32}/)?.[0];
    if (!token) throw new Error('Missing workspace handshake marker');
    marker = token;
    queueMicrotask(() => child.stdout.write(`${marker}\n/work\n${marker}-end\n`));
    return child;
  });
  const transport = await openSshTransport(
    {
      host: 'fixture.invalid',
      port: 22,
      username: 'test',
      authMethod: 'agent',
      remoteDirectory: '/work',
    },
    { spawn: spawnFixture as unknown as typeof spawn }
  );
  const pipe = process.platform === 'win32' ? 'overlapped' : 'pipe';
  expect(spawnFixture).toHaveBeenCalledWith(
    'ssh',
    expect.any(Array),
    expect.objectContaining({ stdio: [pipe, pipe, pipe], shell: false })
  );

  const probe = transport.runWorkspaceCommand(':');
  const listing = transport.listWorkspace();
  const queued = transport.createWorkspaceText('unsent.txt', 'must not be sent');
  const results = Promise.allSettled([probe, listing, queued]);
  expect(sent()).toEqual(['run:3a\n']);

  // A partial response must not release the next request on this untagged stream.
  child.stdout.write('/[0,"exited",""]\0');
  await setImmediate();
  expect(sent()).toEqual(['run:3a\n']);
  child.stdout.write(`${marker}-listed\0`);
  await expect(probe).resolves.toEqual({ exitCode: 0, outcome: 'exited', output: '' });
  expect(sent()).toEqual(['run:3a\n', 'list\n']);

  // Disconnect after the listing frame completes but before the next dispatch.
  child.stdout.write(`/.hidden\0/report.txt\0${marker}-listed\0`);
  const closing = transport.close();
  child.emit('close', 0);
  await closing;
  await results;
  await expect(listing).resolves.toEqual({
    directory: '/work',
    entries: ['.hidden', 'report.txt'],
    truncated: false,
  });
  await expect(queued).rejects.toThrow('SSH work directory is unavailable.');
  expect(sent()).toEqual(['run:3a\n', 'list\n']);
});
