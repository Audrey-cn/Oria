import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as runActivity from '../../src/features/run-activity';

const repoRoot = resolve(__dirname, '../..');
const useAgentActivityPath = resolve(repoRoot, 'src/modules/chat-shell/hooks/useAgentActivity.ts');
const useChatSessionsPath = resolve(repoRoot, 'src/modules/chat-shell/hooks/useChatSessions.ts');

const runActivityApi = runActivity as Record<string, unknown>;

describe('task run-event hydration membership', () => {
  it('owns persistence and hydration through the run-activity public API', () => {
    for (const exportName of [
      'appendRunEventRecords',
      'eventRetentionKey',
      'hydrateTaskRunEvents',
      'persistFallbackRunEventForActiveSession',
      'planTaskRunEventHydration',
      'serializeRunEvent',
    ]) {
      expect(runActivityApi[exportName], `missing public export: ${exportName}`).toBeTypeOf(
        'function'
      );
    }
  });

  it('keeps chat-shell consumers off run-activity and widget internals', () => {
    const useAgentActivitySource = readFileSync(useAgentActivityPath, 'utf8');
    const useChatSessionsSource = readFileSync(useChatSessionsPath, 'utf8');

    expect(useAgentActivitySource).not.toContain('features/run-activity/model/');
    expect(useChatSessionsSource).not.toContain('features/run-activity/model');
    expect(useChatSessionsSource).not.toContain('widgets/codex-shell/model/sidebar-types');
  });

  it('loads only newly active session ids and prunes removed or archived ids', () => {
    const planTaskRunEventHydration = runActivityApi.planTaskRunEventHydration as
      | ((
          loadedSessionIds: ReadonlySet<string>,
          activeSessionIds: readonly string[]
        ) => { sessionIdsToLoad: string[]; activeSessionIds: string[] })
      | undefined;

    expect(planTaskRunEventHydration).toBeTypeOf('function');
    if (!planTaskRunEventHydration) return;

    expect(
      planTaskRunEventHydration(new Set(['active', 'archived']), ['active', 'new-session'])
    ).toEqual({
      sessionIdsToLoad: ['new-session'],
      activeSessionIds: ['active', 'new-session'],
    });
  });
});
