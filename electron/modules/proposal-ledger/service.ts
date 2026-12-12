import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type {
  ProposalDecision,
  ProposalDecisionDetails,
  ProposalApplyOptions,
  ProposalLedgerItem,
  ProposalLedgerStore,
  ProposalListFilter,
  ProposalRecordInput,
} from './types';
import { clearSkillCache } from '../skill-injector';
import { appendWorkspaceMemory } from '../memory/workspace-store';

export interface ProposalLedgerServiceOptions {
  rootPath: string;
  now?: () => Date;
}

export interface ProposalLedgerService {
  recordProposal(input: ProposalRecordInput): Promise<ProposalLedgerItem>;
  decideProposal(
    id: string,
    decision: ProposalDecision,
    details?: ProposalDecisionDetails
  ): Promise<ProposalLedgerItem>;
  applyProposal(id: string, options?: ProposalApplyOptions): Promise<ProposalLedgerItem>;
  getProposal(id: string): Promise<ProposalLedgerItem | undefined>;
  listProposals(filter?: ProposalListFilter): Promise<ProposalLedgerItem[]>;
  projectRpeProposal(
    input: ProposalRecordInput,
    receipt: NonNullable<ProposalLedgerItem['rpeReceipt']>,
    status: 'pending' | 'approved' | 'rejected' | 'applied'
  ): ProposalLedgerItem;
}

const STORE_FILE = 'proposal-ledger.json';

function stableProposalId(input: ProposalRecordInput): string {
  const identity = [
    input.sessionId,
    input.runId ?? '',
    input.stepId ?? '',
    input.kernelId ?? '',
    input.kind,
    input.scope ?? '',
    input.name ?? '',
    input.content,
  ];
  // Keep memory/skill IDs byte-for-byte compatible with the original ledger.
  if (input.kind === 'plan' || input.kind === 'deliverable') {
    identity.push(
      JSON.stringify([
        input.title ?? '',
        input.summary ?? '',
        input.format ?? '',
        input.artifactPath ?? '',
        input.authorBot ?? '',
        input.reviewerBot ?? '',
        (input.options ?? []).map((option) => [
          option.id,
          option.label,
          option.summary ?? '',
          option.format ?? '',
          option.content ?? '',
          option.artifactPath ?? '',
        ]),
      ])
    );
  }
  const payload = identity.join('\u001f');
  return `proposal-${createHash('sha256').update(payload).digest('hex').slice(0, 24)}`;
}

function emptyStore(): ProposalLedgerStore {
  return { proposals: [] };
}

function readStore(filePath: string): ProposalLedgerStore {
  if (!existsSync(filePath)) return emptyStore();
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<ProposalLedgerStore>;
    return {
      proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
    };
  } catch {
    return emptyStore();
  }
}

function writeStore(filePath: string, store: ProposalLedgerStore): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  writeFileSync(tempPath, JSON.stringify(store, null, 2), 'utf-8');
  renameSync(tempPath, filePath);
}

function slugifySkillName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'proposed-skill'
  );
}

function appendProjectMemory(proposal: ProposalLedgerItem, workspaceRoot: string): string {
  const section = [
    `## Proposal ${proposal.id}`,
    '',
    proposal.reason ? `Reason: ${proposal.reason}` : undefined,
    '',
    proposal.content.trim(),
    '',
  ]
    .filter((line): line is string => line !== undefined)
    .join('\n');
  return appendWorkspaceMemory(workspaceRoot, section);
}

function writeSkillDraft(proposal: ProposalLedgerItem, rootPath: string): string {
  const name = proposal.name?.trim() || 'proposed-skill';
  const slug = slugifySkillName(name);
  const target = join(rootPath, 'skills', slug, 'SKILL.md');
  const content = [
    '---',
    `name: ${slug}`,
    `description: ${proposal.reason?.replace(/\s+/g, ' ').trim() || `Proposed skill: ${name}`}`,
    '---',
    '',
    `# ${name}`,
    '',
    proposal.content.trim(),
    '',
  ].join('\n');
  if (existsSync(target) && readFileSync(target, 'utf-8') !== content) {
    throw new Error(`Skill proposal conflict: ${target} already contains a different skill.`);
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf-8');
  clearSkillCache();
  return target;
}

function assertProposalDecision(decision: ProposalDecision): void {
  if (decision !== 'approved' && decision !== 'rejected' && decision !== 'archived') {
    throw new Error(`Unsupported proposal decision: ${String(decision)}`);
  }
}

export function createProposalLedgerService(
  options: ProposalLedgerServiceOptions
): ProposalLedgerService {
  const rootPath = options.rootPath;
  const filePath = join(rootPath, STORE_FILE);
  const now = options.now ?? (() => new Date());

  const read = () => readStore(filePath);
  const write = (store: ProposalLedgerStore) => writeStore(filePath, store);

  return {
    async recordProposal(input) {
      if (input.stepId?.startsWith('rpe-review:') || Object.hasOwn(input, 'rpeReceipt')) {
        throw new Error('RPE workflow proposals require a Host receipt.');
      }
      const store = read();
      const id = stableProposalId(input);
      const existing = store.proposals.find((proposal) => proposal.id === id);
      const timestamp = now().toISOString();

      if (existing) {
        const updated: ProposalLedgerItem = {
          ...existing,
          ...input,
          id,
          status: existing.status,
          createdAt: existing.createdAt,
          decidedAt: existing.decidedAt,
          appliedAt: existing.appliedAt,
          appliedTarget: existing.appliedTarget,
          ...(existing.status !== 'pending'
            ? { selectedOptionId: existing.selectedOptionId, comments: existing.comments }
            : {}),
          updatedAt: timestamp,
        };
        store.proposals = store.proposals.map((proposal) =>
          proposal.id === id ? updated : proposal
        );
        write(store);
        return updated;
      }

      const item: ProposalLedgerItem = {
        ...input,
        id,
        status: 'pending',
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      store.proposals = [item, ...store.proposals];
      write(store);
      return item;
    },

    async decideProposal(id, decision, details = {}) {
      assertProposalDecision(decision);
      const store = read();
      const existing = store.proposals.find((proposal) => proposal.id === id);
      if (!existing) throw new Error(`Proposal not found: ${id}`);
      if (existing.rpeReceipt) throw new Error('Review this proposal through the RPE Host.');
      if (existing.status === 'applied' || existing.status === 'archived') return existing;
      if (
        details.selectedOptionId !== undefined &&
        !existing.options?.some((option) => option.id === details.selectedOptionId)
      ) {
        throw new Error(`Unknown proposal option: ${details.selectedOptionId}`);
      }

      const timestamp = now().toISOString();
      const updated: ProposalLedgerItem = {
        ...existing,
        ...(details.selectedOptionId !== undefined
          ? { selectedOptionId: details.selectedOptionId }
          : {}),
        ...(details.comments !== undefined ? { comments: details.comments } : {}),
        status: decision,
        updatedAt: timestamp,
        decidedAt: timestamp,
      };
      store.proposals = store.proposals.map((proposal) =>
        proposal.id === id ? updated : proposal
      );
      write(store);
      return updated;
    },

    async applyProposal(id, options = {}) {
      const store = read();
      const existing = store.proposals.find((proposal) => proposal.id === id);
      if (!existing) throw new Error(`Proposal not found: ${id}`);
      if (existing.rpeReceipt) throw new Error('Run this proposal through the RPE Host.');
      if (existing.status !== 'approved') {
        throw new Error(`Proposal must be approved before apply: ${id}`);
      }

      const appliedTarget =
        existing.kind === 'memory'
          ? existing.scope === 'project' && options.workspaceRoot
            ? appendProjectMemory(existing, options.workspaceRoot)
            : undefined
          : existing.kind === 'skill'
            ? writeSkillDraft(existing, rootPath)
            : undefined;

      if (!appliedTarget) {
        throw new Error(`Proposal cannot be applied without a supported target: ${id}`);
      }

      const timestamp = now().toISOString();
      const updated: ProposalLedgerItem = {
        ...existing,
        status: 'applied',
        updatedAt: timestamp,
        appliedAt: timestamp,
        appliedTarget,
      };
      store.proposals = store.proposals.map((proposal) =>
        proposal.id === id ? updated : proposal
      );
      write(store);
      return updated;
    },

    async getProposal(id) {
      return read().proposals.find((proposal) => proposal.id === id);
    },

    async listProposals(filter = {}) {
      return read().proposals.filter((proposal) => {
        if (filter.status && proposal.status !== filter.status) return false;
        if (filter.kind && proposal.kind !== filter.kind) return false;
        if (filter.sessionId && proposal.sessionId !== filter.sessionId) return false;
        return true;
      });
    },

    projectRpeProposal(input, rpeReceipt, status) {
      const store = read();
      const id = `proposal-rpe-${createHash('sha256').update(rpeReceipt.operationId).digest('hex')}`;
      const existing = store.proposals.find((proposal) => proposal.id === id);
      const timestamp = now().toISOString();
      const proposal: ProposalLedgerItem = {
        ...input,
        id,
        rpeReceipt,
        status,
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
        ...(status !== 'pending' ? { decidedAt: existing?.decidedAt ?? timestamp } : {}),
        ...(status === 'applied' ? { appliedAt: existing?.appliedAt ?? timestamp } : {}),
      };
      store.proposals = [proposal, ...store.proposals.filter((item) => item.id !== id)];
      write(store);
      return proposal;
    },
  };
}
