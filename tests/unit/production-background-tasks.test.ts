import { describe, it, expect } from 'vitest';
import {
  getProductionBackgroundTaskManager,
  getProductionBackgroundTaskOutput,
  killProductionBackgroundTask,
  listProductionBackgroundTasks,
} from '../../electron/core/composition/production-background-tasks';

describe('production background-task facade', () => {
  it('lists, reads output from, and kills a running task', async () => {
    let finish!: () => void;
    let killed = false;

    const launched = await getProductionBackgroundTaskManager().launch({
      label: 'facade daemon',
      waitMsBeforeAsync: 25,
      isDaemon: true,
      runner: async (handle) => {
        handle.appendLog('booting...\n');
        handle.setControls({
          kill: () => {
            killed = true;
          },
        });
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { exitCode: 0 };
      },
    });

    expect(launched.promoted).toBe(true);
    const taskId = launched.taskId;

    expect(listProductionBackgroundTasks()).toEqual(
      expect.arrayContaining([expect.objectContaining({ taskId, status: 'running' })])
    );
    expect(getProductionBackgroundTaskOutput(taskId)).toContain('booting...');

    const killResult = await killProductionBackgroundTask(taskId);
    expect(killed).toBe(true);
    expect(killResult.status).toBe('killed');
    expect(listProductionBackgroundTasks()).toEqual(
      expect.arrayContaining([expect.objectContaining({ taskId, status: 'killed' })])
    );

    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(() => getProductionBackgroundTaskOutput('missing-task')).toThrow(/not found/);
  });
});
