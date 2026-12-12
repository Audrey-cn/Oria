/**
 * Built-in design-quality hook — after a successful write to a frontend file,
 * runs the craft linter and appends inline feedback to the tool result so the
 * agent can self-correct. Original New CC implementation.
 */

import type { AgentHooks, AfterToolEvent } from './hook-engine';
import { detectDesignIssues, renderDesignFindings, isFrontendFile } from './design-quality';

/** Tool names that write full file content we can lint. */
function writeTargetFromEvent(event: AfterToolEvent): { path: string; content: string } | null {
  const name = event.toolName.toLowerCase();
  const looksLikeWrite =
    name.includes('write') || name.includes('create_file') || name.includes('save');
  if (!looksLikeWrite) return null;
  const input = event.input;
  const path = String(input.path ?? input.filePath ?? input.file ?? '').trim();
  const content = typeof input.content === 'string' ? input.content : '';
  if (!path || !content) return null;
  return { path, content };
}

export function createDesignQualityHook(): AgentHooks {
  return {
    onAfterTool(event) {
      if (event.isError) return;
      const target = writeTargetFromEvent(event);
      if (!target || !isFrontendFile(target.path)) return;
      const findings = detectDesignIssues(target.path, target.content);
      if (findings.length === 0) return;
      return { appendToResult: renderDesignFindings(target.path, findings) };
    },
  };
}
