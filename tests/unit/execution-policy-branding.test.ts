import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const PERMISSION_PRODUCT_ROOTS = [
  'electron/modules/execution-policy',
  'src/features/permission-settings',
];
const PRODUCT_EXTENSIONS = new Set(['.ts', '.tsx']);
const UPSTREAM_PRODUCT_WORDING = /Hermes(?:\s+Agent)?|Nous\s+Research/i;
const DOCUMENTATION_FILES = [
  'electron/modules/sandbox/README.md',
  'electron/modules/tool-registry/README.md',
  'electron/modules/automations/README.md',
  'src/features/permission-settings/README.md',
];
const ALLOWED_COMPATIBILITY_LINES = new Map<string, RegExp[]>([
  [
    'src/features/permission-settings/ui/RunModeSelector.tsx',
    [/^\s*const api = window\.electronAPI\?\.oriaCore;$/],
  ],
  [
    'electron/preload-api/mcp.ts',
    [/^\s*importFromAgent: \(source: 'codex' \| 'claude' \| 'hermes'\) =>\s*$/],
  ],
  [
    'electron/modules/mcp/ipc.ts',
    [
      /^\s*for \(const source of \['codex', 'claude', 'hermes'\] as const\) \{\s*$/,
      /^\s*if \(!\['codex', 'claude', 'hermes'\]\.includes\(String\(source\)\)\) \{\s*$/,
    ],
  ],
  [
    'electron/modules/mcp/agent-config-import.ts',
    [
      /^export type AgentMcpSource = 'newcc' \| 'codex' \| 'claude' \| 'hermes';$/,
      /^export function parseOriaCoreMcpServers\(value: unknown\): Record<string, McpServerConfig> \{$/,
      /^\s*if \(source === 'hermes'\) \{$/,
      /^\s*const filePath = join\(homedir\(\), '\.hermes', 'config\.yaml'\);$/,
      /^\s*return parseOriaCoreMcpServers\(parseYaml\(readFileSync\(filePath, 'utf8'\)\) as unknown\);$/,
    ],
  ],
  ['electron/modules/agent-bridge/newcc-model/tool-mode.ts', [/^\s*\/\\bhermes\\b\/,\s*$/]],
  [
    'src/types/electron-api-features.d.ts',
    [
      /^\s*source: 'newcc' \| 'codex' \| 'claude' \| 'hermes';$/,
      /^\s*duplicateSources: Array<'newcc' \| 'codex' \| 'claude' \| 'hermes'>;$/,
      /^\s*importFromAgent: \(source: 'codex' \| 'claude' \| 'hermes'\) => Promise<\{$/,
    ],
  ],
  [
    'src/features/mcp-config/ui/McpServerManager.tsx',
    [
      /^\s*const \[importing, setImporting\] = useState<'codex' \| 'claude' \| 'hermes' \| null>\(null\);$/,
      /^\s*async \(source: 'codex' \| 'claude' \| 'hermes'\) => \{$/,
      /^\s*onClick=\{\(\) => void handleImportFromAgent\('hermes'\)\}$/,
      /^\s*\{importing === 'hermes' \? copy\.importingLabel : copy\.importCompatibleConfig\}$/,
    ],
  ],
]);

const REQUIRED_MIT_LICENSE = `MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function readOptional(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function productFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return productFiles(path);
    return PRODUCT_EXTENSIONS.has(extname(entry.name)) ? [path] : [];
  });
}

function isAllowedCompatibilityLine(path: string, line: string): boolean {
  return (ALLOWED_COMPATIBILITY_LINES.get(path) ?? []).some((allowed) => allowed.test(line));
}

function scanProductFiles(): string[] {
  return PERMISSION_PRODUCT_ROOTS.flatMap(productFiles).flatMap((path) => {
    const productPath = relative('.', path);
    return readFileSync(path, 'utf8')
      .split('\n')
      .flatMap((line, index) => {
        if (!UPSTREAM_PRODUCT_WORDING.test(line)) return [];
        if (isAllowedCompatibilityLine(productPath, line)) return [];
        return [`${productPath}:${index + 1}: ${line.trim()}`];
      });
  });
}

describe('unified execution policy branding and migration documentation', () => {
  it('keeps upstream product wording out of the independent permission implementation', () => {
    expect(scanProductFiles()).toEqual([]);
  });

  it('allows only the exact internal compatibility lines', () => {
    for (const [path, patterns] of ALLOWED_COMPATIBILITY_LINES) {
      const lines = readFileSync(path, 'utf8').split('\n');
      for (const pattern of patterns) {
        expect(
          lines.filter((line) => pattern.test(line)),
          `${path}: ${pattern}`
        ).toHaveLength(1);
      }
    }

    expect(
      isAllowedCompatibilityLine(
        'electron/modules/mcp/ipc.ts',
        "throw new Error('hermes import failed')"
      )
    ).toBe(false);
    expect(
      isAllowedCompatibilityLine(
        'src/features/mcp-config/ui/McpServerManager.tsx',
        "importCompatibleConfig: 'Import from hermes'"
      )
    ).toBe(false);
  });

  it('keeps the compatibility importer product copy neutral', () => {
    const productUi = readFileSync('src/features/mcp-config/ui/McpServerManager.tsx', 'utf8');

    expect(productUi).toContain("importCompatibleConfig: 'Import compatible config'");
    expect(productUi).toContain("importCompatibleConfig: '导入兼容配置'");
    expect(productUi).not.toMatch(/Import from Hermes|从 Hermes 导入/i);
  });

  it('removes retired permission authorities and unconditional Shell-confirmation claims', () => {
    const documentation = DOCUMENTATION_FILES.map((path) => readFileSync(path, 'utf8')).join('\n');

    expect(documentation).not.toMatch(
      /set-permission-policy|workerDangerousTool|Worker Dangerous|allowlist\/?blocklist|all shell commands.*confirm|所有 Shell 命令需用户确认|safe\s*\/\s*cautious\s*\/\s*dangerous/i
    );
    expect(documentation).toContain('NewCcPermissionEngine');
    expect(documentation).toContain('Full access does not authorize unattended execution');
  });

  it('references verification tests that exist', () => {
    const referencedTests = DOCUMENTATION_FILES.flatMap(
      (path) =>
        readFileSync(path, 'utf8').match(/tests\/unit\/[A-Za-z0-9._/-]+\.test\.(?:ts|tsx)/g) ?? []
    );

    expect(referencedTests.length).toBeGreaterThan(0);
    expect(referencedTests.filter((path) => !existsSync(path))).toEqual([]);
  });

  it('records the final authority and migration boundaries in ADR 0009', () => {
    const adr = readOptional('docs/decisions/0009-unified-permission-engine.md');

    for (const required of [
      'NewCcPermissionEngine',
      'allow | prompt | deny | unavailable',
      'Strict',
      'Standard',
      'Full access',
      'durable grant',
      'executable allowlist',
      'Worker Dangerous Policy',
      'rollback',
    ]) {
      expect(adr).toContain(required);
    }
    expect(adr).toContain('Once grants match request and tool-call identity.');
    expect(adr).toContain('Session grants match session and run identity.');
    expect(adr).toMatch(/Always grants match the common rule,\s+surface, and\s+exact target set\./);
    expect(adr).toMatch(/Only unattended grants additionally require/);
    expect(adr).not.toContain('Interactive session grants and every durable grant are exact');
  });

  it('includes the complete upstream MIT license and an independent-adaptation statement', () => {
    const notice = readOptional('THIRD_PARTY_NOTICES.md');

    expect(notice).toContain(REQUIRED_MIT_LICENSE);
    expect(notice).toContain(
      'New CC also contains an earlier independent TypeScript adaptation of selected permission-safety'
    );
    expect(notice).toContain('New CC includes a bundled, version-pinned distribution');
  });
});
