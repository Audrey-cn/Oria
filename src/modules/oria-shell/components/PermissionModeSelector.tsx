import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { useEffect, useRef, useState } from 'react';
import { ChevronUp, ShieldCheck } from 'lucide-react';

import type { AppSettings } from '../../../types';
import type { OriaCorePermissionModeIdView, OriaCorePermissionModeStateView } from '../model/types';
import { FullAccessConfirmDialog } from './FullAccessConfirmDialog';

// 镜像自 Codex v26.818.41509 · 文案逐字转录（zh: zh-CN-BQr_ouOR.js / en: app-initial-DwVrCWuo.js defaultMessage）
// permissionsDropdown 权限选择器镜像（C1-3）：菜单标题/档位标签/描述/触发提示/加载标签转录；
// 标题按桌面端变体 chatgptDesktop 取形、按镜像契约 §6.3 去品牌（ChatGPT → 语义本地化）。
// 档位映射表（Hermes ↔ Codex，度有差异，见验收记录）：
//   Hermes default（风险操作前询问）    ↔ Codex default（编辑外部文件/联网始终询问）
//   Hermes accept_edits（安全编辑放行） ↔ Codex guardianApproval（仅检测到的风险操作询问）
//   Hermes dont_ask（不询问）           ↔ Codex fullAccess（完全访问）
// Codex custom/managed/serverDefault/disabledBy*/unavailableForCloudWork 在 Oria 无对应域 → 待开发。
interface PermissionModeSelectorProps {
  state: OriaCorePermissionModeStateView | null;
  pending: boolean;
  language: AppSettings['language'];
  disabled: boolean;
  iconOnly?: boolean;
  menuAlign?: 'left' | 'right';
  allowFullAutoMode?: boolean;
  onRetry?(): Promise<boolean>;
  onSelect(
    modeId: OriaCorePermissionModeIdView,
    executionPolicy?: NonNullable<OriaCorePermissionModeStateView['executionPolicy']>
  ): Promise<boolean> | boolean;
}

const COPY = {
  zh: {
    // permissionsDropdown.title.chatgptDesktop（应如何批准 ChatGPT 操作？）去品牌
    title: '应如何批准操作？',
    learnMore: '了解更多',
    triggerTooltip: '更改权限',
    loadingLabel: '权限',
    unavailable: '权限不可用',
    retry: '重新读取权限模式',
    fullAuto: '全自动模式',
    fullAutoDescription: '所有操作自动执行，不请求审批或拦截高风险操作',
  },
  en: {
    title: 'How should actions be approved?',
    learnMore: 'Learn more',
    triggerTooltip: 'Change permissions',
    loadingLabel: 'Permissions',
    unavailable: 'Access unavailable',
    retry: 'Retry loading permissions',
    fullAuto: 'Full Auto',
    fullAutoDescription: 'Run all actions without approval prompts or high-risk interception',
  },
} as const;

// Codex 档位 → Oria Core 模式逐字转录（档位映射见上注释）。
// option = 菜单项标签（default 用 approvalOptionLabel、其余用 optionLabel）；
// trigger = 触发按钮标签（default/fullAccess 用 shortLabel、guardianApproval 用 triggerLabel）。
const TIER_COPY = {
  zh: {
    default: {
      option: '请求批准',
      trigger: '请求批准',
      description: '编辑外部文件和使用互联网时始终询问',
    },
    accept_edits: {
      option: '帮我批准',
      trigger: '帮我批准',
      description: '仅对检测到的风险操作请求批准',
    },
    dont_ask: {
      option: '完全访问权限',
      trigger: '完全访问',
      description: '可不受限制地访问互联网和你电脑上的任何文件',
    },
  },
  en: {
    default: {
      option: 'Ask for approval',
      trigger: 'Ask for approval',
      description: 'Always ask to edit external files and use the internet',
    },
    accept_edits: {
      option: 'Approve for me',
      trigger: 'Approve for me',
      description: 'Only ask for actions detected as potentially unsafe',
    },
    dont_ask: {
      option: 'Full access',
      trigger: 'Full access',
      description: 'Unrestricted access to the internet and any file on your computer',
    },
  },
} satisfies Record<
  'en' | 'zh',
  Record<OriaCorePermissionModeIdView, { option: string; trigger: string; description: string }>
>;

export function languageKey(language: AppSettings['language']): 'en' | 'zh' {
  return language === 'zh' ? 'zh' : 'en';
}

export function tierLabel(
  modeId: OriaCorePermissionModeIdView,
  language: AppSettings['language'],
  slot: 'option' | 'trigger'
): string {
  return TIER_COPY[languageKey(language)][modeId][slot];
}

export function PermissionModeSelector({
  state,
  pending,
  language,
  disabled,
  iconOnly = false,
  menuAlign = 'right',
  allowFullAutoMode = false,
  onSelect,
  onRetry,
}: PermissionModeSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  useBrowserViewOcclusion(isOpen && Boolean(state));
  // C2-1：完全访问切换需确认对话框（Codex agentMode.fullAccessConfirm 镜像）——
  // 菜单点选 fullAccess 档后先确认再真切换（Codex 同语义：return 跳过直切，VR 开对话框）。
  const [pendingPolicy, setPendingPolicy] = useState<'trusted' | 'full-auto' | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // 点击菜单外区域关闭菜单。
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isOpen]);
  const lang = languageKey(language);
  const copy = COPY[lang];
  if (!state) {
    // 加载中显示 loading.shortLabel（权限/Permissions）；加载失败且无状态时显示不可用。
    const loading = pending;
    return (
      <button
        type="button"
        disabled={loading || disabled || !onRetry}
        onClick={() => void onRetry?.()}
        data-oria-core-permission-mode-unavailable={loading ? undefined : true}
        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-text-500"
        title={loading ? copy.loadingLabel : onRetry ? copy.retry : copy.unavailable}
      >
        <ShieldCheck size={14} />
        <span className={iconOnly ? 'sr-only' : undefined}>
          {loading ? copy.loadingLabel : copy.unavailable}
        </span>
      </button>
    );
  }

  const currentMode = state.availableModes.find((mode) => mode.id === state.currentModeId);
  const fullAutoCurrent = state.executionPolicy === 'full-auto';
  const currentLabel = fullAutoCurrent
    ? copy.fullAuto
    : currentMode
      ? TIER_COPY[lang][currentMode.id].trigger
      : copy.loadingLabel;

  return (
    <>
      <div ref={rootRef} className="relative shrink-0" data-oria-core-permission-mode-selector>
        <button
          type="button"
          data-oria-core-permission-mode-trigger
          aria-haspopup="menu"
          aria-expanded={isOpen}
          disabled={disabled || pending}
          title={isOpen ? undefined : iconOnly ? currentLabel : copy.triggerTooltip}
          aria-label={currentLabel}
          className={`inline-flex h-8 max-w-[150px] items-center gap-1.5 rounded-md border border-border-subtle bg-control/60 px-2 text-xs text-text-200 transition-colors hover:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 ${
            disabled || pending ? 'cursor-not-allowed opacity-60' : ''
          }`}
          onClick={() => setIsOpen((value) => !value)}
        >
          <ShieldCheck size={14} />
          <span className={iconOnly ? 'sr-only' : 'truncate'}>{currentLabel}</span>
          {!iconOnly && (
            <ChevronUp size={13} className={isOpen ? 'opacity-80' : 'rotate-180 opacity-60'} />
          )}
        </button>

        {isOpen ? (
          <div
            role="menu"
            aria-label={copy.title}
            className={`absolute bottom-full ${menuAlign === 'left' ? 'left-0' : 'right-0'} z-popover mb-2 w-64 rounded-[10px] border border-border-subtle surface-floating p-1.5 shadow-popover`}
          >
            <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-text-300">{copy.title}</div>
            {state.availableModes.map((mode) => {
              const localized = TIER_COPY[lang][mode.id];
              const isSelected = !fullAutoCurrent && mode.id === state.currentModeId;
              return (
                <button
                  key={mode.id}
                  type="button"
                  role="menuitemradio"
                  data-oria-core-permission-mode={mode.id}
                  aria-checked={isSelected}
                  disabled={disabled || pending || isSelected}
                  className={`flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 ${
                    isSelected
                      ? 'bg-control-active text-text-100'
                      : 'text-text-300 hover:bg-control-hover hover:text-text-100'
                  } ${disabled || pending ? 'cursor-not-allowed opacity-60' : ''}`}
                  onClick={async () => {
                    if (mode.id === 'dont_ask') {
                      // C2-1：完全访问需先确认（Codex 选择 fullAccess 菜单项 → 开确认对话框 → 确认才切换）。
                      setIsOpen(false);
                      setPendingPolicy('trusted');
                      return;
                    }
                    const policy = mode.id === 'default' ? 'strict' : 'balanced';
                    if (await onSelect(mode.id, policy)) setIsOpen(false);
                  }}
                >
                  <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-70" />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium">{localized.option}</span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-text-500">
                      {localized.description}
                    </span>
                  </span>
                </button>
              );
            })}
            {allowFullAutoMode && state.availableModes.some((mode) => mode.id === 'dont_ask') && (
              <button
                type="button"
                role="menuitemradio"
                data-oria-core-permission-mode="full-auto"
                aria-checked={fullAutoCurrent}
                disabled={disabled || pending || fullAutoCurrent}
                className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-warning transition-colors hover:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:opacity-60"
                onClick={() => {
                  setIsOpen(false);
                  setPendingPolicy('full-auto');
                }}
              >
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-70" />
                <span className="min-w-0">
                  <span className="block text-xs font-medium">{copy.fullAuto}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-text-500">
                    {copy.fullAutoDescription}
                  </span>
                </span>
              </button>
            )}
          </div>
        ) : null}
      </div>

      {pendingPolicy && (
        <FullAccessConfirmDialog
          isOpen
          policy={pendingPolicy}
          onClose={() => setPendingPolicy(null)}
          onConfirm={() => onSelect('dont_ask', pendingPolicy)}
          language={language}
        />
      )}
    </>
  );
}
