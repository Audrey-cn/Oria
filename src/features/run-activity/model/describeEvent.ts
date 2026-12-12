import type { AgentRunEvent } from '../../../entities/run';
import type { RunStep } from '../../../entities/run';
import { pickFirstString, compactOneLine, parseDiffSummary } from './textHelpers';

interface ReadableEvent {
  title: string;
  titleKey?: string;
  summary?: string;
  summaryKey?: string;
}

export function describeEvent(event: AgentRunEvent, status: RunStep['status']): ReadableEvent {
  if (event.kind === 'cancelled' || event.executionStatus === 'interrupted') {
    return {
      title: 'Task cancelled',
      summary:
        event.outcomeStatus === 'partial'
          ? 'The run stopped before completion. Partial output was not saved as a final answer.'
          : 'The run stopped before a final answer was produced.',
    };
  }

  if (event.kind === 'evidence') {
    return {
      title:
        event.outcomeStatus === 'satisfied'
          ? 'Research evidence verified'
          : 'Research evidence limited',
      summary: event.detail || event.summary,
    };
  }
  if (event.kind === 'model') {
    if (status === 'error') {
      return {
        title: 'Model generation failed',
        titleKey: 'model.error',
        summary: event.error || 'The model did not return a valid response.',
      };
    }
    return {
      title: status === 'running' ? 'Generating response' : 'Response generated',
      titleKey: status === 'running' ? 'model.running' : 'model.complete',
      summary:
        status === 'running'
          ? 'The model is composing the assistant response.'
          : event.detail
            ? readableLength(event.detail)
            : 'The assistant response has been written to the conversation.',
      summaryKey:
        status === 'running'
          ? 'model.runningSummary'
          : event.detail
            ? undefined
            : 'model.completeSummary',
    };
  }

  if (event.kind === 'thinking') {
    // Reasoning stream (model thinking tokens) vs. plain request preparation.
    const isReasoning =
      /reasoning/i.test(event.stepId ?? '') || event.turnItem?.type === 'reasoning';
    if (isReasoning) {
      const preview = event.summary || (event.detail ? compactOneLine(event.detail) : undefined);
      return {
        title: status === 'running' ? 'Thinking' : 'Thought through',
        titleKey:
          status === 'running' ? 'thinking.reasoning.running' : 'thinking.reasoning.complete',
        summary: preview,
      };
    }
    return {
      title: status === 'running' ? 'Preparing request' : 'Request prepared',
      titleKey: status === 'running' ? 'thinking.running' : 'thinking.complete',
      summary:
        status === 'running'
          ? 'Collecting context and preparing the model request.'
          : 'Context is ready for the model.',
      summaryKey: status === 'running' ? 'thinking.runningSummary' : 'thinking.completeSummary',
    };
  }

  if (event.kind === 'fallback') {
    if (status === 'error') {
      return {
        title: 'Fallback model returned no content',
        titleKey: 'fallback.error',
        summary:
          event.error || event.detail || 'The fallback channel also returned no valid content.',
        summaryKey: event.error || event.detail ? undefined : 'fallback.errorSummary',
      };
    }
    return {
      title: status === 'running' ? 'Connecting fallback model' : 'Fallback model responded',
      titleKey: status === 'running' ? 'fallback.running' : 'fallback.complete',
      summary:
        status === 'running'
          ? providerHint(event.detail)
          : event.detail || 'Received a response via the fallback channel.',
      summaryKey:
        status === 'running'
          ? event.detail
            ? undefined
            : 'fallback.runningSummary'
          : event.detail
            ? undefined
            : 'fallback.completeSummary',
    };
  }

  if (event.kind === 'plan') {
    if (isNativeTaskPlanEvent(event)) {
      if (status === 'error') {
        return {
          title: 'Task plan blocked',
          titleKey: 'taskPlan.error',
          summary: event.error || event.summary || 'The current task plan could not finish.',
          summaryKey: event.error || event.summary ? undefined : 'taskPlan.errorSummary',
        };
      }
      return {
        title: status === 'running' ? 'Task plan updated' : 'Task plan complete',
        titleKey: status === 'running' ? 'taskPlan.running' : 'taskPlan.complete',
        summary: event.summary,
        summaryKey: event.summary || status === 'running' ? undefined : 'taskPlan.completeSummary',
      };
    }

    if (status === 'error') {
      return {
        title: 'Approved plan failed',
        titleKey: 'plan.error',
        summary:
          event.error ||
          event.summary ||
          event.detail ||
          'The approved plan could not be completed.',
        summaryKey: event.error || event.summary || event.detail ? undefined : 'plan.errorSummary',
      };
    }
    return {
      title: status === 'running' ? 'Executing approved plan' : 'Approved plan complete',
      titleKey: status === 'running' ? 'plan.running' : 'plan.complete',
      summary: event.summary || event.detail,
      summaryKey:
        event.summary || event.detail
          ? undefined
          : status === 'running'
            ? 'plan.runningSummary'
            : 'plan.completeSummary',
    };
  }

  if (event.kind === 'approval') {
    if (status === 'error') {
      return {
        title: 'Approval rejected',
        titleKey: 'approval.error',
        summary:
          event.error || event.summary || event.detail || 'The requested action was not approved.',
        summaryKey:
          event.error || event.summary || event.detail ? undefined : 'approval.errorSummary',
      };
    }
    return {
      title: status === 'running' ? 'Approval required' : 'Approval resolved',
      titleKey: status === 'running' ? 'approval.running' : 'approval.complete',
      summary:
        event.summary ||
        event.detail ||
        (status === 'running'
          ? 'Confirm this action before the run continues.'
          : 'The approval decision has been sent back to the kernel.'),
      summaryKey:
        event.summary || event.detail
          ? undefined
          : status === 'running'
            ? 'approval.runningSummary'
            : 'approval.completeSummary',
    };
  }

  if (event.kind === 'diff') {
    const diff = event.diffSummary ?? parseDiffSummary(event.detail);
    return {
      title: diff?.hasChanges ? 'File changes detected' : 'No file changes detected',
      titleKey: diff?.hasChanges ? 'diff.changed' : 'diff.clean',
      summary: diff?.hasChanges
        ? `${diff.fileCount} file${diff.fileCount > 1 ? 's' : ''} changed. Review the diff when ready.`
        : 'The workspace did not change after this task.',
      summaryKey: diff?.hasChanges ? undefined : 'diff.cleanSummary',
    };
  }

  if (event.kind === 'artifact') {
    return {
      title: event.title,
      summary: event.summary || event.result || event.detail,
    };
  }

  if (event.kind === 'memory' || event.kind === 'skill') {
    const isMemory = event.kind === 'memory';
    return {
      title: isMemory ? 'Memory proposal' : 'Skill proposal',
      titleKey: isMemory ? 'proposal.memory' : 'proposal.skill',
      summary:
        event.detail ||
        event.summary ||
        (isMemory
          ? 'Review this proposed memory before saving it.'
          : 'Review this proposed skill before adding it.'),
    };
  }

  if (event.kind === 'done') {
    if (status === 'error') {
      return {
        title: 'No assistant text returned',
        titleKey: 'done.empty',
        summary: 'Try again with a more explicit request.',
        summaryKey: 'done.emptySummary',
      };
    }
    if (event.outcomeStatus === 'partial' || event.outcomeStatus === 'budget_limited') {
      return {
        title: 'Partial response ready',
        summary:
          event.outcomeStatus === 'budget_limited'
            ? 'The run reached its configured budget before all acceptance conditions were met.'
            : 'The response is useful but one or more completion conditions remain unmet.',
      };
    }
    // A completed run with a char-count detail = a real reply. A completed run with
    // NO detail = the model finished its actions but returned no closing text — one
    // neutral outcome (not an error). See agent-bridge/service.ts done step.
    if (!event.detail) {
      return {
        title: 'Completed without a text reply',
        titleKey: 'done.noText',
        summary: '',
        summaryKey: 'done.noTextSummary',
      };
    }
    return {
      title: 'Final response ready',
      titleKey: 'done.complete',
      summary: readableLength(event.detail),
      summaryKey: undefined,
    };
  }

  if (event.kind === 'error') {
    return {
      title: 'Run failed',
      titleKey: 'error.title',
      summary: event.detail || event.error || 'Open the details to inspect the failure.',
      summaryKey: event.detail || event.error ? undefined : 'error.summary',
    };
  }

  if (event.kind === 'tool') {
    return describeToolEvent(event, status);
  }

  return {
    title: status === 'running' ? 'Working on task' : 'Task step completed',
    titleKey: status === 'running' ? 'generic.running' : 'generic.complete',
    summary: event.summary || event.detail,
  };
}

function isNativeTaskPlanEvent(event: AgentRunEvent): boolean {
  const input = event.input;
  if (!input) return false;
  const taskPlan = input.taskPlan;
  return Boolean(taskPlan && typeof taskPlan === 'object' && !Array.isArray(taskPlan));
}

function describeToolEvent(event: AgentRunEvent, status: RunStep['status']): ReadableEvent {
  const toolName = event.toolName || event.title || 'tool';
  const normalized = toolName.toLowerCase();
  const target = summarizeToolInput(event.input || {}, normalized);
  const action = classifyToolAction(normalized);

  if (status === 'running') {
    return {
      title: action.running,
      titleKey: action.runningKey,
      summary: target ? compactOneLine(target) : `Tool ${toolName} is running.`,
    };
  }

  if (status === 'error') {
    return {
      title: action.error,
      titleKey: action.errorKey,
      summary: event.error || event.detail || `Tool ${toolName} failed.`,
    };
  }

  return {
    title: action.complete,
    titleKey: action.completeKey,
    summary: event.summary || summarizeToolResult(event.result || event.detail, target),
  };
}

function summarizeToolInput(input: Record<string, unknown>, toolName: string): string | undefined {
  const fileTargets = readFilesInput(input);
  if (fileTargets.length > 0) {
    return summarizeList(fileTargets, {
      singularPrefix: toolName.includes('read') ? 'Read ' : 'File ',
      pluralSuffix: toolName.includes('read') ? ' files' : ' files',
    });
  }

  const commands = readCommandArray(input.commands);
  if (commands.length > 0) {
    return summarizeList(commands.map(compactCommand), {
      singularPrefix: 'Ran ',
      pluralSuffix: ' commands',
    });
  }

  const queries = readStringArray(input.queries);
  if (queries.length > 0) {
    return summarizeList(queries, {
      singularPrefix: 'Searched ',
      pluralSuffix: ' searches',
    });
  }

  return pickFirstString(input, [
    'path',
    'filePath',
    'relativePath',
    'rootPath',
    'project',
    'workspace',
    'cwd',
    'command',
    'query',
    'pattern',
    'url',
  ]);
}

function readFilesInput(input: Record<string, unknown>): string[] {
  if (Array.isArray(input.files)) {
    return input.files
      .map((item) => {
        if (typeof item === 'string') return item;
        if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
        return pickFirstString(item as Record<string, unknown>, [
          'path',
          'filePath',
          'relativePath',
        ]);
      })
      .filter((item): item is string => Boolean(item));
  }

  const single = pickFirstString(input, ['path', 'filePath', 'relativePath']);
  return single ? [single] : [];
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function readCommandArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === 'string') return item.trim() ? [item] : [];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const command = typeof record.command === 'string' ? record.command : record.cmd;
    if (typeof command !== 'string' || !command.trim()) return [];
    const args = Array.isArray(record.args)
      ? record.args.filter((arg): arg is string => typeof arg === 'string')
      : [];
    return [[command, ...args].join(' ')];
  });
}

function summarizeList(
  values: string[],
  options: { singularPrefix: string; pluralSuffix: string }
): string {
  const cleaned = values.map((value) => compactOneLine(value)).filter(Boolean);
  if (cleaned.length === 0) return '';
  if (cleaned.length === 1) return `${options.singularPrefix}${cleaned[0]}`;
  const preview = cleaned.slice(0, 2).join(', ');
  const hidden = cleaned.length - 2;
  return hidden > 0
    ? `${cleaned.length}${options.pluralSuffix}: ${preview}, +${hidden} more`
    : `${cleaned.length}${options.pluralSuffix}: ${preview}`;
}

function compactCommand(command: string): string {
  const compacted = compactOneLine(command);
  return compacted.length > 96 ? `${compacted.slice(0, 93)}...` : compacted;
}

export function classifyToolAction(toolName: string) {
  if (/read|open|cat|file/.test(toolName)) {
    return actionLabels('Reading file', 'File read complete', 'File read failed', 'tool.read');
  }
  if (/list|ls|tree|directory|folder/.test(toolName)) {
    return actionLabels(
      'Inspecting directory',
      'Directory inspected',
      'Directory inspection failed',
      'tool.list'
    );
  }
  if (/search|grep|rg|find/.test(toolName)) {
    return actionLabels('Searching project', 'Search complete', 'Search failed', 'tool.search');
  }
  if (/write|edit|replace|patch|save/.test(toolName)) {
    return actionLabels('Editing file', 'File edit complete', 'File edit failed', 'tool.edit');
  }
  if (/bash|shell|terminal|command|exec/.test(toolName)) {
    return actionLabels('Running command', 'Command complete', 'Command failed', 'tool.command');
  }
  if (/browser|preview|web/.test(toolName)) {
    return actionLabels(
      'Checking preview',
      'Preview checked',
      'Preview check failed',
      'tool.preview'
    );
  }
  return actionLabels('Running tool', 'Tool complete', 'Tool failed', 'tool.generic');
}

function actionLabels(running: string, complete: string, error: string, keyPrefix: string) {
  return {
    running,
    complete,
    error,
    runningKey: `${keyPrefix}.running`,
    completeKey: `${keyPrefix}.complete`,
    errorKey: `${keyPrefix}.error`,
  };
}

function summarizeToolResult(value?: string, fallback?: string): string | undefined {
  if (!value || value === 'Tool completed')
    return fallback ? compactOneLine(fallback) : 'Step completed.';
  return compactOneLine(value);
}

function providerHint(value?: string): string | undefined {
  if (!value) return undefined;
  if (/deepseek/i.test(value)) return 'Using the DeepSeek-compatible endpoint for this response.';
  return compactOneLine(value);
}

function readableLength(value: string | undefined): string {
  const match = value?.match(/(\d+)\s+characters/i);
  if (!match) return 'The assistant response has been written to the conversation.';
  return `Generated about ${match[1]} characters.`;
}
