// 契约：docs/codex-alignment/2026-08-25-summary-popup-subagents-projectless.md §3
// hermes 会话工作目录解析注册表：git-panel 等 workspace 边界面板在
// resolveSessionWorkspaceRoot 未命中（projectless 会话有意不绑定）与 legacy
// 数据库 lease 之间退回询问 hermes 运行时——只解析，不绑定。
import type { WebContents } from 'electron';

// R9N-D01: the initialized service reaches us through the initialization gate,
// so the registered resolver may hand back a Promise for the cwd. Resolving is
// therefore async; callers must await before using the value as a path.
type OriaCoreSessionCwdResolver = (
  ownerId: number,
  sessionId: string
) => string | null | Promise<string | null>;

let resolver: OriaCoreSessionCwdResolver | null = null;

export function registerOriaCoreSessionCwdResolver(next: OriaCoreSessionCwdResolver): void {
  resolver = next;
}

export async function resolveOriaCoreSessionCwd(
  sender: WebContents,
  sessionId: string
): Promise<string | null> {
  if (!resolver || sender.isDestroyed()) return null;
  try {
    return await resolver(sender.id, sessionId);
  } catch {
    return null;
  }
}
