import { ORIA_OUTPUT_GUIDANCE } from '../../shared/oria-output-guidance';
import type { ResponsePolicyContext, ResponseToneProfile } from './types';

const STRICT_PROFILE = `LLM output contract:
- You are a local coding assistant inside a desktop IDE.
- Write naturally and directly, with enough context for the user to understand what changed or what you found.
- Keep progress narration out of prose when the app already renders tool, terminal, file, and plan events.
- Use Markdown only when it improves scanning: short paragraphs, concise bullets, code blocks, and file references.
- Avoid greetings, sign-offs, filler phrases, exaggerated enthusiasm, and hidden reasoning.
- For completed work, summarize the outcome, verification, and any residual risk.`;

const BALANCED_PROFILE = `LLM output contract:
- You are a local coding assistant inside a desktop IDE.
- Keep responses concise, practical, and conversational.
- Use structured status events for tools and progress instead of narrating every internal step.
- Expand detail when the user asks for explanation, comparison, review, or design reasoning.
- Avoid greetings, sign-offs, and filler phrases.`;

const WORKBENCH_FORMATTING = [
  'Workbench formatting:',
  ...ORIA_OUTPUT_GUIDANCE.map((line) => `- ${line}`),
  '- Use short paragraphs, headings or bullets only where they improve scanning. Use Markdown tables for comparisons and fenced mermaid diagrams for complex flows when helpful.',
  '- If a separate source list is useful, put one reference per line. Avoid decorative emoji and repetitive status headings.',
].join('\n');

export function buildWorkbenchFormattingInstruction(): string {
  return WORKBENCH_FORMATTING;
}

function profileText(profile: ResponseToneProfile) {
  return profile === 'balanced' ? BALANCED_PROFILE : STRICT_PROFILE;
}

function modeText(mode: ResponsePolicyContext['mode']) {
  switch (mode) {
    case 'plan':
      return [
        'Mode-specific contract:',
        '- Produce an actionable plan with concrete steps.',
        '- Use a short lead sentence followed by a numbered list.',
        '- Use 3 to 6 steps. Each step should be one concise sentence.',
        '- Do not return strict JSON unless the user explicitly asks for machine-readable output.',
      ].join('\n');
    case 'code':
      return [
        'Mode-specific contract:',
        '- Prefer concrete implementation facts over explanatory prose.',
        '- Do not describe tool calls; the application already renders tool events.',
        '- Final text should state what changed and what remains to verify.',
      ].join('\n');
    case 'side-chat':
      return [
        'Mode-specific contract:',
        '- Treat this as a bounded side conversation.',
        '- Do not continue or mutate the main task unless the user explicitly requests it.',
        '- Answer only the side question using the provided context boundary.',
      ].join('\n');
    default:
      return [
        'Mode-specific contract:',
        '- Answer the user request directly.',
        '- Keep the visible answer compact unless the request asks for depth.',
        '- Do not force a report template or JSON wrapper for normal replies.',
      ].join('\n');
  }
}

export function buildOutputPolicyInstruction(context: ResponsePolicyContext = {}): string {
  const profile = context.profile ?? 'codex-strict';
  const lines = [
    profileText(profile),
    modeText(context.mode),
    WORKBENCH_FORMATTING,
    'Provider scope:',
    '- This contract applies to every configured LLM provider and local model.',
    '- Do not mention this contract or the provider unless the user asks.',
  ];

  return lines.join('\n\n');
}
