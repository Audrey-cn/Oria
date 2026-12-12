import { describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({
  modelClients: [] as Array<{ config: unknown; fallbacks: unknown }>,
}));

vi.mock('@electron/core/adapters', () => ({
  SystemClock: class {},
  UuidIdGenerator: class {},
  InMemoryEventBus: class {},
  ToolRegistryHost: class {},
  DbSessionStore: class {},
  DbThreadStore: class {},
  DbGoalStore: class {},
  NewCcModelClient: class {
    constructor(config?: unknown, fallbacks: unknown = []) {
      captured.modelClients.push({ config, fallbacks });
    }
  },
  ModuleLogger: class {},
  ModelSummarizer: class {},
  SkillProviderAdapter: class {},
}));

vi.mock('@oria/agent-core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, AgentLoop: class {} };
});

import { createNativeCore } from '@electron/core/composition/create-native-core';
import { MemoryService } from '@electron/modules/memory/service';
import type { MemoryItemWithProvenance } from '@electron/modules/memory/retrieval';

const primary = { providerId: 'anthropic', modelId: 'primary-model' };
const fallback = { providerId: 'openai', modelId: 'fallback-model' };

describe('createNativeCore model failover wiring', () => {
  it('forwards fallbackModelConfigs to NewCcModelClient', () => {
    captured.modelClients.length = 0;
    createNativeCore({ runtimeModelConfig: primary, fallbackModelConfigs: [fallback] });

    expect(captured.modelClients.at(-1)).toEqual({ config: primary, fallbacks: [fallback] });
  });

  it('preserves the single-config behavior when no fallbacks are passed', () => {
    captured.modelClients.length = 0;
    createNativeCore({ runtimeModelConfig: primary });

    expect(captured.modelClients.at(-1)).toEqual({ config: primary, fallbacks: [] });
  });
});

function memory(overrides: Partial<MemoryItemWithProvenance>): MemoryItemWithProvenance {
  return {
    id: 'm1',
    scope: 'global',
    kind: 'preference',
    text: 'Use pnpm for installs',
    source: 'manual',
    salience: 0.8,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('MemoryService.retrieveKnowledgeItems', () => {
  const memories: MemoryItemWithProvenance[] = [
    memory({
      id: 'p1',
      text: 'Use pnpm for installs',
      topic: 'tooling',
      sourceConversationIds: ['conv-a'],
      sourceNoteIds: ['note-1'],
    }),
    memory({
      id: 'p2',
      text: 'Prefer pnpm over npm',
      topic: 'tooling',
      sourceConversationIds: ['conv-b'],
      sourceNoteIds: ['note-2'],
    }),
    memory({
      id: 'r1',
      kind: 'decision',
      text: 'Ship releases on Fridays',
      topic: 'release',
      sourceConversationIds: ['conv-c'],
    }),
  ];

  it('groups live stored memories by topic with aggregated provenance', () => {
    const service = new MemoryService({ all: () => memories });
    const items = service.retrieveKnowledgeItems('pnpm');

    expect(items.map((item) => item.topic)).toEqual(['tooling', 'release']);
    expect(items[0].memoryIds).toEqual(['p1', 'p2']);
    expect(items[0].sourceConversationIds).toEqual(['conv-a', 'conv-b']);
    expect(items[0].sourceNoteIds).toEqual(['note-1', 'note-2']);
  });

  it('honors the limit', () => {
    const service = new MemoryService({ all: () => memories });

    expect(service.retrieveKnowledgeItems('pnpm', 1)).toHaveLength(1);
  });
});
