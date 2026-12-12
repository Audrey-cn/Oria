import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const productionUserData = mkdtempSync(join(tmpdir(), 'newcc-production-learning-root-'));

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) =>
      name === 'home' ? join(productionUserData, 'home') : productionUserData,
  },
}));

import {
  createProductionProposalLedgerService,
  getProductionLearningRootPath,
} from '@electron/modules/proposal-ledger/production';
import { scanSkills } from '@electron/modules/skill-injector';
import { buildSkillLoadTool } from '@electron/modules/tool-registry/skill-tools';

afterAll(() => {
  if (existsSync(productionUserData)) rmSync(productionUserData, { recursive: true, force: true });
});

describe('production learning root', () => {
  it('uses Electron userData for the ledger and immediately discoverable applied skills', async () => {
    expect(getProductionLearningRootPath()).toBe(productionUserData);
    const ledger = createProductionProposalLedgerService();
    const proposal = await ledger.recordProposal({
      sessionId: 'session-production',
      kind: 'skill',
      name: 'Production Root Skill',
      content: 'Use the production learning root.',
      reason: 'Ledger and discovery must agree.',
    });

    await ledger.decideProposal(proposal.id, 'approved');
    await ledger.applyProposal(proposal.id);

    expect(scanSkills(getProductionLearningRootPath()).map((skill) => skill.name)).toContain(
      'production-root-skill'
    );
    const load = buildSkillLoadTool({
      rootDir: getProductionLearningRootPath(),
      commandsDir: join(productionUserData, 'home', '.claude', 'commands'),
    });
    await expect(
      load.execute(
        { name: 'production-root-skill' },
        { agentId: 'production-test', iteration: 1, runId: 'run-production' }
      )
    ).resolves.toContain('Use the production learning root.');
  });
});
