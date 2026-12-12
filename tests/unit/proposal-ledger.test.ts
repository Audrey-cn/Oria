import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createProposalLedgerService } from '../../electron/modules/proposal-ledger/service';
import { clearSkillCache, scanSkills } from '../../electron/modules/skill-injector';

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'new-cc-proposal-ledger-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('proposal ledger service', () => {
  it('deduplicates proposals by source and persists review decisions', async () => {
    const root = tempRoot();
    const ledger = createProposalLedgerService({ rootPath: root });

    const first = await ledger.recordProposal({
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'memory-project',
      kernelId: 'oriaCore',
      kind: 'memory',
      scope: 'project',
      content: 'Use cooperative JSONL for future kernel adapters.',
      reason: 'Observed during Hermes integration.',
    });
    const second = await ledger.recordProposal({
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'memory-project',
      kernelId: 'oriaCore',
      kind: 'memory',
      scope: 'project',
      content: 'Use cooperative JSONL for future kernel adapters.',
      reason: 'Observed during Hermes integration.',
    });

    expect(second.id).toBe(first.id);
    expect(await ledger.listProposals()).toHaveLength(1);

    const approved = await ledger.decideProposal(first.id, 'approved');
    expect(approved).toMatchObject({
      id: first.id,
      status: 'approved',
      kind: 'memory',
      scope: 'project',
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'memory-project',
      kernelId: 'oriaCore',
    });
    expect(approved.decidedAt).toBeTruthy();

    const restored = createProposalLedgerService({ rootPath: root });
    expect(await restored.getProposal(first.id)).toMatchObject({
      id: first.id,
      status: 'approved',
      content: 'Use cooperative JSONL for future kernel adapters.',
    });
  });

  it('lists proposals by status and rejects missing decisions', async () => {
    const ledger = createProposalLedgerService({ rootPath: tempRoot() });

    const skill = await ledger.recordProposal({
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'skill-protocol',
      kind: 'skill',
      name: 'newcc-hermes-protocol',
      content: 'Emit New CC JSONL events.',
      reason: 'Cooperative kernel integration.',
    });

    await expect(ledger.decideProposal('missing-id', 'rejected')).rejects.toThrow(
      'Proposal not found'
    );
    await ledger.decideProposal(skill.id, 'archived');

    expect(await ledger.listProposals({ status: 'pending' })).toHaveLength(0);
    expect(await ledger.listProposals({ status: 'archived' })).toMatchObject([
      {
        id: skill.id,
        kind: 'skill',
        name: 'newcc-hermes-protocol',
        status: 'archived',
      },
    ]);
  });

  it('rejects applied as a review decision', async () => {
    const ledger = createProposalLedgerService({ rootPath: tempRoot() });
    const proposal = await ledger.recordProposal({
      sessionId: 'session-1',
      kind: 'skill',
      name: 'NewCC Protocol',
      content: 'Emit structured proposal events.',
    });

    await expect(ledger.decideProposal(proposal.id, 'applied' as never)).rejects.toThrow(
      'Unsupported proposal decision'
    );
  });

  it('applies approved project memory proposals to workspace memory', async () => {
    const root = tempRoot();
    const workspaceRoot = tempRoot();
    const ledger = createProposalLedgerService({ rootPath: root });
    const proposal = await ledger.recordProposal({
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'memory-project',
      kind: 'memory',
      scope: 'project',
      content: 'Prefer proposal ledger tests for memory changes.',
      reason: 'Keeps Hermes memory writes auditable.',
    });

    await ledger.decideProposal(proposal.id, 'approved');
    const applied = await ledger.applyProposal(proposal.id, { workspaceRoot });

    expect(applied.status).toBe('applied');
    expect(applied.appliedAt).toBeTruthy();
    const memoryPath = join(workspaceRoot, '.oria', 'memory.md');
    expect(applied.appliedTarget).toBe(memoryPath);
    expect(readFileSync(memoryPath, 'utf-8')).toContain(
      'Prefer proposal ledger tests for memory changes.'
    );
  });

  it('applies approved skill proposals as user skill drafts', async () => {
    const root = tempRoot();
    const ledger = createProposalLedgerService({ rootPath: root });
    const proposal = await ledger.recordProposal({
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'skill-protocol',
      kind: 'skill',
      name: 'NewCC Hermes Protocol',
      content: 'Emit New CC JSONL events for cooperative kernels.',
      reason: 'Hermes can cooperate through structured events.',
    });

    await ledger.decideProposal(proposal.id, 'approved');
    const applied = await ledger.applyProposal(proposal.id);

    expect(applied.status).toBe('applied');
    expect(applied.appliedTarget).toBe(join(root, 'skills', 'newcc-hermes-protocol', 'SKILL.md'));
    expect(existsSync(applied.appliedTarget ?? '')).toBe(true);
    expect(readFileSync(applied.appliedTarget ?? '', 'utf-8')).toContain(
      'Emit New CC JSONL events for cooperative kernels.'
    );
  });

  it('refreshes skill discovery immediately after applying an approved named skill', async () => {
    const root = tempRoot();
    const ledger = createProposalLedgerService({ rootPath: root });
    expect(scanSkills(root)).toEqual([]);
    const proposal = await ledger.recordProposal({
      sessionId: 'session-1',
      kind: 'skill',
      name: 'Instant Discovery',
      content: 'UNIQUE_DISCOVERY_BODY',
      reason: 'Make the reviewed skill available without restart.',
    });

    await ledger.decideProposal(proposal.id, 'approved');
    await ledger.applyProposal(proposal.id);

    expect(scanSkills(root).map((skill) => skill.name)).toContain('instant-discovery');
    clearSkillCache();
  });

  it('rejects applying a skill proposal over a different existing skill', async () => {
    const root = tempRoot();
    const existingDir = join(root, 'skills', 'existing-skill');
    const existingPath = join(existingDir, 'SKILL.md');
    mkdirSync(existingDir, { recursive: true });
    writeFileSync(existingPath, 'existing reviewed skill', 'utf-8');
    const ledger = createProposalLedgerService({ rootPath: root });
    const proposal = await ledger.recordProposal({
      sessionId: 'session-1',
      kind: 'skill',
      name: 'Existing Skill',
      content: 'replacement body',
    });
    await ledger.decideProposal(proposal.id, 'approved');

    await expect(ledger.applyProposal(proposal.id)).rejects.toThrow(/conflict/i);
    expect(readFileSync(existingPath, 'utf-8')).toBe('existing reviewed skill');
  });
});

describe('plan and deliverable ledger records', () => {
  it('preserves legacy identity and gives distinct option content distinct proposal identities', async () => {
    const ledger = createProposalLedgerService({ rootPath: tempRoot() });
    const old = { sessionId: 's', kind: 'skill' as const, content: 'body' };
    const legacy = await ledger.recordProposal(old);
    expect(legacy.id).toBe('proposal-1f948ba9926040c562319d66');
    expect((await ledger.recordProposal({ ...old, title: 'Additional display metadata' })).id).toBe(
      legacy.id
    );
    const plan = {
      sessionId: 's',
      kind: 'plan' as const,
      title: 'Plan',
      content: '',
      artifactPath: '/tmp/a.md',
      options: [{ id: 'a', label: 'A', content: 'one' }],
    };
    const first = await ledger.recordProposal(plan);
    expect((await ledger.recordProposal(plan)).id).toBe(first.id);
    expect(
      (await ledger.recordProposal({ ...plan, options: [{ id: 'a', label: 'A', content: 'two' }] }))
        .id
    ).not.toBe(first.id);
    expect((await ledger.recordProposal({ ...plan, artifactPath: '/tmp/b.md' })).id).not.toBe(
      first.id
    );
  });

  it('persists selection and comments across reload and refuses unknown selected options', async () => {
    const root = tempRoot();
    const ledger = createProposalLedgerService({ rootPath: root });
    const proposal = await ledger.recordProposal({
      sessionId: 's',
      kind: 'deliverable',
      title: 'Review',
      content: '',
      format: 'html',
      authorBot: 'Builder',
      reviewerBot: 'Reviewer',
      options: [{ id: 'b', label: 'B', artifactPath: '/tmp/b.html' }],
    });
    await expect(
      ledger.decideProposal(proposal.id, 'approved', { selectedOptionId: 'invalid' })
    ).rejects.toThrow(/option/i);
    await ledger.decideProposal(proposal.id, 'approved', {
      selectedOptionId: 'b',
      comments: 'Ready',
    });
    expect(
      await createProposalLedgerService({ rootPath: root }).getProposal(proposal.id)
    ).toMatchObject({
      status: 'approved',
      selectedOptionId: 'b',
      comments: 'Ready',
      authorBot: 'Builder',
      reviewerBot: 'Reviewer',
      options: [{ id: 'b', label: 'B', artifactPath: '/tmp/b.html' }],
    });
    await ledger.recordProposal({
      sessionId: 's',
      kind: 'deliverable',
      title: 'Review',
      content: '',
      format: 'html',
      authorBot: 'Builder',
      reviewerBot: 'Reviewer',
      options: [{ id: 'b', label: 'B', artifactPath: '/tmp/b.html' }],
    });
    expect(await ledger.getProposal(proposal.id)).toMatchObject({
      status: 'approved',
      selectedOptionId: 'b',
      comments: 'Ready',
    });
  });

  it.each(['plan', 'deliverable'] as const)('never writes a %s to user skills', async (kind) => {
    const root = tempRoot();
    const ledger = createProposalLedgerService({ rootPath: root });
    const proposal = await ledger.recordProposal({
      sessionId: 's',
      kind,
      title: 'Not a skill',
      content: 'body',
    });
    await ledger.decideProposal(proposal.id, 'approved');
    await expect(ledger.applyProposal(proposal.id)).rejects.toThrow(
      /cannot be applied|unsupported/i
    );
    expect(existsSync(join(root, 'skills'))).toBe(false);
  });
});

it('keeps review receipts when a ledger-shaped or stale record input is replayed', async () => {
  const ledger = createProposalLedgerService({ rootPath: tempRoot() });
  const input = {
    sessionId: 'replay',
    kind: 'plan' as const,
    title: 'Replay',
    content: 'Base',
    options: [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ],
    selectedOptionId: 'a',
    comments: 'Initial',
  };
  const recorded = await ledger.recordProposal(input);
  await ledger.decideProposal(recorded.id, 'approved', {
    selectedOptionId: 'b',
    comments: 'Reviewed',
  });
  expect(
    await ledger.recordProposal({ ...input, status: 'pending' } as typeof input)
  ).toMatchObject({ status: 'approved', selectedOptionId: 'b', comments: 'Reviewed' });
});
