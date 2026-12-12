import { afterEach, expect, it, vi } from 'vitest';
import { mintGatewayHttpEndpoint } from '../../electron/modules/oria-engine/gateway-http';
import { OriaCoreShutdownError } from '../../electron/modules/oria-engine/shutdown-error';
import type { OriaCoreRuntimePaths } from '../../electron/modules/oria-engine/types';

const run = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}));

const paths = {
  pythonExecutable: 'python',
  sourceRoot: '/engine',
  workingDirectory: '/instance',
} as OriaCoreRuntimePaths;
const owner = { origin: 'http://localhost', instanceId: 'one' };
const request = (profile: string, signal = new AbortController().signal, target = owner) =>
  mintGatewayHttpEndpoint(paths, {}, target, profile, signal);

afterEach(() => run.mockReset());

it('keeps the transport cancellation identity without exposing helper stderr', async () => {
  const socket = new AbortController();
  run.mockImplementationOnce(() => {
    socket.abort();
    throw Object.assign(new Error('private helper failure'), { name: 'AbortError' });
  });
  await expect(request('scoped', socket.signal)).rejects.toBe(socket.signal.reason);
});

it('bounds concurrent grants per owner, drops queued requests on shutdown and never shares tickets', async () => {
  const finish: Array<(value: { stdout: string }) => void> = [];
  run.mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
  const cancellation = new AbortController();
  const batch = ['a', 'b', 'c'].map((profile) => request(profile));
  const closing = request('cancelled', cancellation.signal);
  const next = request('d');
  expect(run).toHaveBeenCalledTimes(3);
  const independent = request('a', undefined, { ...owner, instanceId: 'two' });
  expect(run).toHaveBeenCalledTimes(4);
  const reason = new OriaCoreShutdownError();
  cancellation.abort(reason);
  await expect(closing).rejects.toBe(reason);
  finish[0]({ stdout: '"ticketA"' });
  await batch[0];
  expect(run.mock.calls.map((call) => call[1].slice(-2))).toEqual([
    ['one', 'a'],
    ['one', 'b'],
    ['one', 'c'],
    ['two', 'a'],
    ['one', 'd'],
  ]);
  finish.slice(1).forEach((resolve, i) => resolve({ stdout: JSON.stringify('ticket' + i) }));
  const grants = await Promise.all([...batch, independent, next]);
  expect(new Set(grants.map((grant) => grant?.token)).size).toBe(5);
});

it('releases slots on failed identity checks without exposing output or granting fallback', async () => {
  run.mockRejectedValue(new Error('private diagnostic'));
  const results = await Promise.allSettled(Array.from({ length: 7 }, () => request('same')));
  expect(run).toHaveBeenCalledTimes(7);
  for (const result of results) {
    expect(result.status).toBe('rejected');
    if (result.status === 'rejected') {
      expect(result.reason.message).toBe('Could not authenticate the Oria Engine HTTP request');
    }
  }
  run.mockResolvedValue({ stdout: '"live"' });
  expect((await request('same'))?.token).toBe('live');
});
