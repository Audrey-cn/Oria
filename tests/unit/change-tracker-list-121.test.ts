import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { changeTrackerService } from '../../electron/modules/change-tracker/service';

describe('change tracker change list', () => {
  it('lists every changed file, including the 121st, with no silent 120 cap', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oria-change-list-'));
    execFileSync('git', ['init', root]);
    execFileSync('git', ['-C', root, 'config', 'user.email', 'test@oria.local']);
    execFileSync('git', ['-C', root, 'config', 'user.name', 'Oria Test']);
    for (let i = 0; i < 121; i += 1) {
      writeFileSync(join(root, `f${String(i).padStart(3, '0')}.txt`), `content ${i}\n`);
    }

    const result = await changeTrackerService.listChanges(root);

    expect(result.backend).toBe('git');
    expect(result.changedFiles).toHaveLength(121);
    expect(result.changedFiles.map((file) => file.path)).toContain('f120.txt');
  });
});
