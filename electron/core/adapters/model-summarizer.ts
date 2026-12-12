import type { Summarizer, ModelClient, CoreModelMessage, CoreModelRequest } from '@oria/agent-core';

const SUMMARY_HEADINGS = [
  'Active Tasks',
  'Modified Files',
  'Unresolved Errors',
  'Constraints & Decisions',
] as const;

const SUMMARY_SYSTEM_PROMPT =
  'You compress conversation history for an autonomous coding agent. Produce a concise, ' +
  'factual summary using exactly these four markdown sections and in this order:\n' +
  '## Active Tasks\n## Modified Files\n## Unresolved Errors\n## Constraints & Decisions\n' +
  'Use short bullet lines under each heading. Write "- (none captured)" for an empty ' +
  'section. No preamble.';

/**
 * Summarizer adapter — implements the core's Summarizer port via a model call.
 * Used by context-compaction to condense old history. Flattens the older slice
 * into a plain transcript (avoiding tool_use/tool_result pairing constraints in
 * the summary request) and asks the model for a structured, factual summary.
 * A deterministic formatter guarantees the four summary slots even when the
 * model returns nothing usable.
 */
export class ModelSummarizer implements Summarizer {
  constructor(private readonly model: ModelClient) {}

  async summarize(messages: readonly CoreModelMessage[]): Promise<string> {
    const transcript = messages.map(renderMessage).filter(Boolean).join('\n');
    const request: CoreModelRequest = {
      systemPrompt: SUMMARY_SYSTEM_PROMPT,
      messages: [
        { role: 'user', text: `Summarize the earlier conversation below:\n\n${transcript}` },
      ],
      tools: [],
    };
    let out = '';
    let complete = false;
    let invalid = false;
    for await (const chunk of this.model.stream(request)) {
      if (complete && chunk.type !== 'usage') invalid = true;
      if (chunk.type === 'tool_call') invalid = true;
      if (chunk.type === 'text_delta') out += chunk.text;
      if (chunk.type === 'completed') {
        complete = true;
        if (chunk.stopReason !== 'stop' || chunk.error || chunk.incomplete) invalid = true;
      }
    }
    const summary = complete && !invalid ? out.trim() : '';
    return summary ? ensureSummarySections(summary) : formatFallbackSummary(messages);
  }
}

/** Appends any missing structured section so every compacted summary keeps all four. */
function ensureSummarySections(summary: string): string {
  const missing = SUMMARY_HEADINGS.filter((heading) => !summary.includes(`## ${heading}`));
  if (missing.length === 0) return summary;
  return `${summary.trimEnd()}\n\n${missing.map((heading) => `## ${heading}\n- (none captured)`).join('\n\n')}`;
}

function formatFallbackSummary(messages: readonly CoreModelMessage[]): string {
  const lastUser = [...messages]
    .reverse()
    .find((message) => message.role === 'user' && message.text);
  const files = new Set<string>();
  const errors: string[] = [];
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) collectPaths(call.input, files);
    for (const result of message.toolResults ?? []) {
      if (result.isError) errors.push(`- ${result.toolName}: ${renderOutput(result.output)}`);
    }
  }
  const line = (values: string[]) => (values.length > 0 ? values.join('\n') : '- (none captured)');
  return [
    '## Active Tasks',
    lastUser?.text ? `- ${renderOutput(lastUser.text)}` : '- (none captured)',
    '',
    '## Modified Files',
    line([...files].map((file) => `- ${file}`)),
    '',
    '## Unresolved Errors',
    line(errors),
    '',
    '## Constraints & Decisions',
    '- (none captured)',
  ].join('\n');
}

function collectPaths(input: unknown, out: Set<string>): void {
  if (Array.isArray(input)) {
    for (const item of input) collectPaths(item, out);
    return;
  }
  if (!input || typeof input !== 'object') return;
  const record = input as Record<string, unknown>;
  for (const key of ['path', 'file_path', 'filePath']) {
    const value = record[key];
    if (typeof value === 'string' && value) out.add(value);
  }
  for (const value of Object.values(record)) {
    if (Array.isArray(value)) collectPaths(value, out);
  }
}

function renderOutput(output: unknown): string {
  const text = typeof output === 'string' ? output : JSON.stringify(output ?? '');
  return text.replace(/\s+/g, ' ').trim().slice(0, 240);
}

function renderMessage(message: CoreModelMessage): string {
  const parts: string[] = [];
  if (message.text) parts.push(message.text);
  for (const call of message.toolCalls ?? []) {
    parts.push(`[tool call ${call.toolName} ${JSON.stringify(call.input).slice(0, 200)}]`);
  }
  for (const result of message.toolResults ?? []) {
    const output =
      typeof result.output === 'string' ? result.output : JSON.stringify(result.output ?? '');
    parts.push(`[tool result ${result.toolName}: ${output.slice(0, 300)}]`);
  }
  const body = parts.join(' ');
  return body ? `${message.role}: ${body}` : '';
}
