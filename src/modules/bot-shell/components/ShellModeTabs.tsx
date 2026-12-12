import { Orbit, TerminalSquare } from 'lucide-react';
import { forwardRef } from 'react';
import { botStrings } from '../model/strings';
import type { BotLanguage } from '../model/types';
import './bot-shell.css';

export type ShellMode = 'workbench' | 'bots';

export interface ShellModeTabsProps {
  mode: ShellMode;
  language: BotLanguage;
  onSelect: (mode: ShellMode) => void;
}

/** The forwarded ref targets Bots for the host's mode-switch focus handoff. */
export const ShellModeTabs = forwardRef<HTMLButtonElement, ShellModeTabsProps>(
  function ShellModeTabs({ mode, language, onSelect }, botsButtonRef) {
    const t = botStrings(language);
    return (
      <div
        role="group"
        aria-label={language === 'zh' ? '界面模式' : 'Shell mode'}
        data-mode={mode}
        className="shell-mode-tabs no-drag"
      >
        <button
          type="button"
          data-shell-mode-toggle="workbench"
          aria-label={t.workbench}
          title={language === 'zh' ? '工作台' : 'Workbench'}
          aria-pressed={mode === 'workbench'}
          onClick={() => onSelect('workbench')}
        >
          <TerminalSquare aria-hidden="true" size={14} strokeWidth={1.65} />
          <span className="shell-mode-tabs-label">
            {language === 'zh' ? '工作台' : 'Workbench'}
          </span>
        </button>
        <button
          ref={botsButtonRef}
          type="button"
          data-shell-mode-toggle="bots"
          aria-label={language === 'zh' ? '切换到伙伴' : 'Switch to Bots'}
          title={
            language === 'zh'
              ? '智能体：可选的伙伴与会话'
              : 'Bots: optional companions and conversations'
          }
          aria-pressed={mode === 'bots'}
          onClick={() => onSelect('bots')}
        >
          <Orbit aria-hidden="true" size={14} strokeWidth={1.65} />
          <span className="shell-mode-tabs-label">{language === 'zh' ? '伙伴' : 'Bots'}</span>
        </button>
      </div>
    );
  }
);
