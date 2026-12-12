import { describe, it, expect } from 'vitest';
import { AgentMailboxBus } from './agent-mailbox';
import { BackgroundTaskManager } from './background-task-manager';

describe('BackgroundTaskManager (Sync-to-Async promotion & reactive wakeup)', () => {
  it('returns synchronously when a fast task completes within waitMsBeforeAsync', async () => {
    const mgr = new BackgroundTaskManager();
    const res = await mgr.launch({
      label: 'quick git status',
      waitMsBeforeAsync: 500,
      runner: async (handle) => {
        handle.appendLog('On branch master\n');
        return { exitCode: 0 };
      },
    });

    expect(res.promoted).toBe(false);
    if (!res.promoted) {
      expect(res.status).toBe('completed');
      expect(res.exitCode).toBe(0);
      expect(res.output).toContain('On branch master');
    }
  });

  it('promotes slow tasks to background, supports manage_task, and wakes caller via AgentMailboxBus', async () => {
    const mailbox = new AgentMailboxBus();
    const mgr = new BackgroundTaskManager({ mailbox });
    const receivedInputs: string[] = [];
    let finishTask!: () => void;

    const launchRes = await mgr.launch({
      label: 'long build',
      waitMsBeforeAsync: 30,
      notifyAgentId: 'orchestrator',
      runner: async (handle) => {
        handle.appendLog('compiling...\n');
        handle.setControls({
          sendInput: (text) => {
            receivedInputs.push(text);
          },
        });
        await new Promise<void>((resolve) => {
          finishTask = resolve;
        });
        handle.appendLog('build succeeded!\n');
        return { exitCode: 0 };
      },
    });

    expect(launchRes.promoted).toBe(true);
    expect(launchRes.status).toBe('running');

    // manage_task: list, status, send_input
    const listOut = (await mgr.manage({ action: 'list' })) as { tasks: Array<{ taskId: string }> };
    expect(listOut.tasks.some((t) => t.taskId === launchRes.taskId)).toBe(true);

    const statusOut = (await mgr.manage({ action: 'status', taskId: launchRes.taskId })) as {
      recentLog: string;
    };
    expect(statusOut.recentLog).toContain('compiling...');

    await mgr.manage({ action: 'send_input', taskId: launchRes.taskId, input: 'y\n' });
    expect(receivedInputs).toEqual(['y\n']);

    // Finish background task -> should reactively wake orchestrator mailbox
    const wakePromise = mailbox.waitForMessage('orchestrator', { timeoutMs: 2000 });
    finishTask();
    const msg = await wakePromise;
    expect(msg?.priority).toBe('high');
    expect(msg?.content).toContain('build succeeded!');
  });

  it('kills running daemon tasks cleanly via manage_task(kill)', async () => {
    const mgr = new BackgroundTaskManager();
    let killedFlag = false;
    const launched = await mgr.launch({
      label: 'dev server',
      waitMsBeforeAsync: 25,
      isDaemon: true,
      runner: async (handle) => {
        handle.setControls({
          kill: () => {
            killedFlag = true;
          },
        });
        await new Promise((r) => setTimeout(r, 5000));
        return { exitCode: 0 };
      },
    });

    expect(launched.promoted).toBe(true);
    const killOut = (await mgr.manage({ action: 'kill', taskId: launched.taskId })) as {
      status: string;
    };
    expect(killedFlag).toBe(true);
    expect(killOut.status).toBe('killed');
  });
});
