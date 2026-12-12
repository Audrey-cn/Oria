import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Runs the same static guard as `node tools/verify-css-tokens.mjs`: every
// var(--oria-*) reference in src/ must resolve to a definition somewhere in src/.
const scriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../tools/verify-css-tokens.mjs'
);

describe('css token definitions (static guard)', () => {
  it('every var(--oria-*) reference has a definition', () => {
    let output = '';
    try {
      output = execFileSync(process.execPath, [scriptPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const detail = error as { stdout?: string; stderr?: string; message?: string };
      throw new Error(
        `verify-css-tokens.mjs failed:\n${detail.stderr ?? ''}${detail.stdout ?? ''}${detail.message ?? ''}`
      );
    }
    expect(output).toContain('every var(--oria-*) reference has a definition');
  });
});
