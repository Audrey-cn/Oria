import { Bot, CheckCircle2, Clock3, Loader2, XCircle } from 'lucide-react';
import type { RunBlock } from '../../../entities/run';
import type { AppSettings } from '../../../types';

interface AdvisoryFinding {
  title: string;
  detail: string;
  confidence?: 'low' | 'medium' | 'high';
}

interface AdvisoryCardReport {
  status?: 'completed' | 'cancelled' | 'timed-out' | 'failed';
  summary?: string;
  findings?: AdvisoryFinding[];
  limitations?: string[];
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number };
  error?: string;
  durationMs?: number;
}

function parseReport(value?: string): AdvisoryCardReport {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return {
      status:
        parsed.status === 'completed' ||
        parsed.status === 'cancelled' ||
        parsed.status === 'timed-out' ||
        parsed.status === 'failed'
          ? parsed.status
          : undefined,
      summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
      findings: Array.isArray(parsed.findings)
        ? parsed.findings.flatMap((item) => {
            if (!item || typeof item !== 'object') return [];
            const finding = item as Record<string, unknown>;
            if (typeof finding.detail !== 'string') return [];
            return [
              {
                title: typeof finding.title === 'string' ? finding.title : 'Finding',
                detail: finding.detail,
                confidence:
                  finding.confidence === 'low' ||
                  finding.confidence === 'medium' ||
                  finding.confidence === 'high'
                    ? finding.confidence
                    : undefined,
              },
            ];
          })
        : [],
      limitations: Array.isArray(parsed.limitations)
        ? parsed.limitations.filter((item): item is string => typeof item === 'string')
        : [],
      usage:
        parsed.usage && typeof parsed.usage === 'object'
          ? (parsed.usage as AdvisoryCardReport['usage'])
          : undefined,
      error: typeof parsed.error === 'string' ? parsed.error : undefined,
      durationMs: typeof parsed.durationMs === 'number' ? parsed.durationMs : undefined,
    };
  } catch {
    return {};
  }
}

export function AdvisoryRunCard({
  block,
  language,
}: {
  block: RunBlock;
  language: AppSettings['language'];
}) {
  const report = parseReport(block.result);
  const zh = language === 'zh';
  const running = block.status === 'running';
  const failed = block.status === 'error' || report.status === 'failed';
  const agentId = block.input?.advisoryAgentId;
  const displayName = agentId === 'claude-code' ? 'Claude CLI' : 'Codex';
  const statusText = running
    ? zh
      ? '只读检查中'
      : 'Read-only investigation running'
    : report.status === 'cancelled'
      ? zh
        ? '检查已取消'
        : 'Investigation cancelled'
      : report.status === 'timed-out'
        ? zh
          ? '检查超时'
          : 'Investigation timed out'
        : failed
          ? zh
            ? '检查失败，Oria 继续执行'
            : 'Investigation failed; Oria continued'
          : zh
            ? '检查完成'
            : 'Investigation complete';
  const StatusIcon = running ? Loader2 : failed ? XCircle : CheckCircle2;
  const usageParts = report.usage
    ? [
        report.usage.inputTokens !== undefined
          ? `${report.usage.inputTokens.toLocaleString()} ${zh ? '输入 token' : 'input tokens'}`
          : undefined,
        report.usage.outputTokens !== undefined
          ? `${report.usage.outputTokens.toLocaleString()} ${zh ? '输出 token' : 'output tokens'}`
          : undefined,
        report.usage.costUsd !== undefined ? `$${report.usage.costUsd.toFixed(4)}` : undefined,
      ].filter((item): item is string => Boolean(item))
    : [];

  return (
    <section
      data-advisory-run-card
      className="rounded-xl border border-border bg-panel p-3 text-text-200"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent/10 text-accent">
          <Bot size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{displayName} · Read-only investigation</span>
            <span className="inline-flex items-center gap-1 text-[11px] text-text-500">
              <StatusIcon size={12} className={running ? 'animate-spin' : ''} />
              {statusText}
            </span>
          </div>
          {report.summary ? <p className="mt-1 text-xs leading-5">{report.summary}</p> : null}
          {report.durationMs !== undefined ? (
            <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-text-500">
              <Clock3 size={12} /> {(report.durationMs / 1000).toFixed(1)}s
            </span>
          ) : null}
          {usageParts.length ? (
            <p className="mt-1 text-[11px] text-text-500">
              {zh ? '用量：' : 'Usage: '} {usageParts.join(' · ')}
            </p>
          ) : null}
        </div>
      </div>

      {report.findings?.length || report.limitations?.length || report.error ? (
        <details className="mt-3 border-t border-border-subtle pt-2">
          <summary className="cursor-pointer text-xs font-medium text-text-400">
            {zh ? '查看顾问报告' : 'View adviser report'}
          </summary>
          <div className="mt-2 space-y-2 text-xs leading-5 text-text-300">
            {report.findings?.map((finding, index) => (
              <div key={`${finding.title}-${index}`}>
                <div className="font-medium text-text-200">{finding.title}</div>
                <p>{finding.detail}</p>
              </div>
            ))}
            {report.limitations?.map((limitation) => (
              <p key={limitation} className="text-text-500">
                {zh ? '限制：' : 'Limitation: '} {limitation}
              </p>
            ))}
            {report.error ? <p className="text-danger">{report.error}</p> : null}
          </div>
        </details>
      ) : null}
    </section>
  );
}
