import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const mapPath = resolve(process.cwd(), 'docs/oria-core/desktop-parity-map.md');

describe('Hermes Desktop parity map', () => {
  it('classifies official Desktop capability groups with exact source references', () => {
    const body = readFileSync(mapPath, 'utf8');

    for (const heading of [
      'Composer',
      'Settings',
      'Native bridge',
      'Connection lifecycle',
      'Capability hubs',
      'Voice and ambient surfaces',
    ]) {
      expect(body).toContain(`### ${heading}`);
    }

    for (const source of [
      'runtime/oria-engine/apps/desktop/electron/preload.ts',
      'runtime/oria-engine/apps/desktop/src/hermes.ts',
      'runtime/oria-engine/apps/desktop/src/app/chat/composer/',
      'runtime/oria-engine/apps/desktop/src/app/settings/model-settings.tsx',
      'runtime/oria-engine/apps/desktop/src/app/settings/providers-settings.tsx',
    ]) {
      expect(body).toContain(source);
    }

    for (const status of ['integrated', 'partial', 'planned', 'deferred', 'rejected']) {
      expect(body).toContain(`\`${status}\``);
    }
  });
});
