import type { AppSettings } from '../../../types';

export type AdvisoryAgentId = 'codex' | 'claude-code';

export interface AdvisoryDelegationHint {
  agentId: AdvisoryAgentId;
  mode: 'read-only-advisory';
  source: 'user-mention';
}

export interface AdvisoryMentionItem {
  id: `advisory:${AdvisoryAgentId}`;
  label: 'Codex' | 'Claude';
  description: string;
  category: 'sub-agent';
}

const ROUTE = /^@(Codex|Claude)(?:\s+|$)/i;

export function parseAdvisoryMention(input: string): {
  message: string;
  advisory?: AdvisoryDelegationHint;
} {
  const trimmed = input.trim();
  const first = trimmed.match(ROUTE);
  if (!first) return { message: trimmed };

  const remainder = trimmed.slice(first[0].length).trim();
  if (ROUTE.test(remainder)) {
    throw new Error('Choose one Sub-agent per message.');
  }

  return {
    message: remainder,
    advisory: {
      agentId: first[1].toLowerCase() === 'codex' ? 'codex' : 'claude-code',
      mode: 'read-only-advisory',
      source: 'user-mention',
    },
  };
}

export function buildAdvisoryMentionItems(
  language: AppSettings['language'],
  hasProject: boolean
): AdvisoryMentionItem[] {
  if (!hasProject) return [];

  const zh = language === 'zh';
  return [
    {
      id: 'advisory:codex',
      label: 'Codex',
      description: zh ? '只读检查当前项目' : 'Read-only investigation of this project',
      category: 'sub-agent',
    },
    {
      id: 'advisory:claude-code',
      label: 'Claude',
      description: zh ? '只读检查当前项目' : 'Read-only investigation of this project',
      category: 'sub-agent',
    },
  ];
}
