import { createHash } from 'node:crypto';
import { computePromptPrefix } from '@oria/agent-core';
import { expect, it } from 'vitest';
import {
  buildPromptCacheBuckets,
  freezePromptPrefix,
} from '../../electron/modules/context-engine/promptCacheBuckets';
import {
  buildToolCatalogTools,
  deduplicateAndSortTools,
} from '../../electron/modules/tool-registry/tool-catalog';

it('keeps the static and session prompt bytes identical across five changing turns', () => {
  const catalog = buildToolCatalogTools(() => []);
  const systemPrompt = 'Use the project tools to inspect evidence and report what you observed.';
  const session = {
    persona: 'Workbench engineering assistant',
    durablePreferences: 'Use concise replies and cite source files.',
    projectSummary: 'The workspace contains an Electron app and its agent packages.',
  };
  const turns = Array.from({ length: 5 }, (_, turn) => {
    const incoming = turn % 2 ? [...catalog].reverse() : catalog;
    const { tools, deduplicatedNames } = deduplicateAndSortTools([...incoming, incoming[0]]);
    expect(deduplicatedNames).toEqual([incoming[0].name]);

    const { bucket0, bucket1, bucket2 } = buildPromptCacheBuckets(
      freezePromptPrefix(systemPrompt, tools),
      session,
      {
        timestamp: new Date(Date.UTC(2026, 11, 5, 9, turn)).toISOString(),
        activeRpeStep: `Step ${turn + 1}`,
      }
    );
    const tail = JSON.stringify([
      { role: 'system', content: bucket2 },
      { role: 'user', content: `Inspect result ${turn + 1}` },
      { role: 'tool', content: `Observed output ${turn + 1}` },
    ]);
    const prefixBytes = JSON.stringify([bucket0, bucket1]);
    const prefixHash = createHash('sha256').update(prefixBytes).digest('hex');
    const immutablePrefix = computePromptPrefix(`${bucket0.systemPrompt}\n\n${bucket1}`, tools);
    return { prefixBytes, prefixHash, immutablePrefix, tail };
  });

  expect(new Set(turns.map(({ tail }) => tail)).size).toBe(5);
  for (const { tail: _tail, ...prefix } of turns) {
    expect(prefix).toEqual({
      prefixBytes: turns[0].prefixBytes,
      prefixHash: turns[0].prefixHash,
      immutablePrefix: { digest: turns[0].immutablePrefix.digest, toolCount: catalog.length },
    });
  }
  expect(turns[0].prefixBytes).toContain(session.projectSummary);
});
