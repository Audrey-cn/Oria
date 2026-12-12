import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { extractPreviewPaths } from './previewDirectives';

export type ProposalFormat = 'markdown' | 'html';
export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'archived' | 'applied';
export type ProposalDecision = 'approved' | 'rejected';
export interface ProposalOption {
  id: string;
  label: string;
  summary?: string;
  format?: ProposalFormat;
  content?: string;
  artifactPath?: string;
}
export interface Proposal {
  id?: string;
  title: string;
  summary?: string;
  format?: ProposalFormat;
  content?: string;
  artifactPath?: string;
  authorBot?: string;
  reviewerBot?: string;
  options?: ProposalOption[];
  kind?: 'plan' | 'deliverable' | 'skill';
  selectedOptionId?: string;
  comments?: string;
  status?: ProposalStatus;
}
export interface ProposalDecisionDetails {
  selectedOptionId?: string;
  comments?: string;
}

export function recommendedProposalOption(options?: ProposalOption[]) {
  return (
    options?.find((option) =>
      /推荐|\brecommended\b/i.test(`${option.label} ${option.summary ?? ''}`)
    ) ?? options?.[0]
  );
}

export function selectedProposalOption(proposal: Proposal, selectedOptionId?: string) {
  const id = selectedOptionId ?? proposal.selectedOptionId;
  return (
    proposal.options?.find((option) => option.id === id) ??
    recommendedProposalOption(proposal.options)
  );
}

export function proposalProceedLabel(
  language: 'zh' | 'en',
  option?: ProposalOption,
  kind?: Proposal['kind']
) {
  if (kind === 'skill') return language === 'zh' ? '应用技能' : 'Apply skill';
  const label = option?.label.trim();
  const short = label && label.length > 32 ? `${label.slice(0, 31)}…` : label;
  if (language === 'zh') return short ? `批准执行（${short}）` : '批准执行';
  return short ? `Proceed (${short})` : 'Proceed';
}

function looksLikeHtml(text: string): boolean {
  return /^\s*<(?:!doctype html|html|head|body|main|section|article|div|h[1-6]|p|table)(?:\s|>)/i.test(
    text
  );
}

export function composeUnifiedProposalMarkdown(proposal: Proposal): string | undefined {
  const options = proposal.options;
  if (
    !options ||
    options.length < 2 ||
    !options.every(
      (option) =>
        option.content?.trim() &&
        (option.format ?? proposal.format) !== 'html' &&
        !/\.html?(?:[?#]|$)/i.test(option.artifactPath ?? '') &&
        (option.format === 'markdown' || !looksLikeHtml(option.content))
    )
  )
    return undefined;

  const sections = options.map((option) =>
    Array.from(
      new Set(
        [`## ${option.label}`, option.summary?.trim(), option.content?.trim()].filter(Boolean)
      )
    ).join('\n\n')
  );
  const intro = [proposal.summary?.trim(), proposal.content?.trim()].filter(
    (value) =>
      value &&
      !options.some(
        (option) => value === option.content?.trim() || value === option.summary?.trim()
      )
  );
  return [...new Set(intro), sections.join('\n\n---\n\n')].join('\n\n');
}

export function isClosedProposalFence(source: string): boolean {
  const opening = /^ {0,3}(`{3,}|~{3,})[ \t]*(?:oria|newcc)-proposal[ \t]*\r?\n/.exec(source);
  const closing = /\n {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(source);
  return Boolean(
    opening && closing && opening[1][0] === closing[1][0] && closing[1].length >= opening[1].length
  );
}

const proposalParser = unified().use(remarkParse);

export function extractProposalBlocks(text: string) {
  const blocks: { start: number; end: number; proposal: Proposal }[] = [];
  if (!/(?:oria|newcc)-proposal/.test(text)) return blocks;
  visit(proposalParser.parse(text), 'code', (node) => {
    if (node.lang !== 'oria-proposal' && node.lang !== 'newcc-proposal') return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined || !isClosedProposalFence(text.slice(start, end)))
      return;
    const proposal = parseProposalJson(node.value);
    if (proposal) blocks.push({ start, end, proposal });
  });
  return blocks;
}

export function extractProposalArtifactPaths(text: string): string[] {
  const paths = new Set<string>();
  for (const { proposal } of extractProposalBlocks(text)) {
    if (proposal.artifactPath) paths.add(proposal.artifactPath);
    for (const option of proposal.options ?? []) {
      if (option.artifactPath) paths.add(option.artifactPath);
    }
  }
  return [...paths];
}

export function extractClaimedInlineArtifactPaths(text: string): ReadonlySet<string> {
  return new Set([...extractProposalArtifactPaths(text), ...extractPreviewPaths(text)]);
}

export function proposalPreviewDocument(proposal: Proposal, selectedOptionId?: string) {
  const unified =
    selectedOptionId === undefined ? composeUnifiedProposalMarkdown(proposal) : undefined;
  if (unified) {
    return {
      option: undefined,
      path: undefined,
      format: 'markdown' as const,
      inline: unified,
      fallback: unified,
    };
  }
  const option = selectedProposalOption(proposal, selectedOptionId);
  const path =
    option?.artifactPath ?? (option?.content === undefined ? proposal.artifactPath : undefined);
  const content = option?.content ?? (option?.artifactPath ? undefined : proposal.content);
  const inferredHtml =
    /\.html?(?:[?#]|$)/i.test(path ?? '') || Boolean(content && looksLikeHtml(content));
  const format =
    option?.format ??
    (option && inferredHtml ? 'html' : (proposal.format ?? (inferredHtml ? 'html' : 'markdown')));
  const summary = option?.summary ?? proposal.summary;

  // A short plain-text description alongside a file is teaser copy.
  const hasInlineDocument =
    content?.trim() &&
    (!path ||
      (content.trim() !== summary?.trim() &&
        (content.trim().split(/\r?\n/).length > 2 ||
          content.trim().length > 240 ||
          /^(?:\s*#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|\s*[<|`])/m.test(content))));
  return {
    option,
    path,
    format,
    inline: hasInlineDocument ? content : undefined,
    fallback: content || summary || proposal.title,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function optionalStrings(value: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => value[key] === undefined || typeof value[key] === 'string');
}
function validFormat(value: unknown): boolean {
  return value === undefined || value === 'markdown' || value === 'html';
}
function validOption(value: unknown): value is ProposalOption {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    !!value.id.trim() &&
    typeof value.label === 'string' &&
    !!value.label.trim() &&
    optionalStrings(value, ['summary', 'content', 'artifactPath']) &&
    validFormat(value.format)
  );
}

/** Only explicit structured proposal fences should call this parser. */
export function parseProposalJson(code: string): Proposal | null {
  try {
    const value: unknown = JSON.parse(code);
    if (!isObject(value) || typeof value.title !== 'string' || !value.title.trim()) return null;
    if (
      !optionalStrings(value, [
        'id',
        'summary',
        'content',
        'artifactPath',
        'authorBot',
        'reviewerBot',
        'selectedOptionId',
        'comments',
      ]) ||
      !validFormat(value.format)
    )
      return null;
    if (value.kind !== undefined && value.kind !== 'plan' && value.kind !== 'deliverable')
      return null;
    if (
      value.status !== undefined &&
      !['pending', 'approved', 'rejected', 'archived', 'applied'].includes(String(value.status))
    )
      return null;
    if (value.options !== undefined) {
      if (!Array.isArray(value.options) || !value.options.every(validOption)) return null;
      if (new Set(value.options.map((option) => option.id)).size !== value.options.length)
        return null;
    }
    if (
      value.selectedOptionId !== undefined &&
      !(value.options as ProposalOption[] | undefined)?.some(
        (option) => option.id === value.selectedOptionId
      )
    )
      return null;
    return value as unknown as Proposal;
  } catch {
    return null;
  }
}

const decisionPreambles = {
  approved:
    'Proceed with this approved proposal and the selected option. Follow the review comments.',
  rejected: 'Revise this proposal using the review comments, then present it for review again.',
  rejectedOption:
    'Revise this proposal using the review comments and selected option context, then present it for review again.',
};

export interface ParsedProposalDecision {
  decision: ProposalDecision;
  title: string;
  selectedOptionLabel?: string;
  comments?: string;
}

function decisionPreamble(text: string) {
  return Object.values(decisionPreambles).find((line) => text.startsWith(line));
}

export function readProposalDecision(
  text: string
): (ParsedProposalDecision & { proposalId?: string }) | null {
  const source = text.trimStart();
  const preamble = decisionPreamble(source);
  if (!preamble) return null;
  try {
    const decision = preamble === decisionPreambles.approved ? 'approved' : 'rejected';
    const payload: unknown = JSON.parse(source.slice(preamble.length));
    if (
      !isObject(payload) ||
      payload.type !== 'proposal_decision' ||
      payload.decision !== decision ||
      !isObject(payload.proposal) ||
      typeof payload.proposal.title !== 'string' ||
      !payload.proposal.title.trim()
    )
      return null;
    const selectedOptionLabel =
      isObject(payload.selectedOption) && typeof payload.selectedOption.label === 'string'
        ? payload.selectedOption.label.trim()
        : undefined;
    const comments = typeof payload.comments === 'string' ? payload.comments.trim() : undefined;
    return {
      decision,
      title: payload.proposal.title.trim(),
      ...(typeof payload.proposal.id === 'string' ? { proposalId: payload.proposal.id } : {}),
      ...(selectedOptionLabel ? { selectedOptionLabel } : {}),
      ...(comments ? { comments } : {}),
    };
  } catch {
    return null;
  }
}

export function parseProposalDecisionPrompt(text: string): ParsedProposalDecision | null {
  const parsed = readProposalDecision(text);
  if (!parsed) return null;
  const { proposalId: _id, ...decision } = parsed;
  return decision;
}

// History timeline entries flatten whitespace and clip at 120 characters, often inside the type field.
export function truncatedProposalDecision(text: string): ProposalDecision | undefined {
  if (!text.endsWith('…')) return;
  const preamble = decisionPreamble(text);
  if (!preamble) return;
  const prefix = text.slice(preamble.length, -1).replace(/\s/g, '');
  const type = '{"type":"proposal_decision"';
  if (prefix.startsWith('{') && (type.startsWith(prefix) || prefix.startsWith(type)))
    return preamble === decisionPreambles.approved ? 'approved' : 'rejected';
}

export function proposalDecisionSummary(
  value: Pick<ParsedProposalDecision, 'decision'> & Partial<ParsedProposalDecision>,
  language: string
): string {
  const label =
    value.decision === 'approved'
      ? language === 'zh'
        ? '✓ 已批准执行'
        : '✓ Approved'
      : language === 'zh'
        ? '↺ 已退回修改'
        : '↺ Changes requested';
  return [label, value.title, value.selectedOptionLabel, value.comments]
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/g, ' ');
}

/** Keep the reviewed payload in the thread so its executor can act without UI state. */
export function buildProposalDecisionPrompt(
  proposal: Proposal,
  decision: ProposalDecision,
  details: ProposalDecisionDetails
): string {
  const selectedOption = proposal.options?.find((option) => option.id === details.selectedOptionId);
  return [
    decision === 'approved'
      ? decisionPreambles.approved
      : selectedOption
        ? decisionPreambles.rejectedOption
        : decisionPreambles.rejected,
    JSON.stringify(
      {
        type: 'proposal_decision',
        decision,
        proposal,
        selectedOptionId: details.selectedOptionId,
        selectedOption,
        comments: details.comments ?? '',
      },
      null,
      2
    ),
  ].join('\n\n');
}
