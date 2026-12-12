import type { ReactNode } from 'react';
import { tLang } from '../../../shared/i18n';
import {
  SettingsCard,
  SettingsField as Field,
  SettingsRowStack,
  Switch,
  Toggle,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';
import { ChatSettingsSection } from './ChatSettingsSection';
import { SkillCreationSettingsSection } from './SkillCreationSettingsSection';
import { useKeepAwake } from './useWindowChromePrefs';

export { AppearanceSettingsSection } from './AppearanceSettingsSection';

export interface PersonalSettingsSectionProps {
  settings: AppSettings;
  labels: Record<string, string>;
  onUpdate: (updates: Partial<AppSettings>) => void;
  onActionError: (message: string) => void;
  onChatDirtyChange?: (dirty: boolean) => void;
  /** 常规页通知区（Codex 26.818 把通知行并入常规页；NC 通知历史卡随迁）。 */
  notificationsContent?: ReactNode;
}

export function GeneralSettingsSection({
  settings,
  labels: t,
  onUpdate,
  onChatDirtyChange,
  notificationsContent,
}: PersonalSettingsSectionProps) {
  return (
    <div data-settings-view="general" data-settings-anchor="general">
      <div className="flex flex-col gap-[var(--settings-section-gap)]">
        {notificationsContent}
        <div
          data-settings-more-preferences
          className="flex flex-col gap-[var(--settings-section-gap)]"
        >
          <MorePreferencesSettingsSection settings={settings} labels={t} onUpdate={onUpdate} />
          <div data-settings-row-id="general.chat-behavior">
            <ChatSettingsSection
              language={settings.language}
              title={t.chatBehavior ?? (settings.language === 'zh' ? '聊天行为' : 'Chat behavior')}
              onDirtyChange={onChatDirtyChange}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function MorePreferencesSettingsSection({
  settings,
  labels,
  onUpdate,
}: Pick<PersonalSettingsSectionProps, 'settings' | 'labels' | 'onUpdate'>) {
  const keepAwake = useKeepAwake();
  return (
    <SettingsCard>
      <SettingsRowStack>
        <Field
          title={
            settings.language === 'zh'
              ? '关闭主窗口时后台常驻'
              : 'Keep running in background on close'
          }
          description={labels.windowCloseDescription}
          layout="horizontal"
          rowId="general.window-close"
        >
          <Switch
            checked={(settings.windowCloseBehavior ?? 'keep_daemon') === 'keep_daemon'}
            onChange={(checked) =>
              onUpdate({
                windowCloseBehavior: checked ? 'keep_daemon' : 'quit_with_window',
              })
            }
          />
        </Field>
        <Field
          title={labels.closeToCompanion}
          description={labels.closeToCompanionDescription}
          layout="horizontal"
          rowId="general.close-to-companion"
        >
          <Switch
            checked={settings.closeToCompanion === true}
            onChange={(checked) =>
              onUpdate({
                closeToCompanion: checked,
                ...(checked && { windowCloseBehavior: 'keep_daemon' as const }),
              })
            }
          />
        </Field>
        <Field
          title={settings.language === 'zh' ? 'Tab 智能改写' : 'Tab smart rewrite'}
          description={
            settings.language === 'zh'
              ? '按 Tab 调用大模型润色或补全输入（优先使用辅助模型，未配置时复用主模型，会产生少量 Token 消耗）'
              : 'Press Tab to polish or complete your prompt with an LLM (uses auxiliary model when configured, otherwise your main model; consumes a small amount of tokens).'
          }
          rowId="composer.tab-rewrite"
        >
          <Toggle
            checked={settings.composerTabRewriteEnabled === true}
            onChange={(checked) => onUpdate({ composerTabRewriteEnabled: checked })}
          />
        </Field>
        {keepAwake.available ? (
          <Field
            title={tLang(settings.language, 'settings.interface.keepAwakeTitle')}
            description={tLang(settings.language, 'settings.interface.keepAwakeDesc')}
            rowId="appearance.keep-awake"
          >
            <Toggle
              checked={keepAwake.value}
              onChange={(checked) => keepAwake.setKeepAwake(checked)}
            />
          </Field>
        ) : null}
        <SkillCreationSettingsSection settings={settings} labels={labels} onUpdate={onUpdate} />
      </SettingsRowStack>
    </SettingsCard>
  );
}
