import type { ChildProcess } from 'node:child_process';

const TERM_GRACE_MS = 3_000;

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

export async function terminateCommandProcess(
  child: ChildProcess,
  closed: Promise<number | null>
): Promise<void> {
  const pid = child.pid;
  if (!pid) {
    await closed;
    return;
  }
  if (process.platform === 'win32') {
    child.kill();
    // A descendant of cmd.exe can inherit the output pipes and keep 'close'
    // pending even after the tracked child has exited.
    const releasePipes = () => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    if (child.exitCode !== null || child.signalCode !== null) releasePipes();
    else child.once('exit', releasePipes);
    await closed;
    return;
  }

  if (signalGroup(pid, 'SIGTERM')) {
    let timer: ReturnType<typeof setTimeout>;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, TERM_GRACE_MS);
    });
    try {
      await Promise.race([closed, grace]);
      // The shell can exit and close its pipes before a descendant exits.
      if (signalGroup(pid, 0)) {
        await grace;
        signalGroup(pid, 'SIGKILL');
      }
    } finally {
      clearTimeout(timer!);
    }
  }
  await closed;
}
