import { useId, useState, lazy, Suspense } from 'react';
import { Camera } from 'lucide-react';
import { tLang } from '../../../shared/i18n';
import { resolveAppearanceAccentPreset } from '../../../shared/settings-schema';
import {
  LocalAvatar,
  SegmentedControl,
  SettingsCard,
  SettingsField as Field,
  SettingsRowStack,
  SettingsSection,
  Switch,
  Toggle,
} from '../../../shared/ui';
import { ThemeSelector } from '../../../shared/ui/ThemeSelector';
import type { AppSettings } from '../../../types';
import { getProfileAvatarCaption } from './AvatarPickerModal';
import type { PersonalSettingsSectionProps } from './PersonalSettingsSections';
import { matchUiScalePreset, UI_SCALE_OPTIONS, useZoomPercent } from './useZoomPercent';
import { useTranslucency } from './useWindowChromePrefs';

const AvatarPickerModal = lazy(() =>
  import('./AvatarPickerModal').then((m) => ({ default: m.AvatarPickerModal }))
);

const ACCENT_OPTIONS: Array<{
  value: NonNullable<AppSettings['appearanceAccentPreset']>;
  label: Record<'zh' | 'en', string>;
}> = [
  { value: 'graphite', label: { zh: '月岩银', en: 'Lunar Silver' } },
  { value: 'ocean', label: { zh: '静海蓝', en: 'Quiet Sea Blue' } },
  { value: 'teal', label: { zh: '烟岚青', en: 'Mist Sage' } },
  { value: 'amber', label: { zh: '星曜玫瑰', en: 'Stellar Rose' } },
  { value: 'violet', label: { zh: '暮光紫', en: 'Twilight Lavender' } },
];

const BRAND_THEMES = [
  { value: 'obsidian', label: 'brandThemeObsidian' },
  { value: 'lunar', label: 'brandThemeLunar' },
  { value: 'atelier', label: 'brandThemeAtelier' },
] as const;

export function AppearanceSettingsSection({
  settings,
  labels: t,
  onUpdate,
  onActionError,
}: PersonalSettingsSectionProps) {
  const [isAvatarEditorOpen, setIsAvatarEditorOpen] = useState(false);
  const zh = settings.language === 'zh';
  const accentPreset = resolveAppearanceAccentPreset(settings);

  const applicationTitle = settings.language === 'zh' ? '应用' : 'Application';
  const profileId = useId();
  const avatarPickerId = `${profileId}-avatar-picker`;
  const changeAvatarLabel =
    t.avatarEditorOpen ?? (settings.language === 'zh' ? '更换头像' : 'Change avatar');
  const avatarCaption = getProfileAvatarCaption(settings.userAvatar, settings.language);
  const uiScale = useZoomPercent();
  const translucency = useTranslucency();

  return (
    <div data-settings-view="appearance" data-settings-anchor="appearance">
      <div className="flex flex-col gap-[var(--settings-section-gap)]">
        <SettingsSection title={t.application ?? applicationTitle}>
          <SettingsCard>
            <SettingsRowStack>
              <div
                className="profile-identity-card"
                data-settings-anchor="account"
                data-settings-row="default"
                data-settings-row-id="appearance.display-name"
              >
                <button
                  type="button"
                  data-settings-row-id="appearance.avatar"
                  aria-label={changeAvatarLabel}
                  aria-haspopup="dialog"
                  aria-expanded={isAvatarEditorOpen}
                  aria-controls={isAvatarEditorOpen ? avatarPickerId : undefined}
                  title={changeAvatarLabel}
                  onClick={() => setIsAvatarEditorOpen(true)}
                  className="profile-identity-avatar"
                >
                  <LocalAvatar
                    value={settings.userAvatar}
                    displayName={settings.userName}
                    alt={settings.userName || changeAvatarLabel}
                    className="h-14 w-14"
                  />
                  <span className="profile-identity-camera" aria-hidden="true">
                    <Camera size={12} />
                  </span>
                </button>
                <div className="profile-identity-fields">
                  <label htmlFor={`${profileId}-name`}>
                    {t.displayName ?? (settings.language === 'zh' ? '显示名称' : 'Display name')}
                  </label>
                  <input
                    id={`${profileId}-name`}
                    value={settings.userName}
                    onChange={(event) => onUpdate({ userName: event.target.value })}
                    aria-describedby={`${profileId}-avatar-caption`}
                    autoComplete="nickname"
                  />
                  <p id={`${profileId}-avatar-caption`} className="profile-identity-caption">
                    {avatarCaption}
                  </p>
                </div>
              </div>
              <Field
                title={zh ? '使用英文界面 (English UI)' : 'Use English interface'}
                description={
                  zh
                    ? '关闭使用简体中文，开启切换为英文（重启后生效）'
                    : 'Off for Simplified Chinese, on for English (takes effect after restart)'
                }
                layout="horizontal"
                rowId="appearance.language"
              >
                <Switch
                  checked={settings.language === 'en'}
                  onChange={(checked) => onUpdate({ language: checked ? 'en' : 'zh' })}
                />
              </Field>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>
        {isAvatarEditorOpen ? (
          <div id={avatarPickerId}>
            <Suspense fallback={null}>
              <AvatarPickerModal
                value={settings.userAvatar}
                displayName={settings.userName}
                language={settings.language === 'zh' ? 'zh' : 'en'}
                labels={t}
                onChange={(userAvatar) => onUpdate({ userAvatar })}
                onClose={() => setIsAvatarEditorOpen(false)}
                onActionError={onActionError}
              />
            </Suspense>
          </div>
        ) : null}
        <SettingsSection>
          <SettingsCard>
            <SettingsRowStack>
              <Field title={t.theme} description={t.themeDesc} rowId="appearance.theme">
                <ThemeSelector
                  language={settings.language}
                  value={settings.theme}
                  onChange={(theme) => onUpdate({ theme })}
                />
              </Field>
              <Field title={t.brandTheme} layout="stack" rowId="appearance.brand-theme">
                {({ id, ...a11y }) => (
                  <div id={id} {...a11y} role="radiogroup" className="grid grid-cols-3 gap-2">
                    {BRAND_THEMES.map(({ value, label }) => (
                      <label key={value} className="relative min-w-0 cursor-pointer">
                        <input
                          className="sr-only"
                          type="radio"
                          name={id}
                          value={value}
                          checked={(settings.brandTheme ?? 'obsidian') === value}
                          onChange={() => onUpdate({ brandTheme: value })}
                        />
                        <span className="brand-theme-option">
                          <span
                            aria-hidden="true"
                            className="brand-theme-preview"
                            data-brand-theme-preview={value}
                          >
                            <span />
                            <span />
                            <span />
                            <span />
                          </span>
                          <span>{t[label]}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </Field>
              <Field
                title={zh ? '光学晶石质感' : 'Crystalline glass'}
                description={
                  zh
                    ? '关闭时为雾面，开启后边栏、工具栏和浮层呈现轻微磨砂玻璃质感与品牌色边缘微光。'
                    : 'Off for matte, on for subtle frosted glass and a brand-colored edge sheen on sidebars, toolbars, and overlays.'
                }
                layout="horizontal"
                rowId="appearance.surface-material"
              >
                <Switch
                  checked={settings.surfaceMaterial === 'crystalline'}
                  onChange={(checked) =>
                    onUpdate({ surfaceMaterial: checked ? 'crystalline' : 'matte' })
                  }
                />
              </Field>
              <Field
                title={settings.language === 'zh' ? '强调色' : 'Accent color'}
                description={
                  settings.language === 'zh'
                    ? '用于高亮和选中状态'
                    : 'Color for highlights and selected states'
                }
                rowId="appearance.accent-color"
              >
                <div
                  className="flex w-full items-center justify-end gap-2.5"
                  role="radiogroup"
                  aria-label={settings.language === 'zh' ? '强调色' : 'Accent color'}
                  data-accent-picker
                >
                  {ACCENT_OPTIONS.map(({ value, label }) => {
                    const selected = accentPreset === value;
                    const name = label[settings.language === 'zh' ? 'zh' : 'en'];
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={name}
                        title={name}
                        data-accent-option={value}
                        onClick={() => onUpdate({ appearanceAccentPreset: value })}
                        className={`h-5 w-5 shrink-0 cursor-pointer rounded-full border border-border bg-[var(--oria-accent)] transition-transform ${
                          selected
                            ? 'ring-2 ring-accent ring-offset-2 ring-offset-transparent'
                            : 'hover:scale-110'
                        }`}
                      />
                    );
                  })}
                </div>
              </Field>
              <Field
                title={zh ? '高对比度文字' : 'High-contrast text'}
                layout="horizontal"
                rowId="appearance.text-contrast"
              >
                <Switch
                  checked={settings.textContrast !== 'soft'}
                  onChange={(checked) => onUpdate({ textContrast: checked ? 'high' : 'soft' })}
                />
              </Field>
              {translucency.available ? (
                <Field
                  title={tLang(settings.language, 'settings.appearance.translucencyTitle')}
                  description={tLang(settings.language, 'settings.appearance.translucencyDesc')}
                  rowId="appearance.translucency"
                >
                  <div className="flex w-full items-center justify-end gap-3">
                    <input
                      aria-label={tLang(settings.language, 'settings.appearance.translucencyTitle')}
                      className="h-1 w-40 cursor-pointer appearance-none rounded-full bg-control accent-accent"
                      max={100}
                      min={0}
                      onChange={(event) => translucency.setTranslucency(Number(event.target.value))}
                      step={5}
                      type="range"
                      value={translucency.value}
                    />
                    <span className="w-9 shrink-0 text-right text-xs tabular-nums text-text-400">
                      {translucency.value}%
                    </span>
                  </div>
                </Field>
              ) : null}
              {uiScale.available ? (
                <Field
                  title={tLang(settings.language, 'settings.appearance.uiScaleTitle')}
                  description={tLang(settings.language, 'settings.appearance.uiScaleDesc', {
                    percent: String(uiScale.percent),
                  })}
                  rowId="appearance.ui-scale"
                >
                  <SegmentedControl
                    options={UI_SCALE_OPTIONS}
                    value={matchUiScalePreset(uiScale.percent) ?? ''}
                    onChange={(value) => uiScale.setPercent(Number(value))}
                  />
                </Field>
              ) : null}
              <Field
                title={t.reduceMotion}
                description={t.reduceMotionDesc}
                rowId="appearance.reduce-motion"
              >
                <Toggle
                  checked={settings.reduceMotion}
                  onChange={(checked) => onUpdate({ reduceMotion: checked })}
                />
              </Field>
              <Field
                title={t.showLineNumbers}
                description={t.showLineNumbersDesc}
                rowId="appearance.show-line-numbers"
              >
                <Toggle
                  checked={settings.showLineNumbers}
                  onChange={(checked) => onUpdate({ showLineNumbers: checked })}
                />
              </Field>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>
      </div>
    </div>
  );
}
