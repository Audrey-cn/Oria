import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectCurrentChangesReviewPayload } from '../../electron/modules/code-review/service';

describe('current changes review payload', () => {
  it('keeps staged unstaged and bounded untracked evidence in the provider payload', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-review-current-'));
    execFileSync('git', ['init', root]);
    execFileSync('git', ['-C', root, 'config', 'user.email', 'test@newcc.local']);
    execFileSync('git', ['-C', root, 'config', 'user.name', 'NewCC Test']);
    writeFileSync(join(root, 'staged.txt'), 'base staged\n');
    writeFileSync(join(root, 'unstaged.txt'), 'base unstaged\n');
    execFileSync('git', ['-C', root, 'add', 'staged.txt', 'unstaged.txt']);
    execFileSync('git', ['-C', root, 'commit', '-m', 'base']);
    writeFileSync(join(root, 'staged.txt'), 'base staged\nSTAGED_MARKER\n');
    execFileSync('git', ['-C', root, 'add', 'staged.txt']);
    writeFileSync(join(root, 'unstaged.txt'), `base unstaged\n${'UNSTAGED_MARKER\n'.repeat(900)}`);
    writeFileSync(join(root, 'untracked.txt'), 'UNTRACKED_MARKER\n');
    mkdirSync(join(root, 'links'));
    symlinkSync('/etc/hosts', join(root, 'links', 'outside'));

    const payload = await collectCurrentChangesReviewPayload(root);

    expect(payload).toContain('STAGED_MARKER');
    expect(payload).toContain('UNSTAGED_MARKER');
    expect(payload).toContain('untracked.txt');
    expect(payload).toContain('UNTRACKED_MARKER');
    expect(payload).toContain('manifest-sha256=');
    expect(payload).not.toContain('/etc/hosts');
    expect(payload?.length).toBeLessThan(16_000);
  });
});
