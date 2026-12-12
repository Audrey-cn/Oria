/**
 * GoalEvaluator — lightweight model-based judge that decides whether a goal's
 * completion condition has been met after each agent turn.
 *
 * Runs on a fast, cheap model (defaults to the same provider as the main agent
 * but with minimal tokens). Returns a structured judgment with a reason that
 * can be injected into the next turn as guidance.
 */

import type { ModelClient, CoreModelRequest } from '../ports/model-client';
import { parseModelJson } from '../safety/model-json';
import type { UsageDelta } from '../contracts/usage';

export interface GoalEvaluation {
  /** Tri-state evaluator result. Unknown must never be treated as unmet. */
  status: 'met' | 'unmet' | 'unknown';
  /** Backwards-compatible boolean projection for met/unmet results. */
  met?: boolean;
  /** Short human-readable reason explaining the judgment. */
  reason: string;
  /** What the agent should focus on next (only set when met=false). */
  nextStep?: string;
}

const EVALUATOR_SYSTEM_PROMPT = `You are a goal evaluator. Given a GOAL and the LATEST OUTPUT from the agent working on that goal, judge whether the goal's completion condition has been met.

Respond with ONLY a JSON object in this exact format:
{"met": true/false, "reason": "brief explanation", "nextStep": "what to focus on next (only when met=false)"}

Rules:
- Be pragmatic: if the agent demonstrated the goal is achieved (tests pass, code compiles, task is done), set met=true.
- If the output shows progress but the goal isn't fully achieved, set met=false and explain what's missing.
- If the output is unrelated or the agent went off-track, set met=false and redirect.
- Keep reasons under 100 words.
- nextStep should be a concrete, actionable instruction for the next turn.`;

function buildEvaluatorPrompt(objective: string, turnOutput: string): string {
  const truncatedOutput =
    turnOutput.length > 4000
      ? `...(earlier output truncated)\n${turnOutput.slice(-4000)}`
      : turnOutput;
  return `GOAL: ${objective}

LATEST AGENT OUTPUT:
${truncatedOutput}

Evaluate whether the goal is met.`;
}

function parseEvaluation(text: string): GoalEvaluation {
  // Only a single final verdict has authority. A JSON fragment from a draft,
  // thought block or ambiguous multi-answer reply must never complete a goal.
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const parsed = parseModelJson(fenced?.[1] ?? trimmed) as
    Record<string, unknown> | null | undefined;
  if (
    typeof parsed?.met === 'boolean' &&
    typeof parsed.reason === 'string' &&
    parsed.reason.trim() &&
    (parsed.nextStep === undefined || typeof parsed.nextStep === 'string')
  ) {
    return {
      status: parsed.met ? 'met' : 'unmet',
      met: parsed.met,
      reason: parsed.reason.trim(),
      nextStep:
        !parsed.met && typeof parsed.nextStep === 'string'
          ? parsed.nextStep.trim() || undefined
          : undefined,
    };
  }
  // Do not copy raw evaluator output into logs, the UI or subsequent prompts.
  return { status: 'unknown', reason: 'Evaluator response could not be verified.' };
}

/**
 * Evaluate whether a goal has been met based on the agent's latest turn output.
 *
 * @param model - The model client (same provider, but evaluation uses minimal tokens)
 * @param objective - The goal's completion condition text
 * @param turnOutput - The assistant's output from the latest turn
 * @param signal - Optional abort signal
 */
export async function evaluateGoal(
  model: ModelClient,
  objective: string,
  turnOutput: string,
  signal?: AbortSignal,
  onUsage?: (usage: UsageDelta) => void
): Promise<GoalEvaluation> {
  const request: CoreModelRequest = {
    systemPrompt: EVALUATOR_SYSTEM_PROMPT,
    messages: [{ role: 'user', text: buildEvaluatorPrompt(objective, turnOutput) }],
    tools: [], // No tools — pure evaluation
    signal,
  };

  if (signal?.aborted) return { status: 'unknown', reason: 'Evaluation cancelled.' };
  let responseText = '';
  let stopped = false;
  let invalid = false;
  try {
    for await (const chunk of model.stream(request)) {
      if (stopped && chunk.type !== 'usage') invalid = true;
      if (chunk.type === 'tool_call') invalid = true;
      if (chunk.type === 'text_delta') {
        if (responseText.length + chunk.text.length > 16_384) invalid = true;
        if (!invalid) responseText += chunk.text;
      }
      if (chunk.type === 'usage') {
        onUsage?.({
          inputTokens: chunk.inputTokens,
          ...(chunk.totalPromptTokens !== undefined
            ? { totalPromptTokens: chunk.totalPromptTokens }
            : {}),
          outputTokens: chunk.outputTokens,
          cacheReadTokens: chunk.cacheReadTokens,
          cacheWriteTokens: chunk.cacheWriteTokens,
        });
      }
      if (chunk.type === 'completed') {
        stopped = true;
        if (chunk.stopReason !== 'stop' || chunk.error || chunk.incomplete) invalid = true;
      }
    }
  } catch {
    return { status: 'unknown', reason: 'Evaluator call failed.' };
  }

  if (signal?.aborted || invalid || !stopped) {
    return { status: 'unknown', reason: 'Evaluator did not finish a valid response.' };
  }
  if (!responseText.trim()) {
    return { status: 'unknown', reason: 'Evaluator returned an empty response.' };
  }

  return parseEvaluation(responseText);
}
