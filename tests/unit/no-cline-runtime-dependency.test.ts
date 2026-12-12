import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findRetiredRuntimeReferences } from './helpers/retired-runtime-guard';

const ROOT = process.cwd();
const RETIRED_PACKAGES = ['@cline/core', '@cline/shared', '@cline/agents', '@cline/llms'] as const;
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const ACTIVE_SOURCE_ROOTS = ['electron', 'src', 'packages'] as const;

interface RetiredDependencyFinding {
  file: string;
  packageName: string;
}

function walkActiveSources(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
      return [];
    }
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return walkActiveSources(target);
    return SOURCE_EXTENSIONS.has(path.extname(entry.name)) ? [target] : [];
  });
}

function findRetiredRuntimeDependencies(): RetiredDependencyFinding[] {
  const files = [
    path.join(ROOT, 'package.json'),
    path.join(ROOT, 'package-lock.json'),
    ...ACTIVE_SOURCE_ROOTS.flatMap((sourceRoot) => walkActiveSources(path.join(ROOT, sourceRoot))),
  ];

  return files.flatMap((file, fileIndex) => {
    const source = fs.readFileSync(file, 'utf8');
    if (fileIndex >= 2) {
      return findRetiredRuntimeReferences(path.relative(ROOT, file).replaceAll('\\', '/'), source)
        .filter((finding) => RETIRED_PACKAGES.includes(finding.reference as never))
        .map((finding) => ({ file: finding.file, packageName: finding.reference }));
    }
    return RETIRED_PACKAGES.filter((packageName) => source.includes(packageName)).map(
      (packageName) => ({
        file: path.relative(ROOT, file).replaceAll('\\', '/'),
        packageName,
      })
    );
  });
}

describe('Cline runtime dependency boundary', () => {
  // 全仓 TS-AST 逐文件解析（electron/src/packages），CPU 密集：全量并发 workers 下实测 ~20s
  // （隔离运行 ~7s），15s 属负载型 flake —— 扫描本身已是串行同步，放宽超时预算即可。
  it('keeps dependency metadata and active production sources independent of Cline runtime packages', () => {
    expect(findRetiredRuntimeDependencies()).toEqual([]);
  }, 60_000);
});
