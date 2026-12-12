import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { parse as parseYaml } from 'yaml';

import type { McpServerConfig } from './types';

export type AgentMcpSource = 'newcc' | 'codex' | 'claude' | 'hermes';

export interface AgentMcpInventoryEntry {
  source: AgentMcpSource;
  name: string;
  transport: McpServerConfig['type'];
  fingerprint: string;
  duplicateSources: AgentMcpSource[];
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

function stringMap(value: unknown): Record<string, string> | undefined {
  const source = record(value);
  if (!source) return undefined;
  const entries = Object.entries(source).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function positiveTimeoutMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value * 1_000)
    : undefined;
}

export function parseCodexMcpServers(value: unknown): Record<string, McpServerConfig> {
  if (!Array.isArray(value)) return {};
  const servers: Record<string, McpServerConfig> = {};
  for (const item of value) {
    const entry = record(item);
    const transport = record(entry?.transport);
    if (!entry || !transport || entry.enabled === false || typeof entry.name !== 'string') continue;
    const name = entry.name.trim();
    if (!name) continue;
    const timeout = positiveTimeoutMs(entry.startup_timeout_sec);
    if (transport.type === 'stdio' && typeof transport.command === 'string') {
      servers[name] = {
        type: 'stdio',
        command: transport.command,
        ...(stringArray(transport.args) ? { args: stringArray(transport.args) } : {}),
        ...(typeof transport.cwd === 'string' && transport.cwd ? { cwd: transport.cwd } : {}),
        ...(stringMap(transport.env) ? { env: stringMap(transport.env) } : {}),
        ...(timeout ? { timeout } : {}),
      };
    } else if (
      (transport.type === 'streamable_http' || transport.type === 'sse') &&
      typeof transport.url === 'string'
    ) {
      servers[name] = {
        type: transport.type === 'sse' ? 'sse' : 'streamableHttp',
        url: transport.url,
        ...(timeout ? { timeout } : {}),
      };
    }
  }
  return servers;
}

export function parseOriaCoreMcpServers(value: unknown): Record<string, McpServerConfig> {
  const serversValue = record(record(value)?.mcp_servers);
  if (!serversValue) return {};
  const servers: Record<string, McpServerConfig> = {};
  for (const [name, rawConfig] of Object.entries(serversValue)) {
    const config = record(rawConfig);
    if (!config || config.enabled === false) continue;
    if (typeof config.command === 'string' && config.command.trim()) {
      servers[name] = {
        type: 'stdio',
        command: config.command.trim(),
        ...(stringArray(config.args) ? { args: stringArray(config.args) } : {}),
        ...(typeof config.cwd === 'string' && config.cwd ? { cwd: config.cwd } : {}),
        ...(stringMap(config.env) ? { env: stringMap(config.env) } : {}),
      };
    } else if (typeof config.url === 'string' && config.url.trim()) {
      servers[name] = {
        type: config.transport === 'sse' ? 'sse' : 'streamableHttp',
        url: config.url.trim(),
        ...(stringMap(config.headers) ? { headers: stringMap(config.headers) } : {}),
      };
    }
  }
  return servers;
}

export function parseClaudeCodeMcpServers(value: unknown): Record<string, McpServerConfig> {
  const rawServers = record(value)?.mcpServers;
  const serverRecord = record(rawServers);
  if (!serverRecord) return {};

  const servers: Record<string, McpServerConfig> = {};
  for (const [name, rawConfig] of Object.entries(serverRecord)) {
    const config = record(rawConfig);
    if (!config) continue;
    if (typeof config.command === 'string' && config.command.trim()) {
      servers[name] = {
        type: 'stdio',
        command: config.command.trim(),
        ...(stringArray(config.args) ? { args: stringArray(config.args) } : {}),
        ...(stringMap(config.env) ? { env: stringMap(config.env) } : {}),
      };
    } else if (typeof config.url === 'string' && config.url.trim()) {
      servers[name] = {
        type: config.type === 'sse' ? 'sse' : 'streamableHttp',
        url: config.url.trim(),
      };
    }
  }
  return servers;
}

function readJsonConfig(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
}

export function readAgentMcpServers(
  source: Exclude<AgentMcpSource, 'newcc'>
): Record<string, McpServerConfig> {
  if (source === 'codex') {
    const output = execFileSync('codex', ['mcp', 'list', '--json'], {
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return parseCodexMcpServers(JSON.parse(output) as unknown);
  }

  if (source === 'hermes') {
    const filePath = join(homedir(), '.hermes', 'config.yaml');
    if (!existsSync(filePath)) return {};
    return parseOriaCoreMcpServers(parseYaml(readFileSync(filePath, 'utf8')) as unknown);
  }

  const candidates = [join(homedir(), '.claude.json'), join(homedir(), '.claude', 'mcp.json')];
  const merged: Record<string, McpServerConfig> = {};
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      Object.assign(merged, parseClaudeCodeMcpServers(readJsonConfig(filePath)));
    } catch {
      // Optional external-agent configuration can be absent or malformed.
    }
  }
  return merged;
}

function stableRuntimeIdentity(config: McpServerConfig): unknown {
  if (config.type === 'stdio') {
    return {
      type: config.type,
      command: config.command,
      args: config.args ?? [],
      cwd: config.cwd ?? null,
    };
  }
  return { type: config.type, url: config.url };
}

export function fingerprintMcpServerConfig(config: McpServerConfig): string {
  return createHash('sha256')
    .update(JSON.stringify(stableRuntimeIdentity(config)), 'utf8')
    .digest('hex');
}

export function buildAgentMcpInventory(
  sources: Array<{ source: AgentMcpSource; servers: Record<string, McpServerConfig> }>
): AgentMcpInventoryEntry[] {
  const entries = sources.flatMap(({ source, servers }) =>
    Object.entries(servers).map(([name, config]) => ({
      source,
      name,
      transport: config.type,
      fingerprint: fingerprintMcpServerConfig(config),
    }))
  );
  const sourceGroups = new Map<string, Set<AgentMcpSource>>();
  for (const entry of entries) {
    const group = sourceGroups.get(entry.fingerprint) ?? new Set<AgentMcpSource>();
    group.add(entry.source);
    sourceGroups.set(entry.fingerprint, group);
  }
  return entries
    .map((entry) => ({
      ...entry,
      duplicateSources: [...(sourceGroups.get(entry.fingerprint) ?? [])].sort(),
    }))
    .sort(
      (left, right) =>
        left.source.localeCompare(right.source) || left.name.localeCompare(right.name)
    );
}
