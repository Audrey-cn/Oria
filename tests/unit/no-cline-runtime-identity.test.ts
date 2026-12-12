import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findRetiredRuntimeReferences } from './helpers/retired-runtime-guard';

const REPOSITORY_ROOT = path.resolve(__dirname, '../..');
const ACTIVE_SOURCE_ROOTS = ['electron', 'src', 'packages'];
const CURRENT_PRODUCT_GUIDANCE_FILES = ['README.md', 'AGENTS.md'];
const RETIRED_PRODUCT_IDENTITY_PATTERNS = [
  /Cline SDK Agent/i,
  /@cline\/sdk/i,
  /Agent 基于 Cline/i,
  /Cline SDK and Hermes/i,
  /Cline SDK or Hermes/i,
  /Hermes adapters may remain/i,
  /powered by.*Cline/i,
  /Cline SDK bridge/i,
];

function collectSourceFiles(root: string): string[] {
  return readdirSync(root).flatMap((entry) => {
    const absolute = path.join(root, entry);
    if (entry === 'node_modules' || entry === 'dist') return [];
    if (statSync(absolute).isDirectory()) return collectSourceFiles(absolute);
    return /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry) ? [absolute] : [];
  });
}

describe('active product runtime identity', () => {
  // 全仓 TS-AST 逐文件解析（electron/src/packages），CPU 密集：全量并发 workers 下实测 ~20s
  // （隔离运行 ~7s），15s 属负载型 flake —— 扫描本身已是串行同步，放宽超时预算即可。
  it('does not expose the retired Cline source or agent runtime', () => {
    const violations = ACTIVE_SOURCE_ROOTS.flatMap((root) =>
      collectSourceFiles(path.join(REPOSITORY_ROOT, root)).flatMap((absolute) => {
        const relative = path.relative(REPOSITORY_ROOT, absolute).split(path.sep).join('/');
        const source = readFileSync(absolute, 'utf8');
        return findRetiredRuntimeReferences(relative, source).map(
          (finding) => `${finding.file}:${finding.line}:${finding.column}: ${finding.reference}`
        );
      })
    );

    expect(violations).toEqual([]);
  }, 60_000);

  it('has removed dormant runtime entry points', () => {
    const retiredFiles = [
      'electron/modules/agent-bridge/agent-lifecycle.ts',
      'electron/modules/agent-bridge/kernel/cline-kernel-adapter.ts',
      'electron/modules/agent-bridge/kernel/acp-kernel-protocol.ts',
      'electron/modules/agent-bridge/kernel/cli-kernel-adapter.ts',
      'electron/modules/agent-bridge/kernel/cli-kernel-protocol.ts',
      'electron/modules/agent-bridge/kernel/cli-message-parser.ts',
      'electron/modules/agent-bridge/kernel/cli-protocol-handler.ts',
      'electron/modules/agent-bridge/worker-proxy.ts',
      'electron/modules/agent-worker',
      'tools/hermes-acp-newcc-jsonl-wrapper.mjs',
      'tools/hermes-acp-smoke-utils.mjs',
      'tools/verify-hermes-acp-all.mjs',
      'tools/verify-hermes-acp-smoke.mjs',
    ];

    expect(
      retiredFiles.filter((relative) => existsSync(path.join(REPOSITORY_ROOT, relative)))
    ).toEqual([]);
  });

  it('does not export retired external runtime adapters from the active kernel barrel', () => {
    const source = readFileSync(
      path.join(REPOSITORY_ROOT, 'electron/modules/agent-bridge/kernel/index.ts'),
      'utf8'
    );

    expect(source).not.toMatch(/CliKernelAdapter|cli-kernel|acp-kernel|AcpJsonRpc|hermes-acp/i);
  });

  it('keeps current project guidance aligned to the self-owned Agent Core identity', () => {
    const violations = CURRENT_PRODUCT_GUIDANCE_FILES.flatMap((relative) => {
      const source = readFileSync(path.join(REPOSITORY_ROOT, relative), 'utf8');
      return RETIRED_PRODUCT_IDENTITY_PATTERNS.flatMap((pattern) =>
        pattern.test(source) ? [`${relative}: ${pattern.source}`] : []
      );
    });

    expect(violations).toEqual([]);
  });

  it('does not expose retired Hermes runtime adapter verification as public npm scripts', () => {
    const packageJson = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, 'package.json'), 'utf8')
    ) as {
      scripts?: Record<string, string>;
    };

    const violations = Object.entries(packageJson.scripts ?? {}).flatMap(([name, command]) =>
      /hermes-acp/i.test(`${name} ${command}`) ? [`${name}: ${command}`] : []
    );

    expect(violations).toEqual([]);
  });
});
