import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('tools/verify-ui.mjs', 'utf8');

describe('Settings UI verifier contract', () => {
  it('targets the canonical General page for appearance and notifications', () => {
    expect(source).toContain('\'[data-settings-nav-item="general"]\'');
    expect(source).not.toContain('/Appearance|\\u5916\\u89c2/');
    expect(source).not.toContain('/App & data|\\u5e94\\u7528\\u4e0e\\u6570\\u636e/');
  });

  it('requires the Settings shell and page geometry hooks', () => {
    expect(source).toContain('data-settings-shell');
    expect(source).toContain('data-settings-page');
    expect(source).toContain('data-settings-page-content');
  });
});
