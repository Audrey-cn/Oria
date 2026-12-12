import type { AgentMessageRequest, AgentRunEventStatus, AgentRunEventType } from './types';

export type NativeTaskPlanStepStatus = 'pending' | 'running' | 'complete' | 'error';

export interface NativeTaskPlanStep {
  id: string;
  title: string;
  status: NativeTaskPlanStepStatus;
}

export interface NativeTaskPlan {
  source: 'agent-bridge';
  summary: string;
  steps: NativeTaskPlanStep[];
}

export interface NativeTaskPlanEmission {
  title: string;
  summary: string;
  eventType: AgentRunEventType;
  status: AgentRunEventStatus;
  input: {
    taskPlan: NativeTaskPlan;
    steps: NativeTaskPlanStep[];
  };
}

export function buildNativeTaskPlan(request: AgentMessageRequest): NativeTaskPlan | undefined {
  const prompt = compactPrompt(request.message);
  if (!prompt) return undefined;

  const language = /[\u4e00-\u9fff]/.test(prompt) ? 'zh' : 'en';
  const parsedPlan = parseNumberedPlan(prompt);
  const titles =
    parsedPlan.length >= 2 ? parsedPlan.slice(0, 6) : inferNativeTaskSteps(prompt, language);

  if (titles.length === 0) return undefined;

  return {
    source: 'agent-bridge',
    summary: language === 'zh' ? '\u5f53\u524d\u4efb\u52a1\u62c6\u89e3' : 'Task checklist',
    steps: titles.map((title, index) => ({
      id: `task-${index + 1}`,
      title,
      status: 'pending',
    })),
  };
}

export function buildNativeTaskPlanEmission(
  plan: NativeTaskPlan,
  options: {
    activeIndex: number;
    status: AgentRunEventStatus;
    eventType?: AgentRunEventType;
  }
): NativeTaskPlanEmission {
  const nextPlan = applyTaskPlanStatus(plan, options.activeIndex, options.status);
  const completedCount = nextPlan.steps.filter((step) => step.status === 'complete').length;
  const totalCount = nextPlan.steps.length;
  const eventType =
    options.eventType ??
    (options.status === 'complete'
      ? 'run:step:complete'
      : options.status === 'error'
        ? 'run:step:error'
        : 'run:step:update');

  return {
    title:
      options.status === 'complete'
        ? 'Task plan complete'
        : options.status === 'error'
          ? 'Task plan blocked'
          : 'Task plan updated',
    summary: `${completedCount}/${totalCount} task steps`,
    eventType,
    status: options.status,
    input: {
      taskPlan: nextPlan,
      steps: nextPlan.steps,
    },
  };
}

function applyTaskPlanStatus(
  plan: NativeTaskPlan,
  activeIndex: number,
  status: AgentRunEventStatus
): NativeTaskPlan {
  if (status === 'complete') {
    return {
      ...plan,
      steps: plan.steps.map((step) => ({ ...step, status: 'complete' })),
    };
  }

  const clampedIndex = Math.max(0, Math.min(activeIndex, plan.steps.length - 1));

  return {
    ...plan,
    steps: plan.steps.map((step, index) => {
      if (index === clampedIndex) {
        return { ...step, status: status === 'error' ? 'error' : 'running' };
      }
      return { ...step, status: 'pending' };
    }),
  };
}

function compactPrompt(prompt: string): string {
  return prompt
    .replace(/\r/g, '')
    .replace(/\nAttached files for this turn:[\s\S]*$/i, '')
    .replace(/^Act on this request:\s*/i, '')
    .replace(/^Browser test runtime processed:\s*/i, '')
    .trim();
}

function parseNumberedPlan(prompt: string): string[] {
  const planStart = prompt.search(
    /(?:approved plan|execute approved plan|plan|task list)[:\uff1a]/i
  );
  const content = planStart >= 0 ? prompt.slice(planStart) : prompt;
  const seen = new Set<string>();
  const steps: string[] = [];

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!/^(?:[-*+]|\d{1,2}[.)]|step\s*\d{1,2}\s*[:.)-]?)/i.test(line)) continue;

    const title = line
      .replace(/^(?:[-*+]|\d{1,2}[.)]|step\s*\d{1,2}\s*[:.)-]?)\s*/i, '')
      .replace(/\*\*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (title.length < 4) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push(title);
    if (steps.length >= 6) break;
  }

  return steps;
}

function inferNativeTaskSteps(prompt: string, language: 'zh' | 'en'): string[] {
  const topic = compactTopic(prompt, language);
  const lower = prompt.toLowerCase();
  const isCodexUi =
    /codex|progress|popover|stream|timeline|output|tool|diff|preview|ui|interface/.test(lower) ||
    /codex|\u8fdb\u5ea6|\u5f39\u7a97|\u4e3b\u8f93\u51fa|\u6d41\u5f0f|\u5de5\u5177|\u754c\u9762|\u9884\u89c8/.test(
      prompt
    );
  const isAudit =
    /review|audit|inspect|verify|regression|check/.test(lower) ||
    /\u5ba1\u67e5|\u5ba1\u8ba1|\u81ea\u68c0|\u9a8c\u8bc1|\u56de\u5f52/.test(prompt);
  const isDesktop =
    /electron|browser|preview|sidebar|workspace|terminal/.test(lower) ||
    /electron|\u6d4f\u89c8\u5668|\u9884\u89c8|\u4fa7\u8fb9\u680f|\u5de5\u4f5c\u533a|\u7ec8\u7aef/.test(
      prompt
    );
  const isFix =
    /fix|refactor|implement|bug|error|repair/.test(lower) ||
    /\u4fee\u590d|\u91cd\u6784|\u5b9e\u73b0|\u62a5\u9519|\u6267\u884c/.test(prompt);

  if (language === 'zh') {
    if (isCodexUi) {
      return [
        `\u5bf9\u6807 Codex \u5e76\u660e\u786e\u4efb\u52a1\u76ee\u6807\uff1a${topic}`,
        '\u5b9a\u4f4d\u4e3b\u8f93\u51fa\u3001\u5de5\u5177\u4e8b\u4ef6\u548c\u8fdb\u5ea6\u5f39\u7a97\u7684\u6570\u636e\u8fb9\u754c',
        '\u91cd\u6784\u4efb\u52a1\u8fdb\u5ea6\u4e0e\u4e8b\u4ef6\u6d41\u7684\u5c55\u793a\u804c\u8d23',
        '\u9a8c\u8bc1\u754c\u9762\u8282\u594f\u3001\u8df3\u8f6c\u80fd\u529b\u548c\u56de\u5f52\u7ed3\u679c',
      ];
    }
    if (isAudit) {
      return [
        `\u660e\u786e\u5ba1\u67e5\u8303\u56f4\u548c\u901a\u8fc7\u6807\u51c6\uff1a${topic}`,
        '\u68c0\u67e5\u9879\u76ee\u7ed3\u6784\u3001\u8fd0\u884c\u72b6\u6001\u548c\u5173\u952e\u65e5\u5fd7',
        '\u6267\u884c\u5fc5\u8981\u7684\u9a8c\u8bc1\u5e76\u6574\u7406\u8bc1\u636e',
        '\u6c47\u603b\u95ee\u9898\u3001\u98ce\u9669\u548c\u540e\u7eed\u5904\u7406\u5efa\u8bae',
      ];
    }
    if (isDesktop) {
      return [
        `\u590d\u73b0\u684c\u9762\u4e0e\u5de5\u4f5c\u533a\u573a\u666f\uff1a${topic}`,
        '\u68c0\u67e5 Electron\u3001\u6d4f\u89c8\u5668\u9884\u89c8\u548c\u9762\u677f\u8054\u52a8\u8def\u5f84',
        '\u4fee\u6b63\u4ea4\u4e92\u3001\u5c3a\u5bf8\u6216\u8df3\u8f6c\u884c\u4e3a',
        '\u5b8c\u6210\u684c\u9762\u6216 UI \u56de\u5f52\u9a8c\u8bc1',
      ];
    }
    if (isFix) {
      return [
        `\u786e\u8ba4\u95ee\u9898\u8fb9\u754c\u548c\u671f\u671b\u7ed3\u679c\uff1a${topic}`,
        '\u5b9a\u4f4d\u76f8\u5173\u6a21\u5757\u548c\u72b6\u6001\u6d41',
        '\u5b8c\u6210\u6700\u5c0f\u4f46\u5b8c\u6574\u7684\u4fee\u590d\u6216\u91cd\u6784',
        '\u8fd0\u884c\u9a8c\u8bc1\u5e76\u8bf4\u660e\u5269\u4f59\u98ce\u9669',
      ];
    }
    return [
      `\u7406\u89e3\u5f53\u524d\u8bf7\u6c42\u548c\u5b8c\u6210\u6807\u51c6\uff1a${topic}`,
      '\u68c0\u67e5\u76f8\u5173\u4e0a\u4e0b\u6587\u548c\u5b9e\u73b0\u4f4d\u7f6e',
      '\u5b8c\u6210\u5fc5\u8981\u5904\u7406\u5e76\u4fdd\u6301\u53d8\u66f4\u6536\u655b',
      '\u9a8c\u8bc1\u7ed3\u679c\u5e76\u5411\u7528\u6237\u6c47\u62a5',
    ];
  }

  if (isCodexUi) {
    return [
      `Compare Codex behavior for: ${topic}`,
      'Separate main output events from task-level progress',
      'Rework progress, event stream, and jump targets',
      'Verify UI rhythm, links, and regression coverage',
    ];
  }
  if (isAudit) {
    return [
      `Define audit scope for: ${topic}`,
      'Inspect structure, runtime state, and logs',
      'Run targeted verification and gather evidence',
      'Report issues, risks, and next actions',
    ];
  }
  if (isDesktop) {
    return [
      `Reproduce desktop/workspace behavior for: ${topic}`,
      'Inspect Electron, preview, and panel coordination',
      'Fix interaction, sizing, or navigation behavior',
      'Run desktop or UI regression checks',
    ];
  }
  return [
    `Clarify the target outcome: ${topic}`,
    'Inspect the relevant code and state flow',
    'Implement the smallest complete change',
    'Verify the result and report residual risk',
  ];
}

function compactTopic(prompt: string, language: 'zh' | 'en'): string {
  const withoutPlan = prompt
    .replace(/Approved plan:[\s\S]*$/i, '')
    .replace(/Execute approved plan:[\s\S]*$/i, '')
    .trim();
  const firstLine =
    withoutPlan
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? prompt.trim();
  const normalized = firstLine.replace(/\s+/g, ' ');
  const maxLength = language === 'zh' ? 28 : 42;
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}...` : normalized;
}
