import { describe, expect, it } from 'vitest';

import {
  buildOriaCoreComposerMentions,
  oriaCoreMentionCaps,
  type OriaCoreComposerMentionSources,
} from '../../src/modules/oria-shell/model/oriaCoreComposerMentions';
import type { OriaCoreComposerAgentOption } from '../../src/modules/oria-shell/model/oriaCoreComposerIdentity';

function agents(count: number): OriaCoreComposerAgentOption[] {
  return Array.from({ length: count }, (_, index) => ({
    profile: index === 0 ? null : `p${index}`,
    name: `Agent ${index + 1}`,
    profileId: index === 0 ? 'default' : `p${index}`,
    showProfileId: false,
  }));
}

function sources(
  overrides: Partial<OriaCoreComposerMentionSources> = {}
): OriaCoreComposerMentionSources {
  return {
    agents: agents(2),
    apps: [
      { name: 'filesystem', enabled: true },
      { name: 'web', enabled: false },
    ],
    files: [
      { relativePath: 'src/main.ts', isDirectory: false },
      { relativePath: 'src/widgets', isDirectory: true },
    ],
    threads: [
      { id: 's1', title: 'First thread' },
      { id: 's2', title: 'Second thread' },
    ],
    ...overrides,
  };
}

describe('buildOriaCoreComposerMentions', () => {
  it('maps agents to the sub-agent section with per-profile ids', () => {
    const items = buildOriaCoreComposerMentions(
      sources({
        agents: [
          { profile: null, name: '默认', profileId: 'default', showProfileId: false },
          { profile: 'p1', name: 'builder', profileId: 'p1', showProfileId: true },
        ],
      }),
      'zh'
    );
    const agentItems = items.filter((item) => item.category === 'sub-agent');
    expect(agentItems).toHaveLength(2);
    expect(agentItems[0]).toMatchObject({ id: 'agent:default', label: '默认' });
    expect(agentItems[0].description).toBeUndefined();
    expect(agentItems[1]).toMatchObject({
      id: 'agent:p1',
      label: 'builder',
      description: 'p1',
    });
  });

  it('caps agents at 5 mirroring Codex', () => {
    const items = buildOriaCoreComposerMentions(sources({ agents: agents(8) }), 'en');
    const agentItems = items.filter((item) => item.category === 'sub-agent');
    expect(agentItems).toHaveLength(oriaCoreMentionCaps.agents);
    expect(agentItems[4].label).toBe('Agent 5');
  });

  it('maps only enabled MCP servers to the apps section, capping at 3 after query filtering', () => {
    const mentionSources = sources({
      apps: [
        { name: 'a', enabled: true },
        { name: 'b', enabled: false },
        { name: 'c', enabled: true },
        { name: 'd', enabled: true },
        { name: 'e', enabled: true },
      ],
    });
    const unfiltered = buildOriaCoreComposerMentions(mentionSources, 'en').filter(
      (item) => item.category === 'mcp'
    );
    expect(unfiltered.map((item) => item.label)).toEqual(['a', 'c', 'd', 'e']);

    const capped = buildOriaCoreComposerMentions(mentionSources, 'en', '').filter(
      (item) => item.category === 'mcp'
    );
    expect(capped.map((item) => item.label)).toEqual(['a', 'c', 'd']);

    const queried = buildOriaCoreComposerMentions(mentionSources, 'en', 'e').filter(
      (item) => item.category === 'mcp'
    );
    expect(queried.map((item) => item.label)).toEqual(['e']);
  });

  it('drops directories from the files section, capped at 5', () => {
    const items = buildOriaCoreComposerMentions(
      sources({
        files: Array.from({ length: 8 }, (_, index) => ({
          relativePath: `src/f${index}.ts`,
          isDirectory: false,
        })),
      }),
      'zh'
    );
    const fileItems = items.filter((item) => item.category === 'file');
    expect(fileItems).toHaveLength(oriaCoreMentionCaps.files);
    expect(fileItems[0]).toMatchObject({ id: 'file:src/f0.ts', label: 'src/f0.ts' });
  });

  it('maps threads to the context section with a localized description', () => {
    const zh = buildOriaCoreComposerMentions(sources(), 'zh').filter(
      (item) => item.category === 'context'
    );
    const en = buildOriaCoreComposerMentions(sources(), 'en').filter(
      (item) => item.category === 'context'
    );
    expect(zh[0]).toMatchObject({ id: 'thread:s1', label: 'First thread', description: '会话' });
    expect(en[0].description).toBe('Thread');
    expect(zh).toHaveLength(2);
  });

  it('orders sections sub-agent, mcp, file, context', () => {
    const items = buildOriaCoreComposerMentions(sources(), 'en');
    expect(items.map((item) => item.category)).toEqual([
      'sub-agent',
      'sub-agent',
      'mcp',
      'file',
      'context',
      'context',
    ]);
  });

  it('keeps ids unique across sections', () => {
    const items = buildOriaCoreComposerMentions(
      sources({
        agents: [{ profile: null, name: 'x', profileId: 'y', showProfileId: false }],
        files: [{ relativePath: 'y', isDirectory: false }],
      }),
      'en'
    );
    const ids = items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
