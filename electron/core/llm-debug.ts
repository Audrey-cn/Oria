import { LlmDebugRecorder } from '@oria/agent-core';

/**
 * Process-wide LLM debug recorder — a bounded ring buffer of the most recent
 * model exchanges (secrets redacted) for a troubleshooting view. The model
 * adapter writes to it; an IPC/debug surface can read `list()`.
 */
export const llmDebugRecorder = new LlmDebugRecorder();
