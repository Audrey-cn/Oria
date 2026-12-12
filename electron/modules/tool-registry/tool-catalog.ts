import type { AgentTool } from '@oria/agent-core';

import { makeTool } from './tool-definition';

function sourceForName(name: string): string {
  if (name.startsWith('mcp_')) return 'mcp';
  if (name.startsWith('plugin_')) return 'plugin';
  if (name.startsWith('cua_') || name.startsWith('computer_use_')) return 'computer-use';
  return 'core';
}

const SOURCE_PRIORITY: Record<string, number> = {
  core: 0,
  'computer-use': 1,
  plugin: 2,
  mcp: 3,
};

function compareAscii(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** Recursively sort object keys so serialized tool schemas are byte-stable for Prompt Caching. */
export function canonicalizeSchemaValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeSchemaValue(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort(compareAscii)) {
      sorted[key] = canonicalizeSchemaValue(record[key]);
    }
    return sorted as T;
  }
  return value;
}

/**
 * Deduplicate tools by canonical name (preserving higher-priority sources) and sort
 * deterministically by ASCII name with canonicalized inputSchema key order to maximize
 * Prompt Cache prefix hit rates across turns and restarts.
 */
export function deduplicateAndSortTools(tools: readonly AgentTool[]): {
  tools: AgentTool[];
  deduplicatedNames: string[];
} {
  const byName = new Map<string, AgentTool>();
  const deduplicated = new Set<string>();

  for (const tool of tools) {
    const existing = byName.get(tool.name);
    if (!existing) {
      byName.set(tool.name, tool);
      continue;
    }
    deduplicated.add(tool.name);
    const existingPrio = SOURCE_PRIORITY[sourceForName(existing.name)] ?? 99;
    const nextPrio = SOURCE_PRIORITY[sourceForName(tool.name)] ?? 99;
    if (nextPrio < existingPrio) {
      byName.set(tool.name, tool);
    }
  }

  const canonical = Array.from(byName.values())
    .sort((left, right) => compareAscii(left.name, right.name))
    .map((tool) => ({
      ...tool,
      inputSchema: canonicalizeSchemaValue(tool.inputSchema),
    }));

  return {
    tools: canonical,
    deduplicatedNames: Array.from(deduplicated).sort(compareAscii),
  };
}

function searchableTools(provider: () => readonly AgentTool[]): AgentTool[] {
  return provider().filter(
    (tool) => tool.name !== 'tool_catalog_search' && tool.name !== 'tool_catalog_describe'
  );
}

export function buildToolCatalogTools(provider: () => readonly AgentTool[]): AgentTool[] {
  return [
    makeTool({
      name: 'tool_catalog_search',
      description:
        'Search the active tool catalog by capability. Returns concise names and descriptions without expanding every schema.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Capability, product, or action to search for.' },
          limit: { type: 'number', description: 'Maximum matches, from 1 to 20.' },
        },
        required: ['query'],
      },
      async execute(input) {
        const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
        if (!query) return 'Tool catalog search requires a non-empty query.';
        const limit = Math.min(20, Math.max(1, Number(input.limit) || 8));
        const matches = searchableTools(provider)
          .map((tool) => {
            const name = tool.name.toLowerCase();
            const description = tool.description.toLowerCase();
            const score =
              name === query
                ? 100
                : name.startsWith(query)
                  ? 80
                  : name.includes(query)
                    ? 60
                    : description.includes(query)
                      ? 40
                      : 0;
            return { tool, score };
          })
          .filter((entry) => entry.score > 0)
          .sort(
            (left, right) =>
              right.score - left.score || left.tool.name.localeCompare(right.tool.name)
          )
          .slice(0, limit)
          .map(({ tool }) => ({
            name: tool.name,
            description: tool.description,
            source: sourceForName(tool.name),
          }));
        return JSON.stringify({ query, matches }, null, 2);
      },
    }),
    makeTool({
      name: 'tool_catalog_describe',
      description: 'Return the exact typed schema for one tool found through tool_catalog_search.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Exact registered tool name.' } },
        required: ['name'],
      },
      async execute(input) {
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        const tool = searchableTools(provider).find((candidate) => candidate.name === name);
        if (!tool) return `Tool "${name}" is not present in the active catalog.`;
        return JSON.stringify(
          {
            name: tool.name,
            description: tool.description,
            source: sourceForName(tool.name),
            inputSchema: tool.inputSchema,
          },
          null,
          2
        );
      },
    }),
  ];
}
