import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import ts from 'typescript';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { CodeDefinition } from '../../electron/modules/code-parser/types';

const fixtureRoots: string[] = [];
let serviceSource: string;

beforeAll(async () => {
  const source = await readFile(path.resolve('electron/modules/code-parser/service.ts'), 'utf8');
  serviceSource = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
});

afterEach(async () => {
  await Promise.all(
    fixtureRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
});

async function createFile(name: string, content: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'newcc-code-parser-'));
  fixtureRoots.push(root);
  const filePath = path.join(root, name);
  await writeFile(filePath, content);
  return filePath;
}

// Keep parsing off the test runner thread: a broken exec loop must fail with a
// deadline instead of preventing Vitest's own timeout and cleanup from running.
async function parseFile(filePath: string, zeroLengthPattern = false): Promise<CodeDefinition[]> {
  const worker = new Worker(
    `
      const { parentPort, workerData } = require('node:worker_threads');
      const parserModule = { exports: {} };
      const ParserRegExp = workerData.zeroLengthPattern
        ? class extends RegExp {
            constructor(source, flags) {
              // Exercise future zero-width patterns without exposing parser internals.
              super('^', flags);
            }
          }
        : RegExp;
      new Function('require', 'exports', 'module', 'RegExp', workerData.source)(
        require, parserModule.exports, parserModule, ParserRegExp
      );
      new parserModule.exports.CodeParserService().parseFile(workerData.filePath)
        .then((definitions) => parentPort.postMessage(definitions))
        .catch((error) => { throw error; });
    `,
    { eval: true, workerData: { source: serviceSource, filePath, zeroLengthPattern } }
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<CodeDefinition[]>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('Code parsing did not terminate within 2 seconds')),
        2000
      );
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => {
        if (code !== 0) reject(new Error(`Code parser worker exited with code ${code}`));
      });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

describe('CodeParserService', () => {
  it.each(['ts', 'js'])(
    'finishes parsing both exported constants in a .%s file',
    async (extension) => {
      const filePath = await createFile(
        `constants.${extension}`,
        'export const x = 1\nexport const y = 2'
      );

      expect(await parseFile(filePath)).toEqual([
        { name: 'x', filePath, startLine: 1, endLine: 1, type: 'variable' },
        { name: 'y', filePath, startLine: 2, endLine: 2, type: 'variable' },
      ]);
    }
  );

  it('advances past zero-length matches without a captured name, including at end of input', async () => {
    const filePath = await createFile('empty.ts', '');

    expect(await parseFile(filePath, true)).toEqual([]);
  });

  it('skips a code file larger than 1 MiB', async () => {
    const declaration = 'export const x = 1\n';
    const filePath = await createFile(
      'oversized.ts',
      declaration + ' '.repeat(1024 * 1024 + 1 - declaration.length)
    );

    expect(await parseFile(filePath)).toEqual([]);
  });

  it('counts UTF-8 bytes when skipping an oversized code file', async () => {
    const filePath = await createFile(
      'oversized-unicode.ts',
      'export const x = 1\n' + '😀'.repeat(256 * 1024)
    );

    expect(await parseFile(filePath)).toEqual([]);
  });

  it('still parses a code file exactly 1 MiB in size', async () => {
    const declaration = 'export const x = 1\n';
    const filePath = await createFile(
      'at-limit.ts',
      declaration + ' '.repeat(1024 * 1024 - declaration.length)
    );

    expect(await parseFile(filePath)).toEqual([
      { name: 'x', filePath, startLine: 1, endLine: 1, type: 'variable' },
    ]);
  });
});
