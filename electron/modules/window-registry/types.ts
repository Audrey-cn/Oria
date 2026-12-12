export type WindowType = 'main' | 'thread' | 'quick' | 'computer';

export interface WindowEntry {
  id: string;
  webContentsId: number;
  sessionId?: string;
  type: WindowType;
  generation: number;
}

export interface WindowRegistration {
  id: string;
  generation: number;
  dispose: () => boolean;
}

export interface WindowDeliveryResult {
  attempted: number;
  delivered: number;
  failed: number;
}

export interface WindowRegistryState {
  windows: Map<string, WindowEntry>;
}
