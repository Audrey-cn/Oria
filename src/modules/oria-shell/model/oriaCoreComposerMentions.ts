import type { MentionItem } from '../../../widgets/composer';
import type { OriaCoreComposerAgentOption } from './oriaCoreComposerIdentity';

// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// @ 提及菜单源（B4-1）：分段上限为 Codex 值级采用（agents 5 / apps 3）；
// builder 逻辑按 Oria Core 数据重写，files/threads 为 Oria 补充源。
/**
 * Per-section caps for the Oria Core @-mention menu, mirroring Codex's
 * atMentionList limits (agents 5 / apps 3). Files and threads are Oria
 * supplements without a Codex cap, so they reuse the largest Codex value.
 */
export const oriaCoreMentionCaps = {
  agents: 5,
  apps: 3,
  files: 5,
  threads: 5,
} as const;

export interface OriaCoreComposerMentionSources {
  /** Current agent/profile list for the active workspace (identity control source). */
  agents: readonly OriaCoreComposerAgentOption[];
  /** Installed MCP servers (apps section; enabled only). */
  apps: readonly { name: string; enabled: boolean }[];
  /** Workspace root listing entries from the composer catalog. */
  files: readonly { relativePath: string; isDirectory: boolean }[];
  /** Conversation threads (sessions) for the context section. */
  threads: readonly { id: string; title: string; reference?: string }[];
}

export function buildOriaCoreComposerMentions(
  sources: OriaCoreComposerMentionSources,
  language: 'zh' | 'en',
  query?: string
): MentionItem[] {
  const isZh = language === 'zh';
  const items: MentionItem[] = [];

  for (const agent of sources.agents.slice(0, oriaCoreMentionCaps.agents)) {
    items.push({
      id: `agent:${agent.profileId}`,
      label: agent.name,
      ...(agent.showProfileId ? { description: agent.profileId } : {}),
      category: 'sub-agent',
      iconSeed: agent.profileId,
    });
  }

  const apps = sources.apps.filter((app) => app.enabled);
  // The composer applies its own query when consuming the unfiltered source.
  const normalizedQuery = query?.toLowerCase();
  const matchingApps =
    normalizedQuery === undefined
      ? apps
      : apps
          .filter((app) => app.name.toLowerCase().includes(normalizedQuery))
          .slice(0, oriaCoreMentionCaps.apps);
  for (const server of matchingApps) {
    items.push({ id: `mcp:${server.name}`, label: server.name, category: 'mcp' });
  }

  for (const file of sources.files
    .filter((entry) => !entry.isDirectory)
    .slice(0, oriaCoreMentionCaps.files)) {
    items.push({ id: `file:${file.relativePath}`, label: file.relativePath, category: 'file' });
  }

  const threads = sources.threads.filter(
    (thread) => normalizedQuery === undefined || thread.title.toLowerCase().includes(normalizedQuery)
  );
  for (const thread of normalizedQuery === undefined && threads.some((item) => item.reference)
    ? threads
    : threads.slice(0, oriaCoreMentionCaps.threads)) {
    items.push({
      id: `thread:${thread.id}`,
      label: thread.title,
      description: isZh ? '会话' : 'Thread',
      category: 'context',
      ...(thread.reference ? { insertionText: thread.reference } : {}),
    });
  }

  return items;
}
