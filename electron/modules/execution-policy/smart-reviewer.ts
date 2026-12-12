import type { PermissionRequest } from './types';

export const SMART_REVIEW_TIMEOUT_MS = 15_000;

export interface SmartReviewVerdict {
  verdict: 'approve' | 'escalate';
  confidence: 'high' | 'medium' | 'low';
  reason: string;
}

export interface SmartReviewFacts {
  surface: PermissionRequest['surface'];
  action: string;
  targets: ReadonlyArray<{
    kind: PermissionRequest['targets'][number]['kind'];
    normalizedValue: string;
    access?: PermissionRequest['targets'][number]['access'];
  }>;
  source: PermissionRequest['source'];
  environment: PermissionRequest['environment'];
  runMode: PermissionRequest['runMode'];
  workspaceRoot?: string;
  command?: {
    display: string;
    executables: string[];
    redirects: string[];
  };
  toolName?: string;
}

export type SmartReviewEvaluator = (facts: Readonly<SmartReviewFacts>) => Promise<unknown>;

export type SmartReviewResult = {
  outcome: 'approved' | 'escalated' | 'timeout' | 'error' | 'malformed' | 'unavailable';
  reason: string;
  verdict?: SmartReviewVerdict;
};

function redact(value: string): string {
  return value
    .replace(/\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s;|&]+)/g, '$1=<redacted>')
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1<redacted>@')
    .replace(
      /(--?(?:password|passwd|token|secret|api-key)(?:=|\s+))(?:"[^"]*"|'[^']*'|\S+)/gi,
      '$1<redacted>'
    );
}

function factsFor(request: PermissionRequest): Readonly<SmartReviewFacts> {
  return Object.freeze({
    surface: request.surface,
    action: redact(request.action),
    targets: Object.freeze(
      request.targets.map((target) =>
        Object.freeze({
          kind: target.kind,
          normalizedValue: redact(target.normalizedValue),
          ...(target.access ? { access: target.access } : {}),
        })
      )
    ),
    source: request.source,
    environment: request.environment,
    runMode: request.runMode,
    ...(request.workspaceRoot ? { workspaceRoot: request.workspaceRoot } : {}),
    ...(request.command
      ? {
          command: Object.freeze({
            display: redact(request.command.redactedDisplay),
            executables: Object.freeze(request.command.executables.map((item) => item.name)),
            redirects: Object.freeze(request.command.redirects.map((item) => redact(item.target))),
          }),
        }
      : {}),
    ...(request.toolName ? { toolName: redact(request.toolName) } : {}),
  }) as Readonly<SmartReviewFacts>;
}

function isVerdict(value: unknown): value is SmartReviewVerdict {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const verdict = value as Partial<SmartReviewVerdict>;
  return (
    (verdict.verdict === 'approve' || verdict.verdict === 'escalate') &&
    (verdict.confidence === 'high' ||
      verdict.confidence === 'medium' ||
      verdict.confidence === 'low') &&
    typeof verdict.reason === 'string' &&
    verdict.reason.trim().length > 0 &&
    verdict.reason.length <= 2_000
  );
}

export async function runSmartReview(
  request: PermissionRequest,
  evaluator?: SmartReviewEvaluator,
  timeoutMs = SMART_REVIEW_TIMEOUT_MS
): Promise<SmartReviewResult> {
  if (!evaluator) {
    return { outcome: 'unavailable', reason: 'Smart Approval evaluator is unavailable.' };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ timeout: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timeout: true }), timeoutMs);
  });
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => evaluator(factsFor(request))),
      timeout,
    ]);
    if (result && typeof result === 'object' && 'timeout' in result) {
      return { outcome: 'timeout', reason: 'Smart Approval timed out.' };
    }
    if (!isVerdict(result)) {
      return { outcome: 'malformed', reason: 'Smart Approval returned a malformed verdict.' };
    }
    const verdict = Object.freeze({ ...result });
    if (verdict.verdict === 'approve' && verdict.confidence === 'high') {
      return { outcome: 'approved', reason: verdict.reason, verdict };
    }
    return { outcome: 'escalated', reason: verdict.reason, verdict };
  } catch {
    return { outcome: 'error', reason: 'Smart Approval evaluator failed.' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
