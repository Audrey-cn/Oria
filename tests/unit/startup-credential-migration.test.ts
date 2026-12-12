import { afterEach, describe, expect, it, vi } from 'vitest';
import { runStartupCredentialMigration } from '../../electron/app/startup-credential-migration';

describe('启动凭据迁移', () => {
  afterEach(() => vi.useRealTimers());
  it('超时关闭所有权且不执行同步，迟到完成也不补做', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const failClosed = vi.fn();
    const log = vi.fn();
    const sync = vi.fn();
    const result = runStartupCredentialMigration({
      migrate: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      failClosed,
      log,
      timeoutMs: 100,
    }).then((status) => {
      if (status === 'succeeded') sync();
      return status;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBe('timed-out');
    expect(failClosed).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledOnce();
    finish();
    await vi.runAllTimersAsync();
    expect(sync).not.toHaveBeenCalled();
  });
  it('拒绝转为失败结果且不记录异常内容', async () => {
    const failClosed = vi.fn();
    const log = vi.fn();
    expect(
      await runStartupCredentialMigration({
        migrate: async () => {
          throw new Error('不可输出的异常内容');
        },
        failClosed,
        log,
      })
    ).toBe('failed');
    expect(failClosed).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain('不可输出的异常内容');
  });
  it('成功允许后续同步并清理计时器', async () => {
    vi.useFakeTimers();
    const failClosed = vi.fn();
    const log = vi.fn();
    expect(await runStartupCredentialMigration({ migrate: async () => {}, failClosed, log })).toBe(
      'succeeded'
    );
    expect(failClosed).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
