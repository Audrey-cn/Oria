/**
 * Only use controls already supported by the configured direct endpoint.
 * A model ID on a proxy does not tell us its accepted request parameters.
 */
export function shortReasoningOptions(endpoint: string, model: string): Record<string, unknown> {
  if (endpoint === 'https://api.deepseek.com/v1/chat/completions' && model === 'deepseek-v4-pro')
    return { thinking: { type: 'disabled' } };
  if (
    endpoint === 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' &&
    model === 'gemini-3.8-flash'
  )
    return { reasoning_effort: 'low' };
  return {};
}
