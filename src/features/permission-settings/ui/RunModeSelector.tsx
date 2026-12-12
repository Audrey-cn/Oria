import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { Check, Lock, Rocket, ShieldCheck, Zap } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Modal } from '../../../shared/ui';
import type { RunMode } from '../../../types';
import { useAppStore } from '../../../stores/useAppStore';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';

const runModeOptions = {
  en: [
    {
      value: 'standard' as const,
      title: 'Balanced',
      icon: ShieldCheck,
      tone: 'accent',
      description:
        'Automatically allows routine workspace actions. Risky actions and outside access require approval.',
    },
    {
      value: 'free' as const,
      title: 'Trusted',
      icon: Zap,
      tone: 'warning',
      description:
        'Automatically allows routine and cross-directory actions; irreversible high-risk actions remain blocked.',
      riskLabel: 'High risk',
    },
    {
      value: 'strict' as const,
      title: 'Strict',
      icon: Lock,
      tone: 'success',
      description: 'Requires approval for every terminal command and file write.',
    },
    {
      value: 'full-auto' as const,
      title: 'Full Auto',
      icon: Rocket,
      tone: 'warning',
      description: 'All actions run without approval or high-risk interception.',
    },
  ],
  zh: [
    {
      value: 'standard' as const,
      title: '智能平衡',
      icon: ShieldCheck,
      tone: 'accent',
      description: '工作区内常规操作自动执行；高风险操作及工作区外访问需要审批。',
    },
    {
      value: 'free' as const,
      title: '信任模式',
      icon: Zap,
      tone: 'warning',
      description: '常规操作和跨目录访问自动执行，仍拦截不可逆的高风险操作。',
      riskLabel: '高风险',
    },
    {
      value: 'strict' as const,
      title: '严格审批',
      icon: Lock,
      tone: 'success',
      description: '所有终端命令和文件写入均需审批。',
    },
    {
      value: 'full-auto' as const,
      title: '全自动模式',
      icon: Rocket,
      tone: 'warning',
      description: '所有操作完全自动执行，不再请求审批或拦截高风险操作。',
    },
  ],
} as const;

const toneMap = {
  accent: {
    badge: 'text-accent hover:text-accent',
    active: 'border-accent bg-accent/10',
    iconBg: 'border-accent bg-accent/20 text-accent',
  },
  warning: {
    badge: 'text-warning hover:text-warning',
    active: 'border-warning bg-warning/10',
    iconBg: 'border-warning bg-warning/20 text-warning',
  },
  success: {
    badge: 'text-success hover:text-success',
    active: 'border-success bg-success/10',
    iconBg: 'border-success bg-success/20 text-success',
  },
} as const;

interface RunModeSelectorProps {
  runMode: RunMode;
  language: string;
  /** Compact mode — icon-only badge for the composer footer. */
  compact?: boolean;
  /** Extra class on the trigger button. */
  className?: string;
}

export function isRunModeStatusVisible(applying: boolean, error: string): boolean {
  return applying || Boolean(error);
}

export function RunModeSelector({
  runMode,
  language,
  compact = false,
  className = '',
}: RunModeSelectorProps) {
  const locale = language === 'zh' ? 'zh' : 'en';
  const options = runModeOptions[locale];
  const current = options.find((o) => o.value === runMode) ?? options[0];
  const tones = toneMap[current.tone as keyof typeof toneMap];

  const [open, setOpen] = useState(false);
  const [confirmFullAuto, setConfirmFullAuto] = useState(false);
  const pending = useRef(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  const setRunMode = useAppStore((s) => s.setRunMode);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handler);
    return () => document.removeEventListener('pointerdown', handler);
  }, [open]);

  useBrowserViewOcclusion(open);
  useEscapeDismissLayer({
    enabled: open,
    onDismiss: () => setOpen(false),
    priority: 80,
  });

  const handleSelect = useCallback(
    async (value: RunMode, confirmed = false) => {
      if (pending.current) return;
      if (value === 'full-auto' && !confirmed) {
        setOpen(false);
        setConfirmFullAuto(true);
        return;
      }
      setConfirmFullAuto(false);
      pending.current = true;
      setApplying(true);
      setError('');
      const api = window.electronAPI?.oriaCore;
      const approval = {
        strict: 'manual',
        standard: 'smart',
        free: 'off',
        'full-auto': 'off',
      } as const;
      const policy = {
        strict: 'strict',
        standard: 'balanced',
        free: 'trusted',
        'full-auto': 'full-auto',
      } as const;
      let previous: {
        approvalsMode: 'manual' | 'smart' | 'off';
        executionPolicy: 'strict' | 'balanced' | 'trusted' | 'full-auto' | null;
      } | null = null;
      let nativeSaved = false;
      try {
        if (!api?.getSafetyConfig || !api.saveSafetyConfig)
          throw new Error('Security policy is unavailable.');
        const native = await api.getSafetyConfig({ profile: null });
        if (native.profile !== null) throw new Error('Safety policy profile did not match.');
        previous = {
          approvalsMode: native.values.approvalsMode ?? 'smart',
          executionPolicy: native.values.executionPolicy ?? null,
        };
        const receipt = await api.saveSafetyConfig({
          profile: null,
          patch: { approvalsMode: approval[value], executionPolicy: policy[value] },
        });
        nativeSaved = true;
        if (
          receipt.ok !== true ||
          receipt.values.approvalsMode !== approval[value] ||
          receipt.values.executionPolicy !== policy[value]
        )
          throw new Error('Safety policy acknowledgement did not match.');
        const result = await setRunMode(value);
        if (!result.ok) throw new Error(result.error);
        setOpen(false);
      } catch (cause) {
        let diagnostic = cause instanceof Error ? cause.message : String(cause);
        if (nativeSaved && previous) {
          try {
            const restored = await api.saveSafetyConfig({ profile: null, patch: previous });
            if (
              restored.ok !== true ||
              restored.values.approvalsMode !== previous.approvalsMode ||
              restored.values.executionPolicy !== previous.executionPolicy
            )
              throw new Error('Safety policy rollback did not match.');
          } catch (rollback) {
            diagnostic += ` Could not restore the previous policy: ${rollback instanceof Error ? rollback.message : String(rollback)}`;
          }
        }
        setError(diagnostic);
      } finally {
        pending.current = false;
        setApplying(false);
      }
    },
    [setRunMode]
  );

  const Icon = current.icon;

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <Modal
        isOpen={confirmFullAuto}
        onClose={() => setConfirmFullAuto(false)}
        title={locale === 'zh' ? '启用全自动模式？' : 'Enable Full Auto?'}
        size="dialog"
      >
        <div className="p-5">
          <p className="text-sm text-text-200">
            {locale === 'zh'
              ? '所有操作将完全不拦截，请确保在安全环境中使用'
              : 'All actions will run without approval prompts. Continue?'}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setConfirmFullAuto(false)}>
              {locale === 'zh' ? '取消' : 'Cancel'}
            </Button>
            <Button variant="danger" onClick={() => void handleSelect('full-auto', true)}>
              {locale === 'zh' ? '启用全自动模式' : 'Enable Full Auto'}
            </Button>
          </div>
        </div>
      </Modal>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={applying}
        aria-label={`Run mode: ${current.title}`}
        title={`Run mode: ${current.title}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-agent-mode-trigger
        className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md text-xs transition-colors hover:bg-control-hover ${
          compact ? 'w-8 justify-center px-0' : 'px-2'
        } ${tones.badge}`}
      >
        <Icon size={13} />
        {!compact && <span className="max-w-[72px] truncate">{current.title}</span>}
      </button>

      {isRunModeStatusVisible(applying, error) && (
        <div aria-live="polite">
          {applying && (
            <p data-run-mode-pending className="px-3 pb-2 text-xs text-text-400">
              {locale === 'zh' ? '正在应用权限模式…' : 'Applying permission mode…'}
            </p>
          )}
          {error && (
            <p data-run-mode-error role="alert" className="px-3 pb-2 text-xs text-danger">
              {error}
            </p>
          )}
        </div>
      )}

      {open && (
        <div
          role="listbox"
          aria-label="Run mode"
          className="absolute bottom-full left-0 z-popover mb-1 w-64 rounded-[10px] border border-border-subtle surface-floating shadow-popover"
        >
          <div className="p-1.5">
            {options.map((opt) => {
              const OptIcon = opt.icon;
              const isActive = runMode === opt.value;
              const t = toneMap[opt.tone as keyof typeof toneMap];
              const riskLabel = 'riskLabel' in opt ? opt.riskLabel : undefined;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  data-agent-mode-option={opt.value}
                  onClick={() => void handleSelect(opt.value)}
                  disabled={applying}
                  className={`group flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors disabled:cursor-wait disabled:opacity-60 ${
                    isActive ? t.active : 'hover:bg-control-hover'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${
                      isActive ? t.iconBg : 'border-border bg-control text-text-400'
                    }`}
                  >
                    <OptIcon size={12} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-text-100">
                      {opt.title}
                      {riskLabel && (
                        <span
                          data-run-mode-risk
                          className="ml-1.5 rounded bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning"
                        >
                          {riskLabel}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block leading-4 text-text-400">{opt.description}</span>
                  </span>
                  {isActive && <Check size={12} className="shrink-0" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
