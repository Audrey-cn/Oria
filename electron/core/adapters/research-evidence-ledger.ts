import { createHash } from 'node:crypto';

export interface ResearchEvidenceReceipt {
  sourceId: string;
  toolCallId: string;
  toolName: 'search_web' | 'fetch_web_content' | 'search_github_repositories';
  requestedURL?: string;
  finalURL: string;
  fetchedAt: string;
  status: number;
  contentHash: string;
  truncated: boolean;
  discoveryOnly: boolean;
  publisher: string;
  excerpt: string;
  cacheHit: boolean;
  sourceCallId?: string;
}

interface ResearchEvidenceProvenance {
  cacheHit?: boolean;
  sourceCallId?: string;
  fetchedAt?: string;
}

interface ClaimedSource {
  sourceId: string;
  sourceType: 'primary' | 'independent' | 'community' | 'interested_party';
}

const SOURCE_TYPES = new Set<ClaimedSource['sourceType']>([
  'primary',
  'independent',
  'community',
  'interested_party',
]);
const HIGH_RISK_CLAIM_PATTERN =
  /privacy|leak|security|unsafe|plagiar|fraud|illegal|community (?:strongly|widely)|consensus|backlash|隐私|泄露|安全|抄袭|欺诈|违法|社区共识|强烈反弹|舆论/iu;
const CONSENSUS_CLAIM_PATTERN =
  /community (?:strongly|widely)|consensus|widespread|backlash|社区共识|强烈反弹|广泛|舆论/iu;
const COMMON_COMPOUND_PUBLIC_SUFFIXES = new Set([
  'co.jp',
  'co.nz',
  'co.uk',
  'com.au',
  'com.br',
  'com.cn',
  'com.sg',
  'org.uk',
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function parseOutput(output: unknown): Record<string, unknown> | undefined {
  if (typeof output !== 'string') return asRecord(output);
  try {
    return asRecord(JSON.parse(output));
    // Malformed tool output is treated as no research evidence.
  } catch {
    return undefined;
  }
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function numberValue(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function publisherFor(url: string): string {
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    if (!hostname || hostname === 'localhost' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
      return hostname || 'unknown';
    }
    const labels = hostname.split('.').filter(Boolean);
    if (labels.length <= 2) return hostname;
    const suffix = labels.slice(-2).join('.');
    return labels.slice(COMMON_COMPOUND_PUBLIC_SUFFIXES.has(suffix) ? -3 : -2).join('.');
    // Unparseable URL host falls back to an unknown publisher.
  } catch {
    return 'unknown';
  }
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function receiptId(toolCallId: string, url: string): string {
  return `source_${digest(`${toolCallId}\n${url}`).slice(0, 20)}`;
}

function claimedSources(value: unknown): ClaimedSource[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const source = asRecord(raw);
    const sourceId = stringValue(source?.sourceId);
    const sourceType = stringValue(source?.sourceType) as ClaimedSource['sourceType'];
    if (!sourceId || !SOURCE_TYPES.has(sourceType)) return [];
    return [{ sourceId, sourceType }];
  });
}

export class ResearchEvidenceLedger {
  private readonly receipts = new Map<string, ResearchEvidenceReceipt>();

  recordToolResult(
    toolCallId: string,
    toolName: string,
    input: Record<string, unknown>,
    output: unknown,
    isError: boolean,
    provenance: ResearchEvidenceProvenance = {}
  ): ResearchEvidenceReceipt[] {
    if (isError) return [];
    const parsed = parseOutput(output);
    if (!parsed || parsed.success !== true) return [];

    const candidates: Array<
      Omit<ResearchEvidenceReceipt, 'sourceId' | 'fetchedAt' | 'cacheHit' | 'sourceCallId'>
    > = [];
    if (toolName === 'fetch_web_content') {
      const finalURL = stringValue(parsed.url) || stringValue(input.url);
      const content = stringValue(parsed.content);
      if (finalURL && content) {
        candidates.push({
          toolCallId,
          toolName,
          requestedURL: stringValue(input.url) || undefined,
          finalURL,
          status: numberValue(parsed.status, 200),
          contentHash: digest(content),
          truncated: parsed.truncated === true,
          discoveryOnly: false,
          publisher: publisherFor(finalURL),
          excerpt: content.slice(0, 1_200),
        });
      }
    } else if (toolName === 'search_web') {
      const results = Array.isArray(parsed.results) ? parsed.results : [];
      for (const raw of results.slice(0, 20)) {
        const result = asRecord(raw);
        const finalURL = stringValue(result?.url);
        if (!finalURL) continue;
        const excerpt = [stringValue(result?.title), stringValue(result?.snippet)]
          .filter(Boolean)
          .join('\n')
          .slice(0, 1_200);
        candidates.push({
          toolCallId,
          toolName,
          finalURL,
          status: 200,
          contentHash: digest(excerpt || finalURL),
          truncated: false,
          discoveryOnly: true,
          publisher: publisherFor(finalURL),
          excerpt,
        });
      }
    } else if (toolName === 'search_github_repositories') {
      const items = Array.isArray(parsed.items) ? parsed.items : [];
      for (const raw of items.slice(0, 20)) {
        const item = asRecord(raw);
        const finalURL = stringValue(item?.url);
        if (!finalURL) continue;
        const excerpt = JSON.stringify(item).slice(0, 1_200);
        candidates.push({
          toolCallId,
          toolName,
          finalURL,
          status: 200,
          contentHash: digest(excerpt),
          truncated: false,
          discoveryOnly: false,
          publisher: publisherFor(finalURL),
          excerpt,
        });
      }
    }

    const fetchedAt = provenance.fetchedAt ?? new Date().toISOString();
    return candidates.map((candidate) => {
      const receipt: ResearchEvidenceReceipt = {
        ...candidate,
        sourceId: receiptId(toolCallId, candidate.finalURL),
        fetchedAt,
        cacheHit: provenance.cacheHit ?? false,
        ...(provenance.sourceCallId ? { sourceCallId: provenance.sourceCallId } : {}),
      };
      this.receipts.set(receipt.sourceId, receipt);
      return receipt;
    });
  }

  attachReceipts(output: string, receipts: ResearchEvidenceReceipt[]): string {
    if (receipts.length === 0) return output;
    const parsed = parseOutput(output);
    return JSON.stringify(
      parsed
        ? { ...parsed, evidenceReceipts: receipts }
        : { success: true, output, evidenceReceipts: receipts }
    );
  }

  validate(rawInput: Record<string, unknown>): Record<string, unknown> {
    const taskType = ['lookup', 'overview', 'evaluation'].includes(String(rawInput.taskType))
      ? String(rawInput.taskType)
      : 'overview';
    const claims = Array.isArray(rawInput.claims) ? rawInput.claims.slice(0, 20) : [];
    const issues: string[] = [];
    const used = new Map<string, { receipt: ResearchEvidenceReceipt; sourceType: string }>();

    if (claims.length === 0) issues.push('Add at least one central claim to the ledger.');
    claims.forEach((rawClaim, index) => {
      const claimInput = asRecord(rawClaim);
      const claim = stringValue(claimInput?.claim);
      if (!claim) {
        issues.push(`Claim ${index + 1} is empty.`);
        return;
      }
      const rawSources = Array.isArray(claimInput?.sources) ? claimInput.sources : [];
      const sources = claimedSources(rawSources);
      if (sources.length !== rawSources.length || sources.length === 0) {
        issues.push(
          `Claim ${index + 1} must reference sourceId values issued by fetched tool receipts.`
        );
      }
      const validSources: Array<{ receipt: ResearchEvidenceReceipt; sourceType: string }> = [];
      for (const source of sources) {
        const receipt = this.receipts.get(source.sourceId);
        if (!receipt) {
          issues.push(`Claim ${index + 1} references unknown sourceId ${source.sourceId}.`);
          continue;
        }
        if (receipt.discoveryOnly) {
          issues.push(
            `Claim ${index + 1} references discovery-only sourceId ${source.sourceId}; fetch the original source.`
          );
          continue;
        }
        validSources.push({ receipt, sourceType: source.sourceType });
        used.set(source.sourceId, { receipt, sourceType: source.sourceType });
      }
      const independentGroups = new Set(
        validSources
          .filter((source) => source.sourceType !== 'interested_party')
          .map((source) => source.receipt.publisher)
      );
      const requiredGroups = CONSENSUS_CLAIM_PATTERN.test(claim)
        ? 3
        : HIGH_RISK_CLAIM_PATTERN.test(claim)
          ? 2
          : 1;
      if (independentGroups.size < requiredGroups) {
        issues.push(
          `Claim ${index + 1} needs ${requiredGroups} host-verified independent source group${requiredGroups === 1 ? '' : 's'}.`
        );
      }
    });

    const sourceTypes = new Set([...used.values()].map((source) => source.sourceType));
    const independentGroups = new Set(
      [...used.values()]
        .filter((source) => source.sourceType !== 'interested_party')
        .map((source) => source.receipt.publisher)
    );
    if (taskType === 'lookup' && used.size < 1) {
      issues.push('A lookup needs at least one host-verified source receipt.');
    }
    if (taskType === 'overview' && used.size < 2) {
      issues.push('A project overview needs at least two fetched source receipts.');
    }
    if (taskType === 'evaluation') {
      if (used.size < 3)
        issues.push('An external evaluation needs at least three fetched sources.');
      if (sourceTypes.size < 2) {
        issues.push('An external evaluation needs at least two source or stakeholder types.');
      }
      if (independentGroups.size < 2) {
        issues.push(
          'An external evaluation needs multiple host-derived independent source groups.'
        );
      }
    }

    const uniqueIssues = [...new Set(issues)];
    return {
      ready: uniqueIssues.length === 0,
      taskType,
      receiptProvenance: 'host',
      claimCount: claims.length,
      sourceCount: used.size,
      independentSourceGroups: independentGroups.size,
      issues: uniqueIssues,
      guidance:
        uniqueIssues.length === 0
          ? 'Host-verified evidence is sufficient. Keep claims scoped and cite sourceId receipts inline.'
          : 'Fetch original sources, reference their sourceId receipts, or narrow the unsupported claims.',
    };
  }
}
