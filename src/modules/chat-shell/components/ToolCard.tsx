import { useTurnDisclosure } from './TurnDisclosure';
// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// ToolCard：线程工具活动行（Codex exec 工具卡）。
//
// 证据链（docs/codex-alignment/2026-08-24-thread-output-format-contract.md §1.2/§1.3/§2.3/§2.4/§3）：
// - I 分发器（reasoning-item-heading-BfIxDFSo.js）把 exec item 归一为 {icon, message, values}：
//     read       → icon `run-command` + toolActivity.active.read（target=displayLabel ?? basename(path)）
//     search     → icon `code-searching` + search.{folder(path 有)/query(有 query)/files(均无)}
//     list_files → icon `list-files` + list.{folder(path 有)/files}
//     其余 cmd → B(e) 命令状态机：executionStatus interrupted→stopped / isFinished→ran / 其余→running，
//                 icon `run-command`（interrupted→`stop`）；cmd 为空 → 无 detail 短文案
// - V6t 变换器证实 parsedCmd.type 仅 read/list_files/search/unknown 四值——Codex 本地文件写入
//   （apply_patch/update_file）与 bash 均落 unknown → 命令状态机卡（此为本组件 write/edit/bash 依据）。
// - 卡 chrome（app-initial）：ivs（header）→ evs（`flex min-w-0 flex-col` 包装）→ K_s
//   （`group/activity-header inline-flex min-w-0 max-w-full self-start items-center gap-1 p-0
//   text-start`；disclosure 存在时整行是 button aria-expanded）+ R_s（icon-2xs=14px chevron，
//   默认 opacity-0、行 hover/focus-visible 显示、expanded→rotate-90）+ X_s（body 容器）
// - body（OSs WebMCP 卡形态，本组件复用）：`flex min-w-0 flex-col gap-2` + CodeBlock ×2
//   （`max-h-48 overflow-auto`，title=toolLabel/resultLabel，truncated 切换标签）
//
// Oria Core 映射（R2 行为映射；E3 语义推断处已标注）：
//   toolName → parsedCmd.type：read→read；grep/search/web_search→search（web_search 无 Codex
//   等价 exec 类型，取其最邻近的 code-searching 行，E3）；ls/find/glob/list_*→list_files；
//   bash/write/edit/todo_*/其它→unknown（B 命令状态机）。
//   状态：isRunning→running / isComplete→ran / isError→failed。failed 无独立分支：B 的
//   isFinished 语义 → ran 文案 + ivs tone=warning（E3；Codex `stopped` 语义=interrupted 用户停止，
//   Oria Core 无此信号 → 不绑定 stopped，相位 API 预留）。
//   write/edit 无 command 字段 → cmd 空 → B 的短文案分支（`已运行命令`，不编造命令串）。
//
// 诚实缺口（铁律：不得假绑定）：
// - G3 read 的 skill-file 分支（readSkill/readInternalKnowledge + internal-knowledge 图标）：
//   Oria Core 工具事件不携带 skill 元数据 → 不实现。
// - G4 ivs hover 变暗媒体查询 / loading-shimmer / CodeBlock chrome（语法高亮、action bar）：
//   无对应基建 → 结构+文案保留；行色取静态 60%（=Codex text-text/60）+ group-hover 变亮
//   （纯 CSS 弱化实现）；CodeBlock 用 NC 现有 code 视觉。
// - G5 WebMCP 卡（mcp-tool-call item，webMcpTools/mcpTool 键族）：Oria Core 无 toolSurface 数据
//   → batch-1 不实现，缺口进 backlog。
//
// NC token 映射：text-size-chat=16px → text-lg；text-text/60 → text-text-400（--t6=60%）；
// icon-xs=16px → lucide size={16}；icon-2xs=14px → h-3.5 w-3.5。
import { type ReactNode } from 'react';
import {
  BrowserHostFactsBadge,
  type HarnessBrowserClaimAuditView,
  type HarnessBrowserHostFactsView,
} from '../../harness-ui';
import { ChevronRight, FileSearch2, FolderOpen, OctagonX, SquareTerminal } from 'lucide-react';

type Props = {
  toolName?: string;
  toolInput?: unknown;
  toolOutput?: unknown;
  isRunning?: boolean;
  isComplete?: boolean;
  isError?: boolean;
  defaultExpanded?: boolean;
  disclosureId?: string;
  summaryText?: string;
  inlinePreview?: boolean;
  /** NC 侧工具行文稿语言（默认 zh，与消息流现状一致）。 */
  language?: 'zh' | 'en';
};

/* ============================ 纯函数（单测锚定） ============================ */

/** toolInput 中查询字段的取值（Oria Core grep/search/write 常用 query/pattern，E3）。 */
export function inputQuery(toolInput: unknown): string | undefined {
  const input = toolInput as Record<string, unknown> | null | undefined;
  const value = input?.query ?? input?.pattern ?? input?.searchTerm;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** toolInput 中路径字段的取值。 */
export function inputPath(toolInput: unknown): string | undefined {
  const input = toolInput as Record<string, unknown> | null | undefined;
  const value = input?.path ?? input?.target ?? input?.filePath;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** 命令字段（Hermes bash 的 toolInput.command；与 Codex `parsedCmd.cmd` 值级对应，R2）。 */
export function commandFromInput(toolInput: unknown): string | undefined {
  const input = toolInput as Record<string, unknown> | null | undefined;
  const value = input?.command;
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/** 路径取 basename（对应 Codex `d()` 路径工具函数在 read/search/list 中的用法，E3 推断）。 */
export function baseName(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  return normalized.split('/').filter(Boolean).at(-1) ?? normalized;
}

/** 占位符插值（`{target}`/`{query}`/`{folder}`/`{command}`）。 */
export function interpolateActivityMessage(
  template: string,
  values: Record<string, string>
): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
}

export type ToolActivityPart =
  | { kind: 'action'; text: string }
  | { kind: 'detail'; text: string }
  | { kind: 'text'; text: string };

/** Strip any residual `<action>` / `<detail>` markup so raw tags never reach the UI. */
export function stripActivityMarkup(text: string): string {
  return text
    .replace(/<\/?action>/gi, '')
    .replace(/<\/?detail>/gi, '')
    .replace(/<\/?[a-z][a-z0-9_-]*\b[^>]*>/gi, '');
}

/** 富文本解析：`<action>`=加粗动作词、`<detail>`=普通上下文（Codex H_s 渲染器语义，E3）。
 *  DOTALL so multiline commands inside `<detail>` still parse; leftovers are stripped. */
export function splitActivityMessage(message: string): ToolActivityPart[] {
  const parts: ToolActivityPart[] = [];
  const re = /<action>([\s\S]*?)<\/action>|<detail>([\s\S]*?)<\/detail>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(message))) {
    if (m.index > last) {
      const raw = stripActivityMarkup(message.slice(last, m.index));
      if (raw) parts.push({ kind: 'text', text: raw });
    }
    if (m[1] !== undefined) {
      parts.push({ kind: 'action', text: stripActivityMarkup(m[1]) });
    } else {
      parts.push({ kind: 'detail', text: stripActivityMarkup(m[2] ?? '') });
    }
    last = re.lastIndex;
  }
  if (last < message.length) {
    const raw = stripActivityMarkup(message.slice(last));
    if (raw) parts.push({ kind: 'text', text: raw });
  }
  return parts;
}

export type ToolActivityPhase = 'running' | 'ran' | 'stopped' | 'failed';
export type ToolActivityIcon = 'run-command' | 'code-searching' | 'list-files' | 'stop';

export interface ResolvedToolActivity {
  icon: ToolActivityIcon;
  tone: 'default' | 'warning';
  parts: ToolActivityPart[];
}

/** 解析工具名为 Codex 活动行 {icon, message} 的 Oria Core 侧等价体（见文件头映射表）。 */
export function resolveToolActivity(
  toolName: string | undefined,
  toolInput: unknown,
  phase: ToolActivityPhase,
  language: 'zh' | 'en' = 'zh'
): ResolvedToolActivity {
  const t = toolActivityCopy[language];
  const name = (toolName ?? '').toLowerCase();
  const message = activityMessage(name, toolInput, phase, t);
  const icon: ToolActivityIcon =
    name === 'grep' || name === 'search' || name === 'web_search'
      ? 'code-searching'
      : name === 'ls' || name === 'find' || name === 'glob' || name.startsWith('list_')
        ? 'list-files'
        : phase === 'stopped'
          ? 'stop'
          : 'run-command';
  return {
    icon,
    // failed 无独立 tone（B 无 failed 分支）；failed 行依 Codex 惯例以警告色呈现（E3）。
    tone: phase === 'failed' ? 'warning' : 'default',
    parts: splitActivityMessage(message),
  };
}

function activityMessage(
  name: string,
  toolInput: unknown,
  phase: ToolActivityPhase,
  t: ToolActivityCopy
): string {
  switch (name) {
    case 'read':
    case 'read_file': {
      const target = baseName(inputPath(toolInput) ?? '');
      return interpolateActivityMessage(t.read, { target });
    }
    case 'grep':
    case 'search':
    case 'web_search': {
      const path = inputPath(toolInput);
      if (path) return interpolateActivityMessage(t.searchFolder, { folder: baseName(path) });
      const query = inputQuery(toolInput);
      if (query) return interpolateActivityMessage(t.searchQuery, { query });
      return t.searchFiles;
    }
    case 'ls':
    case 'find':
    case 'glob':
    case 'list_dir':
    case 'list_files': {
      const path = inputPath(toolInput);
      return path
        ? interpolateActivityMessage(t.listFolder, { folder: baseName(path) })
        : t.listFiles;
    }
    default: {
      // unknown → B(e) 命令状态机（contract §1.2 行为契约）。
      const command = commandFromInput(toolInput);
      const pathLabel = inputPath(toolInput) ? baseName(inputPath(toolInput)!) : '';
      const fallbackName = name || 'tool';
      const isZh = t.commandRan.includes('已运行');
      if (phase === 'stopped') {
        return command
          ? interpolateActivityMessage(t.commandStoppedDetail, { command })
          : t.commandStopped;
      }
      if (phase === 'ran' || phase === 'failed') {
        if (command) return interpolateActivityMessage(t.commandRanDetail, { command });
        // write_file 等无 command：展示工具名 + 路径，避免空的「已运行命令」
        if (pathLabel) {
          return isZh
            ? `<action>已运行</action> <detail>${fallbackName} · ${pathLabel}</detail>`
            : `<action>Ran</action> <detail>${fallbackName} · ${pathLabel}</detail>`;
        }
        return isZh
          ? `<action>已运行</action> <detail>${fallbackName}</detail>`
          : `<action>Ran</action> <detail>${fallbackName}</detail>`;
      }
      if (command) return interpolateActivityMessage(t.commandRunningDetail, { command });
      return isZh
        ? `<action>${fallbackName}</action> <detail>· 运行中</detail>`
        : `<action>${fallbackName}</action> <detail>· running</detail>`;
    }
  }
}

/** 内容截断阈值（R2 值级：Codex truncated 为数据侧字段，NC 以长度启发替代，0x 参考 maxPreviewLength 数量级）。 */
export const TOOL_ACTIVITY_TRUNCATE_LIMIT = 2000;

export function truncateToolActivityContent(
  content: string,
  limit = TOOL_ACTIVITY_TRUNCATE_LIMIT
): { text: string; truncated: boolean } {
  if (content.length <= limit) return { text: content, truncated: false };
  return { text: `${content.slice(0, limit)}\n…`, truncated: true };
}

/* ============================ 文案（R1 逐字转录） ============================ */

interface ToolActivityCopy {
  commandRunning: string;
  commandRunningDetail: string;
  commandRan: string;
  commandRanDetail: string;
  commandStopped: string;
  commandStoppedDetail: string;
  read: string;
  searchQuery: string;
  searchFiles: string;
  searchFolder: string;
  listFiles: string;
  listFolder: string;
  toolLabel(truncated: boolean): string;
  resultLabel(truncated: boolean): string;
}

/** 逐字转录自 Codex v26.818.41509 zh 包 / en defaultMessage（contract §1.2/§1.3）。
 *  空格形态（如 `<action>正在搜索</action><detail>文件</detail>` 无空格）保持原样。 */
export const toolActivityCopy: Record<'zh' | 'en', ToolActivityCopy> = {
  zh: {
    commandRunning: '<action>正在运行命令</action>',
    commandRunningDetail: '<action>正在运行</action> <detail>{command}</detail>',
    commandRan: '<action>已运行命令</action>',
    commandRanDetail: '<action>已运行</action> <detail>{command}</detail>',
    commandStopped: '<action>已停止命令</action>',
    commandStoppedDetail: '<action>已停止</action> <detail>{command}</detail>',
    read: '<action>正在读取</action> <detail>{target}</detail>',
    searchQuery: '<action>正在搜索</action> <detail>{query}</detail>',
    searchFiles: '<action>正在搜索</action><detail>文件</detail>',
    searchFolder: '<action>正在搜索</action> <detail>{folder} 文件夹中的文件</detail>',
    listFiles: '<action>正在列出</action><detail>文件</detail>',
    listFolder: '<action>正在列出</action> <detail>{folder} 文件夹中的文件</detail>',
    toolLabel: (truncated) => (truncated ? '工具（输入已截断）' : '工具'),
    resultLabel: (truncated) => (truncated ? '结果（已截断）' : '结果'),
  },
  en: {
    commandRunning: '<action>Running command</action>',
    commandRunningDetail: '<action>Running</action> <detail>{command}</detail>',
    commandRan: '<action>Ran command</action>',
    commandRanDetail: '<action>Ran</action> <detail>{command}</detail>',
    commandStopped: '<action>Stopped command</action>',
    commandStoppedDetail: '<action>Stopped</action> <detail>{command}</detail>',
    read: '<action>Reading</action> <detail>{target}</detail>',
    searchQuery: '<action>Searching</action> <detail>for {query}</detail>',
    searchFiles: '<action>Searching</action> <detail>files</detail>',
    searchFolder: '<action>Searching</action> <detail>files in {folder} folder</detail>',
    listFiles: '<action>Listing</action> <detail>files</detail>',
    listFolder: '<action>Listing</action> <detail>files in {folder} folder</detail>',
    toolLabel: (truncated) => (truncated ? 'Tool (input truncated)' : 'Tool'),
    resultLabel: (truncated) => (truncated ? 'Result (truncated)' : 'Result'),
  },
};

/** Codex rC 图标映射（contract §2.4）→ lucide 近似：run-command→SquareTerminal、
 *  code-searching→FileSearch2、list-files→FolderOpen、stop→OctagonX。 */
const TOOL_ACTIVITY_ICONS: Record<ToolActivityIcon, ReactNode> = {
  'run-command': <SquareTerminal size={16} />,
  'code-searching': <FileSearch2 size={16} />,
  'list-files': <FolderOpen size={16} />,
  stop: <OctagonX size={16} />,
};

/* ============================ 组件 ============================ */

/** ivs 卡 header（K_s 简化）：group/activity-header 行；有 body（disclosure）时整行为 button。 */
function ActivityHeader({
  activity,
  hasBody,
  expanded,
  onToggle,
  summary,
  statusHint,
}: {
  activity: ResolvedToolActivity;
  hasBody: boolean;
  expanded: boolean;
  onToggle: () => void;
  summary: ReactNode;
  statusHint?: string;
}) {
  const rowClass =
    'group/activity-header flex w-full min-w-0 max-w-full items-center gap-1 p-0 text-start' +
    (hasBody
      ? ' cursor-pointer rounded-md bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0 focus-visible:ring-inset'
      : '');
  const content = (
    <>
      <span
        className={activity.tone === 'warning' ? 'contents text-warning' : 'contents text-text-400'}
      >
        {TOOL_ACTIVITY_ICONS[activity.icon]}
      </span>
      <span className="min-w-0 flex-1 truncate text-text-300 transition-colors group-hover/activity-header:text-text-100">
        {summary}
      </span>
      {statusHint ? (
        <span className="shrink-0 rounded-full bg-control px-2 py-0.5 text-[11px] text-text-400">
          {statusHint}
        </span>
      ) : null}
      {hasBody ? (
        <ChevronRight
          aria-hidden="true"
          className={`h-3.5 w-3.5 shrink-0 text-text-400 opacity-0 transition-transform duration-300 group-focus-visible/activity-header:opacity-100 group-hover/activity-header:opacity-100 ${
            expanded ? 'rotate-90 opacity-100' : ''
          }`}
        />
      ) : null}
    </>
  );
  if (hasBody) {
    return (
      <button type="button" aria-expanded={expanded} onClick={onToggle} className={rowClass}>
        {content}
      </button>
    );
  }
  return <div className={rowClass}>{content}</div>;
}

/** OSs body 的 CodeBlock 段（Ez 简化：max-h-48 + title；chrome 见文件头 G4）。 */
function ToolCodeBlock({ title, content }: { title: string; content: string }) {
  return (
    <div
      className="min-w-0 max-w-full overflow-hidden rounded-md border border-border-subtle bg-control"
      data-tool-code-block
    >
      <div className="truncate border-b border-border-subtle px-3 py-1.5 text-[11px] font-medium text-text-400">
        {title}
      </div>
      <pre
        data-tool-code-pre
        className="max-h-48 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-[11px] leading-5 text-text-300"
      >
        {content}
      </pre>
    </div>
  );
}

function readObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function readToolStatusHint(
  toolName: string,
  output: unknown,
  language: 'zh' | 'en'
): string | undefined {
  if (toolName !== 'run_commands' && toolName !== 'search_web') return undefined;

  const chinese = language === 'zh';
  const parsed = typeof output === 'string' ? readJson(output) : output;
  const formatted = typeof output === 'string' && parsed === undefined ? output : '';
  if (toolName === 'run_commands') {
    const records = Array.isArray(parsed) ? parsed : [parsed];
    const promoted = records.some((entry) => {
      const record = readObject(entry);
      return (
        record?.promoted === true ||
        (record?.status === 'running' &&
          typeof record.taskId === 'string' &&
          Boolean(record.taskId.trim()))
      );
    });
    // Formatted command metadata comes first in a structured result.
    const formattedPromotion = formatted.split(/^Result \d+\r?\n/m).some((block) => {
      const fields = /^(?:(?:promoted|taskId|status):[^\r\n]*(?:\r?\n|$))+/u.exec(block)?.[0];
      if (!fields) return false;
      const status = /^status:[ \t]*(\S+)/m.exec(fields)?.[1];
      const promoted = /^promoted:[ \t]*true[ \t]*\r?$/m.test(fields);
      const hasTask = /^taskId:[ \t]*\S+/m.test(fields);
      return status === 'running' ? promoted || hasTask : !status && promoted;
    });
    if (promoted || formattedPromotion) {
      return chinese ? '已转入后台继续运行' : 'Continuing in the background';
    }
    return undefined;
  }

  const metadata = formatted.split(/^(?:attemptedProviders|results):/m, 1)[0];
  const readField = (key: string) =>
    new RegExp(`^${key}:[ \\t]*([^\\r\\n]*)`, 'm').exec(metadata)?.[1].trim();
  const record = readObject(parsed);
  if (record?.success === false || readField('success') === 'false') return undefined;
  const engine = record?.engine ?? record?.provider ?? readField('engine') ?? readField('provider');
  const note = record?.note ?? readField('note');
  const fallbackNote = record?.fallbackNote ?? readField('fallbackNote');
  if (
    engine === 'bing' ||
    record?.fallback === true ||
    readField('fallback') === 'true' ||
    (typeof fallbackNote === 'string' && fallbackNote.trim()) ||
    (typeof note === 'string' && /\b(?:fallback|fell back|falling back)\b/i.test(note))
  ) {
    return chinese ? '已自动切至备用搜索通道' : 'Switched to a backup search provider';
  }
  return undefined;
}

function readFormattedBrowserFacts(text: string): Record<string, unknown> | undefined {
  // Production frames put hostFacts directly after the session metadata and
  // append untrustedReply last. Older records put the reply before hostFacts.
  const canonical =
    /^browserSessionId:[^\r\n]*\r?\nrole:[^\r\n]*\r?\nstatus:[^\r\n]*\r?\n(hostFacts:[ \t]*)/m.exec(
      text
    );
  const header = canonical
    ? {
        index: canonical.index + canonical[0].length - canonical[1].length,
        length: canonical[1].length,
      }
    : [...text.matchAll(/^(?:hostFacts:|BROWSER_HOST_FACTS\b[: ]*)[ \t]*/gm)]
        .map((match) => ({
          index: match.index,
          length: match[0].length,
        }))
        .at(-1);
  if (!header) return undefined;
  const body = text.slice(header.index + header.length);
  const end = body.search(/^(?:claimAudit|verificationPolicy|untrustedReply):/m);
  const block = (end < 0 ? body : body.slice(0, end)).trim();
  const sessionId = /^browserSessionId:[ \t]*(\S+)/m.exec(text)?.[1];
  const json = readObject(readJson(block.replace(/^```(?:json)?\s*|\s*```$/g, '')));
  if (json) return json.hostFacts ? json : { browserSessionId: sessionId, hostFacts: json };

  // formatToolOutput emits an unindented heading, then one Result N per record.
  // Arrays of strings stay on consecutive lines and empty arrays are omitted.
  const readField = (source: string, key: string) =>
    new RegExp(`^${key}:[ \\t]*([^\\r\\n]*(?:\\r?\\nhttps?://[^\\r\\n]*)*)`, 'm')
      .exec(source)?.[1]
      .trim() ?? '';
  const readOrigins = (source: string, key: string) =>
    readField(source, key)
      .split(/\r?\n/)
      .filter((line) => /^https?:\/\/\S+$/.test(line));
  const readEntries = (key: string) => {
    const group = new RegExp(
      `^${key}:[ \\t]*Result \\d+\\r?\\n([\\s\\S]*?)(?=^(?:browserSessionId|turnIndex|visionMode|visitedOrigins|blockedOrigins|userDeclinedOrigins|evidenceScreenshots|latestScreenshotPath|pauseReason|finalUrl|finalOrigin|collectedAt):|(?![\\s\\S]))`,
      'm'
    );
    return (group.exec(block)?.[1] ?? '').split(/^Result \d+\s*$/m).filter(Boolean);
  };
  const pauseReason = readField(block, 'pauseReason');
  if (!pauseReason) return undefined;
  const auditBlock =
    /^claimAudit:[ \t]*([\s\S]*?)(?=^verificationPolicy:|^untrustedReply:|(?![\s\S]))/m.exec(
      end < 0 ? '' : body.slice(end)
    )?.[1] ?? '';
  return {
    browserSessionId: readField(block, 'browserSessionId') || sessionId,
    hostFacts: {
      visitedOrigins: readOrigins(block, 'visitedOrigins'),
      blockedOrigins: readEntries('blockedOrigins').map((item) => ({
        origin: readField(item, 'origin'),
        reason: readField(item, 'reason'),
      })),
      evidenceScreenshots: readEntries('evidenceScreenshots').map((item) => ({
        path: readField(item, 'path'),
        sha256: readField(item, 'sha256'),
        origin: readField(item, 'origin'),
      })),
      pauseReason,
      finalUrl: readField(block, 'finalUrl'),
    },
    claimAudit: {
      claimedOrigins: readOrigins(auditBlock, 'claimedOrigins'),
      unverifiedOrigins: readOrigins(auditBlock, 'unverifiedOrigins'),
    },
  };
}

function extractBrowserHostFacts(
  toolName: string,
  toolOutput: unknown
): {
  browserSessionId?: string;
  hostFacts: HarnessBrowserHostFactsView;
  claimAudit?: HarnessBrowserClaimAuditView;
} | null {
  if (toolName !== 'run_browser_subagent' && toolName !== 'resume_browser_subagent') {
    return null;
  }
  const rec =
    typeof toolOutput === 'string'
      ? (readObject(readJson(toolOutput)) ?? readFormattedBrowserFacts(toolOutput))
      : readObject(toolOutput);
  const hfRec = readObject(rec?.hostFacts);
  if (!hfRec || !rec) return null;
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  const records = (value: unknown) =>
    Array.isArray(value) ? value.map(readObject).filter((item) => item !== undefined) : [];
  const hostFacts: HarnessBrowserHostFactsView = {
    visitedOrigins: strings(hfRec.visitedOrigins),
    blockedOrigins: records(hfRec.blockedOrigins).flatMap(({ origin, reason }) =>
      typeof origin === 'string' && origin && typeof reason === 'string' ? [{ origin, reason }] : []
    ),
    evidenceScreenshots: records(hfRec.evidenceScreenshots).flatMap(({ path, sha256, origin }) =>
      typeof path === 'string' && path && typeof sha256 === 'string' && typeof origin === 'string'
        ? [{ path, sha256, origin }]
        : []
    ),
    pauseReason: typeof hfRec.pauseReason === 'string' ? hfRec.pauseReason : 'NONE',
    finalUrl: typeof hfRec.finalUrl === 'string' && hfRec.finalUrl ? hfRec.finalUrl : undefined,
  };
  const ca = readObject(rec.claimAudit);
  const claimAudit = ca
    ? {
        claimedOrigins: strings(ca.claimedOrigins),
        unverifiedOrigins: strings(ca.unverifiedOrigins),
      }
    : undefined;
  const browserSessionId = hfRec.browserSessionId ?? rec.browserSessionId;
  return {
    browserSessionId: typeof browserSessionId === 'string' ? browserSessionId : undefined,
    hostFacts,
    claimAudit,
  };
}

export function ToolCard({
  toolName = '',
  toolInput,
  toolOutput,
  isRunning = false,
  isComplete = false,
  isError = false,
  defaultExpanded = false,
  disclosureId,
  summaryText,
  inlinePreview = false,
  language = 'zh',
}: Props): ReactNode {
  const [expanded, setExpanded] = useTurnDisclosure(disclosureId, defaultExpanded);
  const showPreview = inlinePreview || expanded;
  const phase: ToolActivityPhase = isError
    ? 'failed'
    : isRunning
      ? 'running'
      : isComplete
        ? 'ran'
        : 'running';
  const activity = resolveToolActivity(toolName, toolInput, phase, language);
  const hasBody = toolInput != null || toolOutput != null;
  const inputPreview =
    toolInput != null ? truncateToolActivityContent(JSON.stringify(toolInput, null, 2)) : null;
  const outputPreview = toolOutput != null ? truncateToolActivityContent(String(toolOutput)) : null;
  const t = toolActivityCopy[language];

  // Collapsed: single-line ellipsis. Expanded body uses ToolCodeBlock (scrollable).
  const summary = (
    <span
      data-tool-activity-summary
      className="block min-w-0 max-w-full truncate overflow-hidden text-ellipsis whitespace-nowrap text-sm leading-5"
    >
      {summaryText ??
        activity.parts.map((part, index) =>
          part.kind === 'action' ? (
            <span key={index} className="font-semibold">
              {part.text}
            </span>
          ) : (
            <span key={index}>{part.text}</span>
          )
        )}
    </span>
  );

  const browserFacts = extractBrowserHostFacts(toolName, toolOutput);

  return (
    <div
      className="flex min-w-0 max-w-full flex-col overflow-hidden"
      data-tool-activity-card
      data-tool-name={toolName}
      data-tool-expanded={showPreview ? 'true' : 'false'}
    >
      <ActivityHeader
        activity={activity}
        hasBody={hasBody && !inlinePreview}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        summary={summary}
        statusHint={isError ? undefined : readToolStatusHint(toolName, toolOutput, language)}
      />
      {browserFacts ? (
        <BrowserHostFactsBadge
          browserSessionId={browserFacts.browserSessionId}
          hostFacts={browserFacts.hostFacts}
          claimAudit={browserFacts.claimAudit}
          language={language}
        />
      ) : null}
      {showPreview && hasBody ? (
        <div className="flex min-w-0 flex-col gap-2 pt-1">
          {inputPreview ? (
            <ToolCodeBlock
              title={t.toolLabel(inputPreview.truncated)}
              content={inputPreview.text}
            />
          ) : null}
          {outputPreview ? (
            <ToolCodeBlock
              title={t.resultLabel(outputPreview.truncated)}
              content={outputPreview.text}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
