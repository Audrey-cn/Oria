export const STARTUP_CREDENTIAL_MIGRATION_TIMEOUT_MS = 15_000;

export type StartupCredentialMigrationResult = 'succeeded' | 'failed' | 'timed-out';

/** 超时不取消底层迁移；调用方必须停止本次启动的后续配置写入和初始化。 */
export async function runStartupCredentialMigration(input: {
  migrate: () => Promise<void>;
  failClosed: () => void;
  log: (message: string) => void;
  timeoutMs?: number;
}): Promise<StartupCredentialMigrationResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      Promise.resolve()
        .then(input.migrate)
        .then(
          () => 'succeeded' as const,
          () => 'failed' as const
        ),
      new Promise<'timed-out'>((resolve) => {
        timer = setTimeout(
          () => resolve('timed-out'),
          input.timeoutMs ?? STARTUP_CREDENTIAL_MIGRATION_TIMEOUT_MS
        );
      }),
    ]);
    if (result !== 'succeeded') {
      input.failClosed();
      // 不记录异常对象：底层异常可能携带凭据或凭据引用。
      input.log(
        result === 'timed-out'
          ? '[MCP] 启动凭据迁移超时；本次启动停止配置同步及运行时恢复，下次启动重试。'
          : '[MCP] 启动凭据迁移失败；已关闭受信任所有权，继续启动。'
      );
    }
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
