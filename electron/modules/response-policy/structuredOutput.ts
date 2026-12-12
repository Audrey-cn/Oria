import type { StructuredAssistantOutput } from './types';

const JSON_FENCE_RE = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i;

function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.map(asString).filter((item): item is string => Boolean(item));
  return items.length ? items : undefined;
}

function normalizeJsonPayload(value: string): string {
  const fenced = value.match(JSON_FENCE_RE);
  return fenced ? fenced[1] : value.trim();
}

export function parseStructuredAssistantOutput(
  value: string
): StructuredAssistantOutput | undefined {
  const payload = normalizeJsonPayload(value);
  if (!payload.startsWith('{') || !payload.endsWith('}')) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return undefined;
  }

  const record = toRecord(parsed);
  if (!record) return undefined;

  if (record.kind === 'plan') {
    const rawSteps = Array.isArray(record.steps) ? record.steps : [];
    const steps = rawSteps
      .map((step) => {
        if (typeof step === 'string') return { description: step.trim() };
        const stepRecord = toRecord(step);
        return stepRecord
          ? { description: asString(stepRecord.description) ?? '' }
          : { description: '' };
      })
      .filter((step) => step.description.length >= 4)
      .slice(0, 8);

    if (steps.length < 2) return undefined;
    return {
      kind: 'plan',
      summary: asString(record.summary),
      steps,
    };
  }

  if (record.kind === 'final') {
    const summary = asString(record.summary);
    if (!summary) return undefined;
    return {
      kind: 'final',
      summary,
      changedFiles: asStringArray(record.changedFiles),
      warnings: asStringArray(record.warnings),
      nextSteps: asStringArray(record.nextSteps),
    };
  }

  if (record.kind === 'error') {
    const rootCause = asString(record.rootCause);
    if (!rootCause) return undefined;
    return {
      kind: 'error',
      rootCause,
      resolution: asString(record.resolution),
      warnings: asStringArray(record.warnings),
    };
  }

  return undefined;
}

export function renderStructuredAssistantOutput(output: StructuredAssistantOutput): string {
  if (output.kind === 'plan') {
    return [
      output.summary,
      ...output.steps.map((step, index) => `${index + 1}. ${step.description}`),
    ]
      .filter(Boolean)
      .join('\n');
  }

  if (output.kind === 'final') {
    const lines = [output.summary];
    if (output.changedFiles?.length) {
      lines.push(`Changed files: ${output.changedFiles.join(', ')}`);
    }
    if (output.warnings?.length) {
      lines.push(`Warnings: ${output.warnings.join('; ')}`);
    }
    if (output.nextSteps?.length) {
      lines.push(`Next: ${output.nextSteps.join('; ')}`);
    }
    return lines.join('\n');
  }

  const lines = [`Root cause: ${output.rootCause}`];
  if (output.resolution) lines.push(`Resolution: ${output.resolution}`);
  if (output.warnings?.length) lines.push(`Warnings: ${output.warnings.join('; ')}`);
  return lines.join('\n');
}

export function normalizeStructuredAssistantText(value: string): {
  text: string;
  changed: boolean;
  kind?: StructuredAssistantOutput['kind'];
} {
  const output = parseStructuredAssistantOutput(value);
  if (!output) return { text: value, changed: false };
  return {
    text: renderStructuredAssistantOutput(output),
    changed: true,
    kind: output.kind,
  };
}
