// Set by main when creating the isolated viewer. Navigating or reloading its
// document cannot give the renderer the full application preload.
export const COMPUTER_WINDOW_ARGUMENT = '--oria-computer-window';

export interface ComputerWindowOpenOptions {
  takeover?: boolean;
  language?: 'zh' | 'en';
  title?: string;
}

export interface ComputerWindowMode {
  takeover: boolean;
}

export interface ComputerWindowState {
  open: boolean;
  hadTakeover?: boolean;
  connected?: boolean;
}

export interface ComputerWindowStatus extends ComputerWindowMode, ComputerWindowState {}
