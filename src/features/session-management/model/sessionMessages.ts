import type { ChatMessage, MessageSource } from '../../../entities/session';
import type { PlanStep } from '../../../entities/run';
import { generateId } from '../../../shared/utils';
import { i18n } from '../../../shared/i18n';

export const NEW_CHAT_TITLE = 'New chat';

const MAX_PLAN_STEPS = 8;
const MIN_MODEL_PLAN_STEPS = 2;

function cleanPlanDescription(value: string): string {
  return value
    .replace(/^\s*(?:[-*+]|\d{1,2}[.)]|step\s*\d{1,2}\s*[:.)-]?)\s*/i, '')
    .replace(/^\s*\[[ x-]\]\s*/i, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,，。；：:]+$/u, '');
}

export function extractPlanSteps(content: string): PlanStep[] {
  const seen = new Set<string>();
  const steps: PlanStep[] = [];
  const structuredSteps = extractStructuredPlanSteps(content);
  if (structuredSteps.length >= MIN_MODEL_PLAN_STEPS) return structuredSteps;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const looksLikeStep = /^\s*(?:[-*+]|\d{1,2}[.)]|step\s*\d{1,2}\s*[:.)-]?|\[[ x-]\])/i.test(
      line
    );
    if (!looksLikeStep) continue;

    const description = cleanPlanDescription(line);
    if (!description || description.length < 4) continue;

    const key = description.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push({ id: generateId(), description, completed: false });
    if (steps.length >= MAX_PLAN_STEPS) break;
  }

  return steps.length >= MIN_MODEL_PLAN_STEPS ? steps : [];
}

function extractStructuredPlanSteps(content: string): PlanStep[] {
  const payload = content.trim().replace(/^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i, '$1');
  if (!payload.startsWith('{') || !payload.endsWith('}')) return [];

  try {
    const parsed = JSON.parse(payload) as { kind?: string; steps?: unknown[] };
    if (parsed.kind !== 'plan' || !Array.isArray(parsed.steps)) return [];
    return parsed.steps
      .map((step) => {
        const description =
          typeof step === 'string'
            ? step
            : step && typeof step === 'object' && 'description' in step
              ? String((step as { description?: unknown }).description ?? '')
              : '';
        return cleanPlanDescription(description);
      })
      .filter((description) => description.length >= 4)
      .slice(0, MAX_PLAN_STEPS)
      .map((description) => ({ id: generateId(), description, completed: false }));
  } catch {
    return [];
  }
}

export function generatePlanSteps(message: string): PlanStep[] {
  const target = message.trim().slice(0, 60) || 'this request';
  return [
    {
      id: generateId(),
      description: `Clarify the target and boundaries: ${target}`,
      completed: false,
    },
    {
      id: generateId(),
      description: 'Inspect the relevant files, state, and current interaction path',
      completed: false,
    },
    {
      id: generateId(),
      description: 'Implement the smallest complete change that closes the user-facing loop',
      completed: false,
    },
    {
      id: generateId(),
      description: 'Run type, lint, build, and UI or Electron verification as needed',
      completed: false,
    },
  ];
}

export function buildPlanModeResponse(message: string): { content: string; planSteps: PlanStep[] } {
  const planSteps = generatePlanSteps(message);
  return {
    content: [
      'I will draft a concise plan first. Confirm it to switch into Act mode.',
      '',
      ...planSteps.map((step, index) => `${index + 1}. ${step.description}`),
    ].join('\n'),
    planSteps,
  };
}

export function buildPlanPrompt(message: string): string {
  return [
    'You are in plan mode.',
    'Do not call tools. Do not edit files. Do not execute commands.',
    'Return only strict JSON. Do not wrap it in markdown.',
    'Schema: {"kind":"plan","summary":"short optional summary","steps":[{"description":"step"}]}',
    'Use 3 to 6 steps. Each step must be one sentence and directly specific to the user request.',
    'Do not include prefaces, markdown tables, code fences, or final implementation.',
    '',
    `User request: ${message.trim()}`,
  ].join('\n');
}

export function buildAgentUnavailableMessage(reason?: string) {
  return (
    'The model is not configured yet, so this message was not sent to the real Agent.\n\n' +
    `Reason: ${reason || 'Configure a provider, Base URL, and API Key in Settings > Models first.'}`
  );
}

export function createAssistantMessage(
  content: string,
  planSteps?: PlanStep[],
  source?: MessageSource,
  id = generateId()
): ChatMessage {
  return {
    id,
    role: 'assistant',
    content,
    timestamp: new Date(),
    planSteps,
    source,
  };
}

export function createWelcomeMessage(): ChatMessage {
  return createAssistantMessage(i18n.t('chat.welcomeMessage'));
}

export function createUserMessage(content: string): ChatMessage {
  return {
    id: generateId(),
    role: 'user',
    content,
    timestamp: new Date(),
  };
}

export function createTurnMessageIds(userMessageId: string): {
  user: string;
  assistant: string;
} {
  return { user: userMessageId, assistant: generateId() };
}
