import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { AgentTool } from '@oria/agent-core';

import { makeTool } from './tool-definition';

const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md']);
const SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'out',
  'dist',
  'coverage',
  'playwright-report',
]);

function extension(path: string): string {
  const index = path.lastIndexOf('.');
  return index >= 0 ? path.slice(index) : '';
}

function matchingFiles(root: string, targets: string[], needle: string, limit = 80): string[] {
  const matches: string[] = [];
  const visit = (path: string): void => {
    if (matches.length >= limit) return;
    let stats;
    try {
      stats = statSync(path);
    } catch {
      return;
    }
    if (stats.isDirectory()) {
      let entries;
      try {
        entries = readdirSync(path, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && SKIP_DIRECTORIES.has(entry.name)) continue;
        visit(join(path, entry.name));
      }
      return;
    }
    if (!stats.isFile() || stats.size > 2_000_000 || !TEXT_EXTENSIONS.has(extension(path))) return;
    try {
      if (readFileSync(path, 'utf8').includes(needle)) matches.push(relative(root, path));
    } catch {
      // Ignore files that disappear or become unreadable during a diagnostic scan.
    }
  };
  for (const target of targets) visit(join(root, target));
  return [...new Set(matches)].sort();
}

function validatedNeedle(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  return value && value.length <= 200 ? value : null;
}

function rendererSymbolForContract(contract: string): string {
  const leaf = contract.includes(':') ? contract.slice(contract.lastIndexOf(':') + 1) : contract;
  return leaf.replace(/-([a-z0-9])/g, (_match, character: string) => character.toUpperCase());
}

export function buildBackendUiDiagnosticTools(cwd: string): AgentTool[] {
  const layers = [
    { key: 'backend', targets: ['electron/modules', 'electron/core', 'electron/ipc'] },
    {
      key: 'preload',
      targets: ['electron/preload-api', 'electron/preload.ts', 'electron/quick-preload.ts'],
    },
    { key: 'rendererTypes', targets: ['src/types'] },
    {
      key: 'rendererUi',
      targets: ['src/features', 'src/modules', 'src/widgets', 'src/pages', 'src/ui'],
    },
    { key: 'tests', targets: ['tests'] },
  ] as const;
  const trace = (backendNeedle: string, rendererNeedle = backendNeedle) =>
    Object.fromEntries(
      layers.map(({ key, targets }) => {
        const needle =
          key === 'rendererTypes' || key === 'rendererUi' ? rendererNeedle : backendNeedle;
        const files = matchingFiles(cwd, [...targets], needle);
        return [key, { found: files.length > 0, needle, files }];
      })
    ) as Record<string, { found: boolean; needle: string; files: string[] }>;

  return [
    makeTool({
      name: 'trace_backend_to_ui',
      description:
        'Trace a symbol or contract from Electron backend through preload, renderer types, UI consumers, and tests.',
      inputSchema: {
        type: 'object',
        properties: {
          symbol: { type: 'string', description: 'Exact symbol, channel, or contract text.' },
          rendererSymbol: {
            type: 'string',
            description: 'Optional renderer API symbol when it differs from the backend contract.',
          },
        },
        required: ['symbol'],
      },
      async execute(input) {
        const symbol = validatedNeedle(input.symbol);
        if (!symbol) return 'trace_backend_to_ui requires a non-empty symbol up to 200 characters.';
        const rendererSymbol =
          validatedNeedle(input.rendererSymbol) ?? rendererSymbolForContract(symbol);
        return JSON.stringify(
          { symbol, rendererSymbol, layers: trace(symbol, rendererSymbol) },
          null,
          2
        );
      },
    }),
    makeTool({
      name: 'verify_electron_workflow',
      description:
        'Verify that an Electron contract is represented in backend, preload, renderer types, UI, and tests. This is a read-only source-chain check.',
      inputSchema: {
        type: 'object',
        properties: {
          contract: { type: 'string', description: 'Exact IPC channel or contract text.' },
          rendererSymbol: {
            type: 'string',
            description: 'Optional renderer API symbol when it differs from the IPC channel.',
          },
        },
        required: ['contract'],
      },
      async execute(input) {
        const contract = validatedNeedle(input.contract);
        if (!contract)
          return 'verify_electron_workflow requires a non-empty contract up to 200 characters.';
        const rendererSymbol =
          validatedNeedle(input.rendererSymbol) ?? rendererSymbolForContract(contract);
        const result = trace(contract, rendererSymbol);
        const missingLayers = layers.map(({ key }) => key).filter((key) => !result[key].found);
        return JSON.stringify(
          {
            contract,
            rendererSymbol,
            complete: missingLayers.length === 0,
            missingLayers,
            layers: result,
          },
          null,
          2
        );
      },
    }),
  ];
}
