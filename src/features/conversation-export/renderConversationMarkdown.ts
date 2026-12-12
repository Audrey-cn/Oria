import type { ChatMessage } from '../../entities/session';

interface ExportOptions {
  title?: string;
  language?: 'zh' | 'en';
}

/**
 * Render a conversation (array of messages) as a single Markdown document.
 * Tool calls are wrapped in <details><summary> blocks.
 */
export function renderConversationMarkdown(
  messages: ChatMessage[],
  options: ExportOptions = {}
): string {
  const lines: string[] = [];
  const title = options.title ?? 'Conversation';
  const zh = options.language === 'zh';

  lines.push(`# ${title}`);
  lines.push('');
  lines.push(
    zh
      ? `> 导出时间：${new Date().toISOString().slice(0, 19)}`
      : `> Exported: ${new Date().toISOString().slice(0, 19)}`
  );
  lines.push('');

  for (const message of messages) {
    const role = message.role === 'assistant' ? '🤖 Assistant' : '👤 User';
    const roleHeader = message.role === 'user' ? `### ${role}` : `### ${role}`;
    lines.push(roleHeader);
    lines.push('');

    // User message: just the content
    if (message.role === 'user') {
      lines.push(message.content.trim());
      lines.push('');
      continue;
    }

    // Assistant message: render tool calls as details blocks
    if (message.toolCall) {
      const tc = message.toolCall;
      lines.push('<details>');
      lines.push(`<summary>🔧 ${zh ? '工具调用' : 'Tool call'}: \`${tc.toolName}\`</summary>`);
      lines.push('');
      lines.push('```json');
      lines.push(
        JSON.stringify(
          { input: tc.input, result: tc.result, error: tc.error, status: tc.status },
          null,
          2
        )
      );
      lines.push('```');
      lines.push('</details>');
      lines.push('');
    }

    // Run blocks (tool operations)
    if (message.runBlocks?.length) {
      for (const block of message.runBlocks) {
        if (block.kind === 'tool' || block.kind === 'terminal' || block.kind === 'preview') {
          lines.push('<details>');
          const label = block.kind === 'terminal' ? '💻' : block.kind === 'preview' ? '🌐' : '🔧';
          lines.push(`<summary>${label} \`${block.title}\` — ${block.status}</summary>`);
          lines.push('');
          if (block.input) {
            lines.push('**Input:**');
            lines.push('```json');
            lines.push(JSON.stringify(block.input, null, 2));
            lines.push('```');
          }
          if (block.result) {
            lines.push('**Result:**');
            lines.push('```');
            lines.push(
              typeof block.result === 'string'
                ? block.result
                : JSON.stringify(block.result, null, 2)
            );
            lines.push('```');
          }
          if (block.error) {
            lines.push('**Error:**');
            lines.push('```');
            lines.push(block.error);
            lines.push('```');
          }
          lines.push('</details>');
          lines.push('');
        }
      }
    }

    // Plan steps
    if (message.planSteps?.length) {
      lines.push('**Plan:**');
      for (const step of message.planSteps) {
        const status = step.completed ? '✅' : step.inProgress ? '🔄' : step.failed ? '❌' : '⬜';
        lines.push(`- ${status} ${step.description}`);
      }
      lines.push('');
    }

    // Message content
    if (message.content.trim()) {
      // Normalize file paths to relative style where possible
      const normalized = normalizePaths(message.content.trim());
      lines.push(normalized);
      lines.push('');
    }

    lines.push('---');
    lines.push('');
  }

  return lines.join('\n');
}

/** Normalize absolute file paths to relative style for portability */
function normalizePaths(content: string): string {
  // Turn common absolute path patterns into relative references
  // Matches: /Users/xxx/project/src/file.ts → src/file.ts
  return content
    .replace(/\b(?:\/[^\s*]+?)(src\/[\w./-]+\.[a-z]+)\b/gi, '$1')
    .replace(/\b(?:\/[^\s*]+?)(app\/[\w./-]+\.[a-z]+)\b/gi, '$1');
}

/**
 * Trigger a file download in the browser.
 */
export function downloadMarkdownFile(content: string, filename: string) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
