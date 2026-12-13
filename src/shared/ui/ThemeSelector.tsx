import { Moon, Sun, Monitor } from 'lucide-react';
import type { AppSettings } from '../types/app-settings';

const themes: Array<{
  mode: AppSettings['theme'];
  icon: typeof Moon;
  label: Record<string, string>;
}> = [
  { mode: 'dark', icon: Moon, label: { zh: '深色', en: 'Dark' } },
  { mode: 'light', icon: Sun, label: { zh: '浅色', en: 'Light' } },
  { mode: 'auto', icon: Monitor, label: { zh: '跟随系统', en: 'System' } },
];

interface ThemeSelectorProps {
  language: AppSettings['language'];
  value: AppSettings['theme'];
  onChange: (theme: AppSettings['theme']) => void;
  compact?: boolean;
}

export function ThemeSelector({ language, value, onChange, compact = false }: ThemeSelectorProps) {
  return (
    <div
      role="group"
      aria-label={language === 'zh' ? '主题' : 'Theme'}
      className={`inline-flex w-full items-stretch rounded-full border border-[var(--oria-border-subtle)] bg-control p-0.5 shadow-[inset_0_1px_2px_rgb(0_0_0_/_0.06)] ${compact ? 'h-8 text-xs' : 'h-9 text-sm'}`}
      data-theme-selector
      data-theme-selector-compact={compact ? 'true' : undefined}
    >
      {themes.map(({ mode, icon: Icon, label }) => (
        <button
          key={mode}
          type="button"
          onClick={() => onChange(mode)}
          className={`relative inline-flex min-w-0 items-center justify-center gap-1 rounded-full px-1.5 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/15 motion-reduce:transition-none ${
            compact ? 'flex-1' : 'flex-[1_0_auto]'
          } ${
            value === mode
              ? 'bg-[light-dark(#fff,rgb(255_255_255_/_0.11))] font-medium text-text-100 shadow-[var(--oria-card-top-sheen),0_1px_2px_rgb(0_0_0_/_0.12)]'
              : 'bg-transparent text-text-400 hover:text-text-200'
          }`}
          title={compact ? undefined : label[language === 'zh' ? 'zh' : 'en']}
          aria-pressed={value === mode}
          data-theme-option={mode}
        >
          <Icon size={compact ? 11 : 12} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{label[language === 'zh' ? 'zh' : 'en']}</span>
        </button>
      ))}
    </div>
  );
}
