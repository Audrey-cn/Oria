import type { ReactNode } from 'react';
import { useAppStore } from '../../../stores/useAppStore';
import { OriaNoticeStrip } from '../../../shared/ui/OriaNoticeStrip';
import './onboarding-coachmark.css';
export { FeatureFirstUseHint, type FeatureHintId } from '../../../shared/ui/FeatureFirstUseHint';

export function FirstUseHint({
  children,
  onDismiss,
  dismissLabel,
}: {
  children: ReactNode;
  onDismiss: () => void;
  dismissLabel: string;
}) {
  return (
    <OriaNoticeStrip
      tone="info"
      role="status"
      className="onboarding-coachmark"
      onDismiss={onDismiss}
      dismissLabel={dismissLabel}
    >
      <p className="m-0">{children}</p>
    </OriaNoticeStrip>
  );
}

export function OnboardingCoachmark({ language }: { language?: string }) {
  const dismissed = useAppStore((s) => s.settings.onboardingCoachmarkDismissed !== false);
  const updateSettings = useAppStore((s) => s.updateSettings);
  if (dismissed) return null;
  const zh = language === 'zh';
  return (
    <div data-onboarding-coachmark>
      <FirstUseHint
        dismissLabel={zh ? '知道了' : 'Got it'}
        onDismiss={() => updateSettings({ onboardingCoachmarkDismissed: true })}
      >
        {zh
          ? '直接输入任务即可开始：写代码、查网页、跑命令都在这里完成。右侧可随时打开文件与内置浏览器，设置里可切换任意模型。'
          : 'Type any task to begin — code edits, web research, and terminal commands all run here. Open files or the built-in browser on the right, and connect any model in Settings.'}
      </FirstUseHint>
    </div>
  );
}
