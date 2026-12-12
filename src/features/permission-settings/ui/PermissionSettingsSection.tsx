import { Check, ChevronDown, Lock, Rocket, ShieldCheck, Zap, type LucideIcon } from 'lucide-react';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import type { RunMode } from '../../../types';
import { useAppStore } from '../../../stores/useAppStore';
import {
  Modal,
  Button,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
  Toggle,
} from '../../../shared/ui';

interface RunModeLabel {
  value: RunMode;
  title: string;
  icon: LucideIcon;
  description: string;
  warning?: boolean;
  riskLabel?: string;
}
const runModeLabels: { en: RunModeLabel[]; zh: RunModeLabel[] } = {
  en: [
    {
      value: 'strict',
      title: 'Strict',
      icon: Lock,
      description: 'Requires approval for every terminal command and file write.',
    },
    {
      value: 'standard',
      title: 'Balanced',
      icon: ShieldCheck,
      description:
        'Automatically allows read-only and routine workspace actions. Risky actions and access outside the workspace require approval.',
      riskLabel: 'Recommended',
    },
    {
      value: 'free',
      title: 'Trusted',
      icon: Zap,
      description:
        'Automatically allows routine actions and access across directories. Irreversible high-risk actions remain blocked.',
      warning: true,
    },
  ],
  zh: [
    {
      value: 'strict',
      title: '严格审批',
      icon: Lock,
      description: '所有终端命令和文件写入均需审批。',
    },
    {
      value: 'standard',
      title: '智能平衡',
      icon: ShieldCheck,
      description: '只读和工作区内常规操作自动执行；高风险操作及工作区外访问需要审批。',
      riskLabel: '推荐',
    },
    {
      value: 'free',
      title: '信任模式',
      icon: Zap,
      description: '常规操作和跨目录访问自动执行，仍拦截不可逆的高风险操作。',
      warning: true,
    },
  ],
};
interface PermissionSettingsSectionProps {
  settings: { runMode: RunMode; language: string; allowFullAutoMode?: boolean };
  t: Record<string, string>;
  children?: ReactNode | ((bindings: { onSavingChange: (saving: boolean) => void }) => ReactNode);
}

export function PermissionSettingsSection({ settings, children }: PermissionSettingsSectionProps) {
  const setRunMode = useAppStore((s) => s.setRunMode);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const locale = settings.language === 'zh' ? 'zh' : 'en';
  const copy =
    locale === 'zh'
      ? {
          title: '新对话默认安全策略',
          description: '仅作为新建对话的默认策略，现有对话不受影响。每个对话可独立调整。',
          allowFullAuto: 'Turbo · 全自动模式',
          fullAutoRisk:
            '开启后可在对话中选择全自动模式，所有操作将不再请求审批或拦截高风险操作。关闭只隐藏入口，现有对话保留原策略。',
          applying: '正在保存新对话默认策略…',
          failed: '保存新对话默认策略失败。',
          advanced: '高级安全规则',
        }
      : {
          title: 'Default security policy for new conversations',
          description:
            'Applies only to new conversations. Existing conversations keep their own policy.',
          allowFullAuto: 'Turbo Mode',
          fullAutoRisk:
            'Makes Full Auto selectable in conversations. All actions run without approval prompts or high-risk interception. Turning this off hides the option; existing conversations keep their policy.',
          applying: 'Saving the default policy for new conversations…',
          failed: 'Unable to save the default policy for new conversations.',
          advanced: 'Advanced safety rules',
        };
  const defaultRunMode = settings.runMode === 'full-auto' ? 'free' : settings.runMode;
  const [confirmFullAuto, setConfirmFullAuto] = useState(false);
  const [applying, setApplying] = useState(false);
  const pending = useRef(false);
  const advancedSavingRef = useRef(false);
  const [advancedSaving, setAdvancedSaving] = useState(false);
  const onAdvancedSavingChange = useCallback((saving: boolean) => {
    advancedSavingRef.current = saving;
    setAdvancedSaving(saving);
  }, []);
  const [error, setError] = useState('');
  const handleSelect = async (mode: RunMode) => {
    if (pending.current || advancedSavingRef.current || mode === 'full-auto') return;
    pending.current = true;
    setApplying(true);
    setError('');
    try {
      // This is a default for future conversations. Writing the native global
      // safety config here would also change older sessions without an override.
      const result = await setRunMode(mode);
      if (!result.ok) throw new Error(result.error);
    } catch (cause) {
      setError(`${copy.failed} ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      pending.current = false;
      setApplying(false);
    }
  };

  return (
    <div data-settings-view-registry="permissions">
      <Modal
        isOpen={confirmFullAuto}
        onClose={() => setConfirmFullAuto(false)}
        title={locale === 'zh' ? '启用全自动模式？' : 'Enable Full Auto?'}
        size="dialog"
      >
        <div className="p-5">
          <p className="text-sm text-text-200">
            {locale === 'zh'
              ? '允许选择全自动模式后，所有操作将不再请求审批或拦截高风险操作。请仅在可信环境中使用。现有对话保留各自策略。'
              : 'Full Auto runs all actions without approval prompts or high-risk interception. Use it only in a trusted environment. Existing conversations keep their own policy.'}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setConfirmFullAuto(false)}>
              {locale === 'zh' ? '取消' : 'Cancel'}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                updateSettings({ allowFullAutoMode: true });
                setConfirmFullAuto(false);
              }}
            >
              {locale === 'zh' ? '启用全自动模式' : 'Enable Full Auto'}
            </Button>
          </div>
        </div>
      </Modal>
      <SettingsSection className="gap-[var(--settings-section-gap)]">
        <SettingsCard>
          <div role="group" aria-label={copy.title}>
            <SettingsRow
              size="compact"
              icon={<ShieldCheck className="icon-sm" aria-hidden="true" />}
              title={copy.title}
              description={copy.description}
            >
              {null}
            </SettingsRow>
            <SettingsRowStack>
              {runModeLabels[locale].map((item) => {
                const Icon = item.icon;
                const isActive = defaultRunMode === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    data-settings-row="default"
                    aria-pressed={isActive}
                    onClick={() => void handleSelect(item.value)}
                    disabled={applying || advancedSaving}
                    className={`relative flex w-full items-start gap-3 px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/20 disabled:cursor-wait disabled:opacity-60 ${isActive ? (item.warning ? 'bg-warning/10' : 'bg-accent/10') : 'hover:bg-control-hover'}`}
                  >
                    <span
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ${isActive ? (item.warning ? 'border-warning bg-warning/20 text-warning' : 'border-accent bg-accent/20 text-accent') : 'border-border bg-control text-text-400'}`}
                    >
                      <Icon size={15} aria-hidden="true" />
                    </span>
                    <span>
                      <span className="block text-sm font-medium text-text-100">
                        {item.title}
                        {item.riskLabel && (
                          <span
                            data-run-mode-risk={item.warning || undefined}
                            className={`ml-1.5 rounded px-1.5 py-0.5 text-[11px] ${item.warning ? 'bg-warning/15 text-warning' : 'bg-control text-text-400'}`}
                          >
                            {item.riskLabel}
                          </span>
                        )}
                      </span>
                      <span className="mt-1 block text-xs leading-5 text-text-400">
                        {item.description}
                      </span>
                    </span>
                    {isActive && (
                      <Check size={15} className="ml-auto shrink-0" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
              <SettingsRow
                className="max-sm:flex-row max-sm:items-center"
                icon={<Rocket className="icon-sm" aria-hidden="true" />}
                title={copy.allowFullAuto}
                description={copy.fullAutoRisk}
              >
                <Toggle
                  checked={settings.allowFullAutoMode === true}
                  aria-label={copy.allowFullAuto}
                  onChange={(enabled) => {
                    if (enabled) setConfirmFullAuto(true);
                    else updateSettings({ allowFullAutoMode: false });
                  }}
                />
              </SettingsRow>
            </SettingsRowStack>
            {applying && (
              <div data-run-mode-pending aria-live="polite">
                <SettingsStateRow state="loading" title={copy.applying} />
              </div>
            )}
            {error && (
              <div data-run-mode-error aria-live="assertive">
                <SettingsStateRow state="error" title={error} />
              </div>
            )}
          </div>
        </SettingsCard>
        <SettingsCard>
          <details data-advanced-safety-rules className="group">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-text-100 select-none [&::-webkit-details-marker]:hidden">
              <span>{copy.advanced}</span>
              <ChevronDown
                size={15}
                className="shrink-0 text-text-400 transition-transform duration-150 group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <fieldset
              disabled={applying}
              className="flex min-w-0 flex-col gap-[var(--settings-section-gap)] border-0 border-t border-border-subtle px-4 py-4"
            >
              {typeof children === 'function'
                ? children({ onSavingChange: onAdvancedSavingChange })
                : children}
            </fieldset>
          </details>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}

export async function saveEvaluatorModel(
  setter: ((modelId: string) => Promise<{ ok: boolean }>) | undefined,
  modelId: string
): Promise<{ ok: boolean; error?: string }> {
  if (!setter) return { ok: false, error: 'Evaluator settings are unavailable.' };
  try {
    const result = await setter(modelId.trim());
    return result.ok ? { ok: true } : { ok: false, error: 'The evaluator model was not saved.' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
