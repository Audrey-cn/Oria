import { canonicalWorkspaceRoot } from '../../../shared/utils/canonicalWorkspaceRoot';

export type StarterLanguage = 'zh' | 'en';
export type StarterWorkspaceKind = 'code' | 'docs' | 'empty' | 'other';

export interface StarterGitSignal {
  branch?: string;
  changedFileCount?: number;
}

export interface StarterSessionSignal {
  sessionId: string;
  cwd?: string | null;
  title?: string | null;
  updatedAt?: string | null;
}

export interface LiveStarterCard {
  id: 'continue' | 'progress' | 'deep';
  icon: 'folder' | 'network' | 'file';
  title: string;
  hint: string;
  meta?: string;
  prompt: string;
  /** Card 1 falls back to the folder picker when no live workspace signal exists. */
  openWorkspace?: boolean;
}

export interface BuildLiveStarterCardsInput {
  language: StarterLanguage;
  projectName?: string;
  workspacePath?: string;
  workspaceName?: string;
  currentWorkspace?: string;
  currentSessionId?: string;
  sessions?: readonly StarterSessionSignal[];
  git?: StarterGitSignal | null;
  workspaceKind?: StarterWorkspaceKind;
  memoryCount?: number;
  now?: number;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const RECENT_THREAD_WINDOW = 7 * DAY;
const RECENT_PROGRESS_WINDOW = 72 * HOUR;

const CODE_MANIFESTS = new Set([
  'package.json',
  'cargo.toml',
  'pyproject.toml',
  'go.mod',
  'build.gradle',
  'build.gradle.kts',
  'pom.xml',
  'composer.json',
  'gemfile',
  'pubspec.yaml',
  'mix.exs',
  'cmakelists.txt',
  'makefile',
  'deno.json',
]);
const DOC_DIRECTORIES = new Set(['docs', 'doc', 'notes', 'note', 'research', 'knowledge']);

function basename(path?: string | null) {
  return (
    path
      ?.replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || undefined
  );
}

function ageOf(session: StarterSessionSignal, now: number) {
  const updated = Date.parse(session.updatedAt ?? '');
  return Number.isFinite(updated) ? now - updated : Number.POSITIVE_INFINITY;
}

function recentTitledSessions(
  sessions: readonly StarterSessionSignal[],
  now: number,
  windowMs: number,
  currentSessionId?: string
) {
  return sessions
    .filter(
      (session) =>
        session.title?.trim() &&
        session.sessionId !== currentSessionId &&
        ageOf(session, now) >= 0 &&
        ageOf(session, now) <= windowMs
    )
    .sort((a, b) => ageOf(a, now) - ageOf(b, now));
}

function inWorkspace(session: StarterSessionSignal, path?: string) {
  if (!path || !session.cwd) return false;
  return canonicalWorkspaceRoot(session.cwd) === canonicalWorkspaceRoot(path);
}

/** Fast, filesystem-free classification of a top-level directory listing. */
export function classifyStarterWorkspace(
  entries: readonly { name: string; type: 'file' | 'directory' }[]
): StarterWorkspaceKind {
  if (entries.length === 0) return 'empty';
  const lower = entries.map((entry) => entry.name.toLowerCase());
  if (lower.some((name) => CODE_MANIFESTS.has(name))) return 'code';
  if (
    entries.some((entry) => entry.type === 'file' && /\.(md|mdx|txt|org|rst)$/i.test(entry.name)) ||
    entries.some(
      (entry) => entry.type === 'directory' && DOC_DIRECTORIES.has(entry.name.toLowerCase())
    )
  )
    return 'docs';
  return 'other';
}

export function buildLiveStarterCards({
  language,
  projectName,
  workspacePath,
  workspaceName,
  currentWorkspace,
  currentSessionId,
  sessions = [],
  git,
  workspaceKind,
  memoryCount = 0,
  now = Date.now(),
}: BuildLiveStarterCardsInput): LiveStarterCard[] {
  const zh = language === 'zh';
  const name = workspaceName?.trim() || basename(workspacePath) || projectName?.trim();
  const displayName = name || (zh ? '当前工作区' : 'the current workspace');
  const branch = git?.branch?.trim() || undefined;
  const changed = git?.changedFileCount;
  const dirty = typeof changed === 'number' && changed > 0;
  const modifiedLabel = zh
    ? `${changed ?? 0} 个改动文件`
    : `${changed ?? 0} modified file${changed === 1 ? '' : 's'}`;
  const gitMeta = branch
    ? `${branch} · ${modifiedLabel}`
    : typeof changed === 'number'
      ? modifiedLabel
      : undefined;
  const gitPrompt = branch
    ? zh
      ? `请检查「${displayName}」的 ${branch} 分支（${modifiedLabel}），概括当前状态并建议下一步。`
      : `Review ${displayName} on ${branch} (${modifiedLabel}), summarize the current status, and suggest next steps.`
    : undefined;

  const recentThreads = recentTitledSessions(sessions, now, RECENT_THREAD_WINDOW, currentSessionId);
  const continuity =
    recentThreads.find((session) => inWorkspace(session, workspacePath ?? currentWorkspace)) ??
    recentThreads[0];

  const continueCard: LiveStarterCard = dirty
    ? {
        id: 'continue',
        icon: 'folder',
        title: zh ? `继续「${displayName}」未提交改动` : `Continue ${displayName} uncommitted work`,
        hint: zh
          ? '检查未提交的 diff 并规划下一步'
          : 'Inspect the uncommitted diff and plan next step',
        meta: gitMeta,
        prompt: zh
          ? `请检查「${displayName}」${branch ? `的 ${branch} 分支` : ''}的未提交改动（${modifiedLabel}），概括已完成的进展并建议下一步。`
          : `Review uncommitted changes in ${displayName}${branch ? ` on ${branch}` : ''} (${modifiedLabel}), summarize progress so far, and suggest the next step.`,
      }
    : continuity
      ? {
          id: 'continue',
          icon: 'folder',
          title: zh
            ? `继续上次推进：«${continuity.title!.trim()}»`
            : `Resume recent thread: ${continuity.title!.trim()}`,
          hint: zh ? '从上次停下的地方继续' : 'Pick up where the last thread left off',
          meta: gitMeta,
          prompt: zh
            ? `请继续「${continuity.title!.trim()}」在${displayName}${branch ? ` ${branch} 分支（${modifiedLabel}）` : ''}的推进：回顾已完成的部分与未决事项，再给出下一步。`
            : `Resume “${continuity.title!.trim()}” in ${displayName}${branch ? ` on ${branch} (${modifiedLabel})` : ''}: recap what was done and what is still open, then propose the next step.`,
        }
      : {
          id: 'continue',
          icon: 'folder',
          title: name
            ? zh
              ? `继续 ${name}`
              : `Continue ${name}`
            : zh
              ? '打开工作区'
              : 'Open workspace',
          hint: name
            ? zh
              ? '起草项目状态检查'
              : 'Draft a project status review'
            : zh
              ? '选择一个工作文件夹'
              : 'Choose a folder to work in',
          meta: gitMeta,
          prompt:
            gitPrompt ??
            (zh
              ? `请概括${displayName}的结构、最近的变更和建议的下一步。`
              : `Summarize the ${displayName} structure, recent changes, and recommended next steps.`),
          openWorkspace: !workspacePath && !git,
        };

  const recent72 = recentTitledSessions(sessions, now, RECENT_PROGRESS_WINDOW, currentSessionId);
  const workspaceCount = new Set(
    recent72.map((session) =>
      session.cwd ? canonicalWorkspaceRoot(session.cwd) : session.sessionId
    )
  ).size;
  const followUp = recent72[0] ?? recentThreads[0];
  const progressCard: LiveStarterCard =
    recent72.length >= 2
      ? {
          id: 'progress',
          icon: 'network',
          title: zh ? '梳理近 3 天工作进展与待办' : 'Review recent 72h progress & follow-ups',
          hint: zh
            ? `${recent72.length} 个会话 · ${workspaceCount} 个工作区`
            : `${recent72.length} threads · ${workspaceCount} workspaces`,
          prompt: zh
            ? `请梳理最近 72 小时在 ${workspaceCount} 个工作区的 ${recent72.length} 个会话：概括已完成的工作、待决事项和下一步行动。`
            : `Review the ${recent72.length} sessions from the last 72 hours across ${workspaceCount} workspaces: summarize completed work, open decisions, and next actions.`,
        }
      : followUp
        ? {
            id: 'progress',
            icon: 'network',
            title: zh ? `跟进 ${followUp.title!.trim()}` : `Follow up: ${followUp.title!.trim()}`,
            hint: zh ? '查找最近任务的进度和下一步' : 'Find recent progress and next steps',
            prompt: zh
              ? `请跟进「${followUp.title!.trim()}」在${displayName}的进度：概括已完成的决策与未决事项，并制定可并行推进的下一步计划。`
              : `Follow up on “${followUp.title!.trim()}” in ${displayName}: summarize decisions and open items, then draft a parallel plan for the next steps.`,
          }
        : {
            id: 'progress',
            icon: 'network',
            title: zh ? '开始多智能体研究' : 'Start multi-agent research',
            hint: zh ? '起草可并行开展的研究任务' : 'Draft a brief for parallel research',
            prompt: zh
              ? '帮我制定一份研究计划，将问题拆成可由多个智能体并行完成的任务，并说明如何核验和汇总结果。'
              : 'Help me plan a research task. Break it into work that agents can do in parallel and explain how to verify and synthesize their findings.',
          };

  const deepCard: LiveStarterCard =
    workspaceKind === 'code'
      ? {
          id: 'deep',
          icon: 'file',
          title: zh
            ? `检查「${displayName}」架构与测试健康度`
            : `Audit ${displayName} architecture & test health`,
          hint: zh ? '找出结构风险和测试缺口' : 'Find structural risks and test gaps',
          meta:
            memoryCount > 0
              ? zh
                ? `已沉淀 ${memoryCount} 条星图记忆`
                : `${memoryCount} Starmap memories`
              : undefined,
          prompt: zh
            ? `请检查「${displayName}」的架构分层与测试覆盖度，指出主要风险，并按优先级给出改进建议。`
            : `Audit ${displayName} architecture and test coverage, flag the main risks, and propose prioritized improvements.`,
        }
      : workspaceKind === 'docs'
        ? {
            id: 'deep',
            icon: 'file',
            title: zh
              ? `整理「${displayName}」文档结构与核心要点`
              : `Synthesize ${displayName} docs & key insights`,
            hint: zh ? '提炼文档脉络与关键结论' : 'Extract structure and key takeaways',
            meta:
              memoryCount > 0
                ? zh
                  ? `已沉淀 ${memoryCount} 条星图记忆`
                  : `${memoryCount} Starmap memories`
                : undefined,
            prompt: zh
              ? `请整理「${displayName}」的文档结构，提炼每部分的要点、未决问题和建议的阅读顺序。`
              : `Synthesize the ${displayName} docs: outline the structure, extract key points and open questions, and suggest a reading order.`,
          }
        : {
            id: 'deep',
            icon: 'file',
            title: zh ? '概览工作区' : 'Summarize workspace',
            hint: name
              ? zh
                ? `了解 ${name} 的结构和当前状态`
                : `Explore ${name} structure and status`
              : zh
                ? '了解项目结构和当前状态'
                : 'Get oriented in the current project',
            meta:
              memoryCount > 0
                ? zh
                  ? `已沉淀 ${memoryCount} 条星图记忆`
                  : `${memoryCount} Starmap memories`
                : undefined,
            prompt: zh
              ? `请综合${displayName}的结构、最近的 Git 变更和相关星图记忆中的决策，给出可执行的下一步。`
              : `Summarize ${displayName} structure, recent Git changes, and relevant Memory Starmap decisions into actionable next steps.`,
          };

  return [continueCard, progressCard, deepCard];
}
