import { createContext, useContext, useState, type ReactNode } from 'react';
import { useBotShell } from '../hooks/useBotShell';
import { useBotGroups } from '../hooks/useBotGroups';
import { useBotShellCompanion } from '../hooks/useBotShellCompanion';
import {
  DEFAULT_BOT_DRAWER_TAB,
  readBotPanelState,
  readEntityDrawerTab,
} from '../model/botPanelState';
import type { BotDrawerTab, BotLanguage } from '../model/types';

export interface BotRuntime {
  shell: ReturnType<typeof useBotShell>;
  groups: ReturnType<typeof useBotGroups>;
  initialPanels: { sidebarCollapsed: boolean; drawerTab: BotDrawerTab | null };
}

const BotRuntimeContext = createContext<BotRuntime | null>(null);

export function useBotRuntime(language: BotLanguage, isBotsMode: boolean): BotRuntime {
  const [initialPanels] = useState(() => {
    const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
    const stored = readBotPanelState(!isJsdom);
    const drawerTab = isJsdom
      ? stored.drawerTab
      : readEntityDrawerTab('bot:default', DEFAULT_BOT_DRAWER_TAB);
    return { sidebarCollapsed: stored.sidebarCollapsed, drawerTab };
  });
  const shell = useBotShell(language, initialPanels.drawerTab, 'startup');
  const groups = useBotGroups(language);
  useBotShellCompanion(shell, groups, isBotsMode);
  return { shell, groups, initialPanels };
}

export function BotRuntimeProvider({
  language,
  isBotsMode = false,
  children,
}: {
  language: BotLanguage;
  isBotsMode?: boolean;
  children: ReactNode;
}) {
  const runtime = useBotRuntime(language, isBotsMode);
  return <BotRuntimeContext.Provider value={runtime}>{children}</BotRuntimeContext.Provider>;
}

export function useOptionalBotRuntime() {
  return useContext(BotRuntimeContext);
}
