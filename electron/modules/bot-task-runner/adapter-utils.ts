import { isValidCliProfile } from '../../shared/cli-routing';
import type { BotTaskRecord } from '../bot-task-ledger/types';

/** Older task records use botId. Explicit null denotes the default Bot. */
export function botTaskProfile(task: BotTaskRecord): string | null {
  const raw = Object.hasOwn(task.metadata ?? {}, 'profileId')
    ? task.metadata?.profileId
    : task.botId.replace(/^profile:/, '');
  if (raw === null) return null;
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (name.toLowerCase() === 'default') return null;
  if (!isValidCliProfile(name)) throw new Error('Invalid Bot task profile.');
  return name;
}

/** Re-submit recoverable context without claiming native CLI/session continuation. */
export function botTaskPrompt(task: BotTaskRecord): string {
  const sections = [task.prompt];
  if (task.checkpoint) {
    const checkpoint = task.checkpoint;
    sections.push(
      [
        'Resume this task from the saved checkpoint:',
        `Stage ${checkpoint.phase}: ${checkpoint.summary}`,
        ...(checkpoint.attemptedPaths.length
          ? [`Already tried: ${checkpoint.attemptedPaths.join('; ')}`]
          : []),
        ...(checkpoint.lastTool
          ? [
              `Last tool: ${checkpoint.lastTool.name}${checkpoint.lastTool.summary ? ` — ${checkpoint.lastTool.summary}` : ''}`,
            ]
          : []),
        ...(checkpoint.lastArtifact ? [`Last artifact: ${checkpoint.lastArtifact}`] : []),
        ...(task.resumeHint ? [`Resume note: ${task.resumeHint}`] : []),
        'Inspect existing work before continuing and avoid repeating completed steps.',
      ].join('\n')
    );
  } else if (task.resumeHint?.trim()) {
    sections.push(`Additional steering / resume note:\n${task.resumeHint.trim()}`);
  }
  const rejected = task.approvals.filter((approval) => approval.decision === 'rejected');
  if (rejected.length)
    sections.push(
      [
        'The user rejected these operations. Do not perform them or bypass these constraints:',
        ...rejected.map(
          (approval) =>
            `- ${approval.summary}${approval.operation ? `: ${approval.operation}` : ''}`
        ),
      ].join('\n')
    );
  return sections.join('\n\n');
}

export function remainingBotTaskDuration(task: BotTaskRecord, now: number): number {
  const elapsed = task.startedAt === undefined ? 0 : Math.max(0, now - task.startedAt);
  return Math.max(1, Math.min(2_147_483_647, task.budget.maxDurationMs - elapsed));
}
