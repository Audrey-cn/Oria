export type HarnessMode = 'engineering' | 'companion';

export interface HarnessProfile {
  readonly mode: HarnessMode;
  readonly readBeforeEdit: boolean;
  readonly postToolMaxChars: number;
  readonly microcompactStaleTurns: number;
  readonly statefulCompactionAnchors: boolean;
}

const ENGINEERING: HarnessProfile = Object.freeze({
  mode: 'engineering',
  readBeforeEdit: true,
  postToolMaxChars: 4000,
  microcompactStaleTurns: 6,
  statefulCompactionAnchors: true,
});

const COMPANION: HarnessProfile = Object.freeze({
  mode: 'companion',
  readBeforeEdit: false,
  postToolMaxChars: 6000,
  microcompactStaleTurns: 10,
  statefulCompactionAnchors: true,
});

export function resolveHarnessProfile(
  surface: 'workbench' | 'bot',
  opts?: { engineeringStrictMode?: boolean }
): HarnessProfile {
  return surface === 'workbench' || opts?.engineeringStrictMode === true ? ENGINEERING : COMPANION;
}

/** The caller supplies paths in the same canonical form used to record successful reads. */
export function checkReadBeforeEditGuard(
  readPaths: ReadonlySet<string>,
  targetPath: string,
  profile: HarnessProfile
): { allowed: boolean; reason?: string } {
  if (!profile.readBeforeEdit || readPaths.has(targetPath)) return { allowed: true };
  return { allowed: false, reason: `Read ${targetPath} before editing it.` };
}

export function truncateToolOutputWithOverflow(
  output: string,
  opts: { maxChars: number; overflowRef?: string }
): { text: string; truncated: boolean; omittedChars: number } {
  const maxChars = Math.max(0, Math.floor(opts.maxChars) || 0);
  if (output.length <= maxChars) return { text: output, truncated: false, omittedChars: 0 };

  const notice = '\n[Output truncated]';
  const overflowRef = opts.overflowRef?.replace(/\s+/g, ' ').trim();
  const overflowNotice = overflowRef ? `\n[Output truncated. Full output: ${overflowRef}]` : notice;
  const suffix =
    [overflowNotice, overflowRef && `… [${overflowRef}]`, notice, '…'].find(
      (candidate) => candidate && candidate.length <= maxChars
    ) || '';
  const retained = output.slice(0, maxChars - suffix.length).replace(/[\uD800-\uDBFF]$/u, '');
  return {
    text: retained + suffix,
    truncated: true,
    omittedChars: output.length - retained.length,
  };
}

const BULKY_OUTPUT_CHARS = 800;

/** Turns begin at user messages. Count back from the most recent user message. */
export function microcompactStaleToolOutputs<
  T extends { role: string; toolName?: string; content: string },
>(messages: readonly T[], keepRecentTurns: number): T[] {
  let recentStart = messages.length;
  let turnsLeft = Math.max(0, Math.floor(keepRecentTurns) || 0);
  while (recentStart > 0 && turnsLeft > 0) {
    if (messages[--recentStart].role === 'user') turnsLeft--;
  }

  return messages.map((message, index) => {
    if (
      index >= recentStart ||
      message.role !== 'tool' ||
      message.content.length <= BULKY_OUTPUT_CHARS
    ) {
      return message;
    }
    const lineCount = message.content.replace(/\r?\n$/, '').split(/\r\n|\n|\r/).length;
    const toolName = message.toolName?.replace(/\s+/g, ' ').trim() || 'Tool';
    return {
      ...message,
      content: `[${toolName}: ${lineCount} ${lineCount === 1 ? 'line' : 'lines'} of stale output compacted]`,
    };
  });
}

const CONSTRAINT =
  /\b(?:do not|don['’]t|must not|must|never|only|forbidden|prohibited|required|avoid|keep .* unchanged)\b|不要|禁止|不得|不可|不能|务必|必须|仅限|只允许|请勿/iu;
const GOAL =
  /^(?:(?:primary )?(?:goal|objective|task)\b|(?:please\s+)?(?:implement|fix|add|build|create|update|write|investigate|verify|run|support|enable)\b|目标|任务|实现|修复|添加|验证|请)/iu;

export function extractCompactionAnchors(messages: readonly { role: string; content: string }[]): {
  goals: string[];
  constraints: string[];
} {
  const goals = new Set<string>();
  const constraints = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const prose = message.content.replace(
      /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[`~]*[^\S\n]*(?:\n|$)/gm,
      ''
    );
    const statements = prose.split(/\r?\n|(?<=[。！？；])|(?<=[.!?;])\s+/u);
    let firstCandidate: string | undefined;
    let foundExplicitGoal = false;
    for (const statement of statements) {
      const line = statement.trim().replace(/^(?:#{1,6}|[-*+]|\d+[.)])\s+/, '');
      if (!line) continue;
      if (CONSTRAINT.test(line)) {
        constraints.add(line);
      } else {
        firstCandidate ??= line;
        if (GOAL.test(line)) {
          goals.add(line);
          foundExplicitGoal = true;
        }
      }
    }
    if (!foundExplicitGoal && firstCandidate) goals.add(firstCandidate);
  }
  return { goals: [...goals], constraints: [...constraints] };
}
