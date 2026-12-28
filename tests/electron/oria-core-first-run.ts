import { expect, type Page } from '@playwright/test';

export interface CompleteOriaCoreFirstRunOptions {
  /** 初始化后轮询 oriaCore.getStatus().state === 'ready'（打包/真实 gateway 拉起较慢）。 */
  waitReady?: boolean;
  deferred?: boolean;
  /** waitReady 的轮询上限（毫秒），默认 60_000；不动全局超时门禁。 */
  timeoutMs?: number;
  /** Confirm a fresh initialization before the installed renderer reloads. */
  onInitialized?: () => void;
}

/**
 * 走真实首启 IPC 完成 Oria Core 首次启动（fresh 模式）。
 *
 * 全新 userData 的 Oria Core 实例缺少 .oria-initialized.json 标记时：
 * 渲染端 OriaCoreInitializationGate 用首启 UI 替换整个应用壳，主进程 Oria Core
 * 服务的非被动调用一律抛 ORIA_CORE_INITIALIZATION_REQUIRED。
 * initialize({ mode: 'fresh' }) 走完导入事务后会自行拉起 gateway
 * （见 electron/app/agent-runtime-composition.ts），因此 waitReady 只需等
 * oriaCore.getStatus() 就绪。
 *
 * 首启 UI 只在挂载时读一次状态、不订阅变化（src/modules/oria-shell/
 * components/OriaCoreInitialization.tsx），外部调 initialize 后不会自动放行，
 * 所以成功后要 page.reload() 让门重新读取 initialized 并渲染应用壳。
 *
 * 初始化 IPC 仅授权主窗口（initialization-ipc.ts），page 必须是主窗口页面。
 */
export async function completeOriaCoreFirstRun(
  page: Page,
  options: CompleteOriaCoreFirstRunOptions = {}
): Promise<void> {
  const { waitReady = false, deferred = false, timeoutMs = 60_000 } = options;

  const outcome = await page
    .evaluate(async (deferImport) => {
      const authority = await window.electronAPI.oriaCore.getAuthority();
      if (authority === 'legacy-dev') return { ok: true, noop: true, legacy: true };
      if (authority !== 'oriaCore') throw new Error('Oria Core runtime authority unavailable');
      const api = window.electronAPI.oriaCoreInitialization;
      const status = await api.status();
      if (status.initialized) return { ok: true, noop: true };
      return {
        noop: false,
        ...(await api.initialize({ mode: 'fresh', ...(deferImport ? { deferred: true } : {}) })),
      };
    }, deferred)
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Oria Core 首启 IPC 调用失败：${message}`);
    });

  if ('legacy' in outcome && outcome.legacy) {
    if (waitReady) throw new Error('Expected a ready Oria Core gateway, got legacy-dev');
    return;
  }

  // The main renderer may already be running the same fresh initialization.
  const busy = !outcome.ok && 'code' in outcome && outcome.code === 'BUSY';
  if (busy) {
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.oriaCoreInitialization.status()), {
        timeout: timeoutMs,
        message: 'Waiting for the active Oria Core initialization to finish',
      })
      .toMatchObject({ initialized: true, busy: false });
  } else if (!outcome.ok) {
    throw new Error(
      `Oria Core 首启初始化失败：${outcome.error ?? 'initialize 返回 ok=false 且未给出 error'} ${JSON.stringify(outcome.diagnostic ?? null)}`
    );
  }

  if (!outcome.noop) {
    options.onInitialized?.();
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForFunction(
      () => {
        const api = (
          window as Window & {
            electronAPI?: { oriaCoreInitialization?: { status?: unknown } };
          }
        ).electronAPI;
        return typeof api?.oriaCoreInitialization?.status === 'function';
      },
      null,
      { timeout: 15_000 }
    );
  }

  if (waitReady || busy) {
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const status = await window.electronAPI.oriaCore.getStatus();
            if (status.state === 'invalid' && status.failure) {
              const { code, message } = status.failure;
              const reason = message.match(
                /\b(?:EACCES|ENOENT|EPERM|EINVAL|ETIMEDOUT|EADDRINUSE|ECONNREFUSED|EPIPE|ENOSPC|WinError \d+|[a-zA-Z]+Error)\b/u
              );
              return [status.state, code, reason?.[0]].filter(Boolean).join(' ');
            }
            return status.state;
          }),
        { timeout: timeoutMs, message: `Oria Core gateway 未在 ${timeoutMs}ms 内就绪` }
      )
      .toBe('ready');
  }
}

/** Profile selection for unsent drafts moved out of the workspace picker. */
export async function selectDraftProfile(page: Page, profile: string) {
  const composer = page.locator('[data-composer-input]');
  await expect(page.locator('[data-oria-core-workspace-trigger]')).toBeEnabled();
  await composer.fill('/profile ' + profile);
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  if (profile !== 'default')
    await expect(page.locator('[data-composer-context-chip]')).toContainText(profile);
}
