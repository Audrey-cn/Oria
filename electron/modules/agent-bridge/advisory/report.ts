import type { AdvisoryAgentId } from './types';

const MAX_EVIDENCE_BYTES = 32 * 1024;
const MAX_FIELD_CHARS = 16 * 1024;

export interface AdvisoryReportEvidence {
  path?: string;
  line?: number;
  note: string;
}

export interface AdvisoryReportFinding {
  title: string;
  detail: string;
  evidence?: AdvisoryReportEvidence[];
  confidence?: 'low' | 'medium' | 'high';
}

export interface AdvisoryReport {
  agentId: AdvisoryAgentId;
  status: 'completed' | 'cancelled' | 'timed-out' | 'failed';
  summary: string;
  findings: AdvisoryReportFinding[];
  limitations?: string[];
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number };
  error?: string;
  truncated?: boolean;
  durationMs?: number;
}

function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.slice(0, MAX_FIELD_CHARS) : fallback;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseCandidate(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    const parsedLines = output
      .split(/\r?\n/)
      .map((line) => {
        try {
          return JSON.parse(line) as unknown;
          // A malformed JSON line in a report is skipped.
        } catch {
          return undefined;
        }
      })
      .filter((value) => value !== undefined);

    for (const value of parsedLines.reverse()) {
      if (!value || typeof value !== 'object') continue;
      const record = value as Record<string, unknown>;
      if (Array.isArray(record.findings) || typeof record.summary === 'string') return record;
      if (typeof record.result === 'string') {
        try {
          return JSON.parse(record.result);
          // Nested result is left as text when it is not JSON.
        } catch {
          return record.result;
        }
      }
      const item = record.item as Record<string, unknown> | undefined;
      if (typeof item?.text === 'string') return item.text;
    }
    return output;
  }
}

function normalizeEvidence(value: unknown): AdvisoryReportEvidence[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const evidence = value.slice(0, 20).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const note = asText(record.note);
    if (!note) return [];
    return [
      {
        ...(typeof record.path === 'string' ? { path: asText(record.path) } : {}),
        ...(typeof record.line === 'number' ? { line: Math.max(1, Math.floor(record.line)) } : {}),
        note,
      },
    ];
  });
  return evidence.length ? evidence : undefined;
}

function normalizeFindings(value: unknown): AdvisoryReportFinding[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 50).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const title = asText(record.title, 'Finding');
    const detail = asText(record.detail);
    if (!detail) return [];
    const confidence = ['low', 'medium', 'high'].includes(String(record.confidence))
      ? (record.confidence as 'low' | 'medium' | 'high')
      : undefined;
    return [
      {
        title,
        detail,
        ...(normalizeEvidence(record.evidence)
          ? { evidence: normalizeEvidence(record.evidence) }
          : {}),
        ...(confidence ? { confidence } : {}),
      },
    ];
  });
}

function displayName(agentId: AdvisoryAgentId): string {
  return agentId === 'codex' ? 'Codex CLI' : 'Claude CLI';
}

export function normalizeAdvisoryReport(
  agentId: AdvisoryAgentId,
  output: string,
  status: AdvisoryReport['status'] = 'completed'
): AdvisoryReport {
  const parsed = parseCandidate(output.trim());
  const rawWasTruncated = Buffer.byteLength(output, 'utf8') > MAX_EVIDENCE_BYTES;

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    const findings = normalizeFindings(record.findings);
    const limitations = Array.isArray(record.limitations)
      ? record.limitations
          .map((item) => asText(item))
          .filter(Boolean)
          .slice(0, 20)
      : [];
    if (rawWasTruncated) limitations.push('Report truncated to 32 KiB.');
    const usageRecord = record.usage as Record<string, unknown> | undefined;
    const usage = usageRecord
      ? {
          inputTokens: asNumber(usageRecord.inputTokens),
          outputTokens: asNumber(usageRecord.outputTokens),
          costUsd: asNumber(usageRecord.costUsd),
        }
      : undefined;
    return {
      agentId,
      status,
      summary: asText(record.summary, `${displayName(agentId)} returned an advisory report.`),
      findings,
      ...(limitations.length ? { limitations } : {}),
      ...(usage ? { usage } : {}),
      ...(typeof record.error === 'string' ? { error: asText(record.error) } : {}),
      ...(rawWasTruncated ? { truncated: true } : {}),
    };
  }

  const text = asText(parsed, asText(output));
  return {
    agentId,
    status,
    summary: `${displayName(agentId)} returned an advisory report.`,
    findings: text ? [{ title: 'Adviser report', detail: text }] : [],
    ...(rawWasTruncated ? { limitations: ['Report truncated to 32 KiB.'], truncated: true } : {}),
  };
}

function renderReport(report: AdvisoryReport): string {
  const lines = [
    `Adviser: ${displayName(report.agentId)}`,
    `Status: ${report.status}`,
    `Summary: ${report.summary}`,
  ];
  for (const [index, finding] of report.findings.entries()) {
    lines.push('', `Finding ${index + 1}: ${finding.title}`, finding.detail);
    if (finding.confidence) lines.push(`Confidence: ${finding.confidence}`);
    for (const evidence of finding.evidence ?? []) {
      const location = evidence.path
        ? `${evidence.path}${evidence.line ? `:${evidence.line}` : ''}`
        : 'Unspecified location';
      lines.push(`Evidence (${location}): ${evidence.note}`);
    }
  }
  for (const limitation of report.limitations ?? []) lines.push(`Limitation: ${limitation}`);
  if (report.error) lines.push(`Error: ${report.error}`);
  if (report.usage) lines.push(`Usage: ${JSON.stringify(report.usage)}`);
  return lines.join('\n');
}

function truncateUtf8(input: string, maxBytes: number): string {
  let result = '';
  for (const character of input) {
    if (Buffer.byteLength(result + character, 'utf8') > maxBytes) break;
    result += character;
  }
  return result;
}

export function renderAdvisoryEvidence(report: AdvisoryReport): string {
  const rendered = renderReport(report);
  if (Buffer.byteLength(rendered, 'utf8') <= MAX_EVIDENCE_BYTES) return rendered;
  const suffix = '\n[truncated]';
  return `${truncateUtf8(
    rendered,
    MAX_EVIDENCE_BYTES - Buffer.byteLength(suffix, 'utf8')
  )}${suffix}`;
}
