import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { ComposerSuggestionPopup } from './ComposerSuggestionPopup';
import { useEffect, useState, type RefObject } from 'react';
import { Blocks, Bot, FileText, ListTree, Plug, Sparkles, Wrench, Zap } from 'lucide-react';
import type { AppSettings } from '../../../types';
import { useEscapeDismissLayer } from '@/shared/hooks/useEscapeDismissLayer';
import { CodexSessionIcon } from '@/shared/ui/CodexSessionIcon';

/** Raw category as provided by producers (keeps `mcp-tool` for backward compat). */
export type MentionCategory =
  'skill' | 'plugin' | 'mcp' | 'mcp-tool' | 'tool' | 'mode' | 'sub-agent' | 'context' | 'file';

/** Normalized source used for grouping/labels/icons. */
export type MentionSource =
  'skill' | 'plugin' | 'mcp' | 'tool' | 'mode' | 'sub-agent' | 'context' | 'file';

export interface MentionItem {
  id: string;
  label: string;
  insertionText?: string;
  description?: string;
  category: MentionCategory;
  icon?: React.ComponentType<{ size?: number }>;
  /** Codex 确定性会话图标 seed（sub-agent 行 = profileId；B4 镜像 mRa 落点 ①）。 */
  iconSeed?: string;
}

interface MentionDropdownProps {
  visible: boolean;
  items: MentionItem[];
  selectedIndex: number;
  language: AppSettings['language'];
  onSelect: (item: MentionItem) => void;
  onClose: () => void;
  anchorRef?: RefObject<HTMLElement | null>;
  anchorRect?: DOMRect;
}

/**
 * atMentionList.*（C2-10 镜像 zh-CN-BQr_ouOR.js / en: app-initial defaultMessage）：
 * - skills/plugins/files：技能/Skills、插件/Plugins、文件/Files 与 Codex 逐字一致（R1 同值零 diff）。
 * - agents（智能体/Agents）→ sub-agent 组头、mcpServers（MCP 服务器/MCP servers）→ mcp 组头：
 *   R1 值采用（B4-1 后 mcp 区 = MCP 服务器、sub-agent 区 = 智能体；apps 为 Codex 应用分区，
 *   Oria 无独立分区 → 待开发，不借用）。
 * - noResults（无结果/No results）不绑：提及无匹配即整体隐藏（B4-1 契约行为），空态行注入需战役决策。
 * - badge 为 Oria 特有徽标（Codex 无），不参与对账。
 */
const COPY = {
  zh: {
    noResults: '无匹配结果',
    group: {
      skill: '技能',
      plugin: '插件',
      mcp: 'MCP 服务器',
      tool: '内置工具',
      mode: '模式',
      'sub-agent': '智能体',
      context: '上下文',
      file: '文件',
    },
    badge: {
      skill: '技能',
      plugin: '插件',
      mcp: 'MCP',
      tool: '工具',
      mode: '模式',
      'sub-agent': '顾问',
      context: '上下文',
      file: '文件',
    },
  },
  en: {
    noResults: 'No results',
    group: {
      skill: 'Skills',
      plugin: 'Plugins',
      mcp: 'MCP servers',
      tool: 'Built-in tools',
      mode: 'Modes',
      'sub-agent': 'Agents',
      context: 'Context',
      file: 'Files',
    },
    badge: {
      skill: 'Skill',
      plugin: 'Plugin',
      mcp: 'MCP',
      tool: 'Tool',
      mode: 'Mode',
      'sub-agent': 'Adviser',
      context: 'Context',
      file: 'File',
    },
  },
} satisfies Record<
  string,
  { noResults: string; group: Record<MentionSource, string>; badge: Record<MentionSource, string> }
>;

function normalizeSource(category: MentionCategory): MentionSource {
  return category === 'mcp-tool' ? 'mcp' : category;
}

const SOURCE_ICON = {
  skill: Sparkles,
  plugin: Blocks,
  mcp: Plug,
  tool: Wrench,
  mode: Zap,
  'sub-agent': Bot,
  context: ListTree,
  file: FileText,
} satisfies Record<MentionSource, typeof FileText>;

export function MentionDropdown({
  visible,
  items,
  selectedIndex,
  language,
  onSelect,
  onClose,
  anchorRect,
  anchorRef,
}: MentionDropdownProps) {
  const t = COPY[language === 'zh' ? 'zh' : 'en'];
  useBrowserViewOcclusion(visible && items.length > 0);

  useEscapeDismissLayer({
    enabled: visible,
    onDismiss: onClose,
    priority: 80,
  });

  let lastSource: MentionSource | null = null;

  return (
    <ComposerSuggestionPopup
      visible={visible && items.length > 0}
      kind="mention"
      anchorRef={anchorRef}
      anchorRect={anchorRect}
    >
      {items.map((item, index) => {
        const source = normalizeSource(item.category);
        const Icon = item.icon ?? SOURCE_ICON[source];
        const showGroup = source !== lastSource;
        lastSource = source;
        const isSelected = index === selectedIndex;

        return (
          <div key={item.id}>
            {showGroup && (
              <div className="px-2 pt-1.5 pb-0.5 text-[10px] font-medium uppercase tracking-wider text-text-500">
                {t.group[source]}
              </div>
            )}
            <button
              type="button"
              data-mention-selected={isSelected ? 'true' : undefined}
              data-mention-source={source}
              className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                isSelected
                  ? 'bg-accent/10 text-accent'
                  : 'text-text-300 hover:bg-control-hover hover:text-text-100'
              }`}
              onClick={() => onSelect(item)}
            >
              {item.iconSeed && source === 'sub-agent' ? (
                <CodexSessionIcon seed={item.iconSeed} className="size-4 shrink-0" aria-hidden />
              ) : (
                <Icon size={16} className="shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{item.label}</div>
                {item.description && (
                  <div className="truncate text-[10px] text-text-500">{item.description}</div>
                )}
              </div>
              <span
                className={`shrink-0 rounded-full border px-1.5 py-px text-[9px] uppercase tracking-wide ${
                  isSelected
                    ? 'border-accent/30 text-accent'
                    : 'border-transparent bg-control text-text-500'
                }`}
              >
                {t.badge[source]}
              </span>
            </button>
          </div>
        );
      })}
    </ComposerSuggestionPopup>
  );
}

export function useMentionState(input: string, caretPos: number) {
  const [isMentionActive, setIsMentionActive] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionStart, setMentionStart] = useState(-1);

  useEffect(() => {
    const textBeforeCaret = input.slice(0, caretPos);
    const atMatch = textBeforeCaret.match(/@([\p{L}\p{N}\p{M}_]*)$/u);

    if (atMatch) {
      const query = atMatch[1];
      const start = caretPos - query.length - 1;
      setIsMentionActive(true);
      setMentionQuery(query);
      setMentionStart(start);
    } else {
      setIsMentionActive(false);
      setMentionQuery('');
      setMentionStart(-1);
    }
  }, [input, caretPos]);

  return { isMentionActive, mentionQuery, mentionStart };
}
