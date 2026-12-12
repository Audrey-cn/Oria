import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  listOriaCoreSidecarPids,
  persistSidecarOwnership,
  reapPersistedSidecars,
  reapOriaCoreSidecarPids,
  recordOriaCoreSidecarPid,
  releaseOriaCoreSidecarPid,
  type SidecarOwnership,
} from '../../electron/modules/oria-engine/sidecar-pids';

// PIDs here are above Linux's default pid_max on purpose: even if a mock
// failed to apply, signalling them can only ever produce ESRCH.
const FAKE_PID_A = 41234567;
const FAKE_PID_B = 41234568;

describe('recorded sidecar PID reap (R13-D01 F3)', () => {
  afterEach(() => {
    releaseOriaCoreSidecarPid(FAKE_PID_A);
    releaseOriaCoreSidecarPid(FAKE_PID_B);
    vi.restoreAllMocks();
  });

  it('records, releases and ignores unusable pids', () => {
    recordOriaCoreSidecarPid(FAKE_PID_A);
    recordOriaCoreSidecarPid(0);
    recordOriaCoreSidecarPid(-5);
    recordOriaCoreSidecarPid(process.pid);
    expect(listOriaCoreSidecarPids()).toEqual([FAKE_PID_A]);
    releaseOriaCoreSidecarPid(FAKE_PID_A);
    expect(listOriaCoreSidecarPids()).toEqual([]);
  });

  it('SIGTERMs every recorded pid, then SIGKILLs the survivors after the grace', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    recordOriaCoreSidecarPid(FAKE_PID_A);
    recordOriaCoreSidecarPid(FAKE_PID_B);

    await reapOriaCoreSidecarPids({ graceMs: 5 });

    expect(killSpy.mock.calls).toEqual([
      [FAKE_PID_A, 'SIGTERM'],
      [FAKE_PID_B, 'SIGTERM'],
      [FAKE_PID_A, 'SIGKILL'],
      [FAKE_PID_B, 'SIGKILL'],
    ]);
    // A finished reap leaves nothing behind for the next one.
    expect(listOriaCoreSidecarPids()).toEqual([]);
  });

  it('only signals recorded pids and drops ones that are already gone', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === FAKE_PID_B) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
      return true;
    });
    recordOriaCoreSidecarPid(FAKE_PID_A);
    recordOriaCoreSidecarPid(FAKE_PID_B);

    await reapOriaCoreSidecarPids({ graceMs: 5 });

    expect(killSpy.mock.calls).toEqual([
      [FAKE_PID_A, 'SIGTERM'],
      [FAKE_PID_B, 'SIGTERM'],
      [FAKE_PID_A, 'SIGKILL'],
    ]);
    expect(listOriaCoreSidecarPids()).toEqual([]);
  });

  it('is a no-op with an empty registry', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    await reapOriaCoreSidecarPids({ graceMs: 5 });
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('does not SIGKILL a pid that was released during the grace (avoid reuse)', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    recordOriaCoreSidecarPid(FAKE_PID_A);
    recordOriaCoreSidecarPid(FAKE_PID_B);

    const reaping = reapOriaCoreSidecarPids({ graceMs: 30 });
    // SIGTERM is sent synchronously; the child's exit path releases A before
    // the grace elapses, so the final SIGKILL must not hit a recycled A.
    expect(killSpy.mock.calls).toEqual([
      [FAKE_PID_A, 'SIGTERM'],
      [FAKE_PID_B, 'SIGTERM'],
    ]);
    releaseOriaCoreSidecarPid(FAKE_PID_A);
    await reaping;

    expect(killSpy.mock.calls).toEqual([
      [FAKE_PID_A, 'SIGTERM'],
      [FAKE_PID_B, 'SIGTERM'],
      [FAKE_PID_B, 'SIGKILL'],
    ]);
    expect(listOriaCoreSidecarPids()).toEqual([]);
  });
});

it('quarantines invalid records and retains records the owner probe could not reap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oria-sidecar-pids-'));
  try {
    const keep = { pid: FAKE_PID_A, startMarker: '31', parentPid: 23, parentStartMarker: '17' };
    const remove = { pid: FAKE_PID_B, startMarker: '32' };
    await persistSidecarOwnership(dir, keep);
    await persistSidecarOwnership(dir, remove);
    await writeFile(join(dir, 'broken.json'), '{unclosed');
    const reap = vi.fn(async (entry: SidecarOwnership) => entry.pid === FAKE_PID_B);
    await reapPersistedSidecars(dir, reap, new AbortController().signal);
    expect(reap.mock.calls.map(([entry]) => entry)).toEqual(expect.arrayContaining([keep, remove]));
    const files = await readdir(dir);
    expect(files).toHaveLength(2);
    expect(await readFile(join(dir, 'broken.json.corrupt'), 'utf8')).toBe('{unclosed');
    expect(
      JSON.parse(
        await readFile(
          join(
            dir,
            files.find((file) => file.endsWith('.json'))!
          ),
          'utf8'
        )
      )
    ).toEqual(keep);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
