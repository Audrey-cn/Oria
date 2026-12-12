import type { BotGoalsApi } from '../../electron/shared/bot-goals';

declare global {
  interface ElectronAPI {
    botGoals: BotGoalsApi;
  }
}

export {};
