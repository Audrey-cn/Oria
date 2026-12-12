import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { zh } from '../../src/shared/i18n/locales/zh';
import { en } from '../../src/shared/i18n/locales/en';

const repoRoot = resolve(__dirname, '../..');
const oriaCoreShellPath = join(repoRoot, 'src/modules/oria-shell/components/OriaCoreChatShell.tsx');

function requiredThreadHeaderKeys(): string[] {
  const source = readFileSync(oriaCoreShellPath, 'utf8');
  const keys = new Set<string>();
  for (const match of source.matchAll(/ti\('([^']+)'\)/g)) {
    keys.add(`shell.threadHeader.${match[1]}`);
  }
  for (const match of source.matchAll(/'shell\.threadHeader\.([^']+)'/g)) {
    keys.add(`shell.threadHeader.${match[1]}`);
  }
  return [...keys].sort();
}

function mirroredThreadHeaderKeys(pack: Record<string, string>): string[] {
  return Object.keys(pack)
    .filter((key) => key.startsWith('shell.threadHeader.'))
    .sort();
}

describe('thread header i18n ownership', () => {
  it('provides both packs for every key the Hermes header menu references', () => {
    for (const key of requiredThreadHeaderKeys()) {
      expect(zh[key], `missing Chinese threadHeader label: ${key}`).toBeTruthy();
      expect(en[key], `missing English threadHeader label: ${key}`).toBeTruthy();
    }
  });

  it('keeps the mirrored Codex threadHeader keys in parity between the two packs', () => {
    expect(mirroredThreadHeaderKeys(en)).toEqual(mirroredThreadHeaderKeys(zh));
  });

  it('retains the Codex mirror anchors (copied from the unpacked app bundle)', () => {
    const keys = mirroredThreadHeaderKeys(zh);
    for (const anchor of [
      'shell.threadHeader.moreActions',
      'shell.threadHeader.copyActions',
      'shell.threadHeader.forkActions',
      'shell.threadHeader.simplified.pin',
      'shell.threadHeader.simplified.unpin',
      'shell.threadHeader.newChatInWorktree',
      'shell.threadHeader.copyAppLink',
    ]) {
      expect(keys).toContain(anchor);
    }
  });
});
