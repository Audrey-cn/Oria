import { WORKSPACE_MEMORY_RELATIVE_PATH } from '../../shared/workspace-dotfiles';
import type { ContextBudgetBucket, ContextItemKind } from './types';

export const DEFAULT_BUDGET_TOKENS = 24000;
export const CONTEXT_WARNING_THRESHOLD = 0.7;
export const CONTEXT_COMPACT_THRESHOLD = 0.85;
export const MAX_CONTEXT_FILE_CHARS = 12000;
export const MAX_TEXT_FILE_BYTES = 512 * 1024;
export const MAX_ATTACHMENT_METADATA_BYTES = 16 * 1024 * 1024;
export const LOCKED_CONTEXT_ITEM_KINDS = new Set<ContextItemKind>(['system', 'active-request']);
export const RECENT_MESSAGE_LIMIT = 12;
export const MAX_TOOL_DIGESTS = 8;
export const MAX_HISTORY_ITEM_TOKENS = 360;
export const MAX_ACTIVE_REQUEST_TOKENS = 6000;
export const MAX_INSTRUCTION_ITEM_TOKENS = 1800;
export const MAX_COMPACT_SUMMARY_TOKENS = 2400;
export const MAX_TOOL_DIGEST_ITEM_TOKENS = 900;
export const MAX_EXPLICIT_FILE_ITEMS = 4;
export const MAX_ATTACHMENT_ITEMS = 4;
export const MAX_RECENT_FILE_ITEMS = 4;
export const MAX_EXPLICIT_FILE_TOKENS = 1800;
export const MAX_ATTACHMENT_ITEM_TOKENS = 2200;
export const MAX_RECENT_FILE_TOKENS = 1200;
export const MAX_CHANGED_FILE_TOKENS = 900;
export const MAX_RG_SNIPPETS = 2;
export const MAX_RG_ITEM_TOKENS = 900;
export const MAX_TOOL_RAW_CHARS = 16000;
export const MAX_TOOL_INPUT_CHARS = 4000;

// Repo map (structural code map injected into context).
export const MAX_REPO_MAP_TOKENS = 1200;
export const REPO_MAP_FILES_WALK_LIMIT = 600;
export const REPO_MAP_MAX_FILE_BYTES = 100_000;
export const REPO_MAP_CACHE_TTL_MS = 30_000;

export const PROJECT_INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', WORKSPACE_MEMORY_RELATIVE_PATH];

export const BUDGET_BUCKETS: Record<ContextBudgetBucket, { label: string; ratio: number }> = {
  systemRules: { label: 'System rules / safety', ratio: 0.1 },
  projectInstructions: { label: 'Project rules / memory', ratio: 0.15 },
  recentMessages: { label: 'Recent conversation', ratio: 0.3 },
  compactSummaries: { label: 'Compact summaries', ratio: 0.2 },
  filesAndTools: { label: 'Files / diff / tool digests', ratio: 0.2 },
  reserved: { label: 'Reserved headroom', ratio: 0.05 },
};
