/**
 * derive-turn-sections — Turn 聚合与分段逻辑
 */

import type { ChatBlock } from '../../../agent/types';

export type TurnSection = {
  processBlocks: ChatBlock[];
  assistantBlocks: ChatBlock[];
  toolCalls: ChatBlock[];
  toolResults: ChatBlock[];
};

export function groupTurns(
  blocks: ChatBlock[]
): { user?: ChatBlock; assistant: ChatBlock[]; toolCalls: ChatBlock[] }[] {
  const turns: { user?: ChatBlock; assistant: ChatBlock[]; toolCalls: ChatBlock[] }[] = [];
  let current: { user?: ChatBlock; assistant: ChatBlock[]; toolCalls: ChatBlock[] } | null = null;

  for (const block of blocks) {
    if (block.role === 'user' && block.kind === 'user_message') {
      if (current) turns.push(current);
      current = { user: block, assistant: [], toolCalls: [] };
      continue;
    }
    if (!current) current = { assistant: [], toolCalls: [] };
    if (block.kind === 'tool_call') current.toolCalls.push(block);
    else if (block.kind === 'tool_result') current.toolCalls.push(block);
    else current.assistant.push(block);
  }
  if (current) turns.push(current);
  return turns;
}

export function splitThink(text: string): { think: string; content: string } {
  const match = text.match(/<think>([\s\S]*?)(?:<\/think>|$)/);
  if (match) {
    return {
      think: match[1]?.trim() ?? '',
      content: text.replace(/<think>[\s\S]*?(?:<\/think>|$)/, '').trim(),
    };
  }
  return { think: '', content: text.trim() };
}

export function isProcessBlock(block: ChatBlock): boolean {
  return (
    block.kind === 'assistant_reasoning' ||
    block.kind === 'compaction' ||
    block.kind === 'approval' ||
    block.kind === 'error'
  );
}

export function deriveTurnSections(blocks: ChatBlock[]): TurnSection[] {
  const turns = groupTurns(blocks);
  return turns.map((turn) => {
    const processBlocks: ChatBlock[] = [];
    const assistantBlocks: ChatBlock[] = [];
    const toolCalls: ChatBlock[] = [];
    const toolResults: ChatBlock[] = [];

    for (const block of turn.assistant) {
      const split = splitThink(block.text ?? '');
      if (split.think) {
        processBlocks.push({ ...block, kind: 'assistant_reasoning', text: split.think });
      }
      if (split.content) {
        assistantBlocks.push(block);
      }
    }

    // Separate tool_calls and tool_results
    for (const call of turn.toolCalls) {
      if (call.kind === 'tool_call') toolCalls.push(call);
      else if (call.kind === 'tool_result') toolResults.push(call);
    }

    return { processBlocks, assistantBlocks, toolCalls, toolResults };
  });
}
