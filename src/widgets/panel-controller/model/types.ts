export type PanelId = 'right' | 'bottom';

export interface PanelTab<TKind extends string = string> {
  id: string;
  kind: TKind;
  title: string;
  isClosable?: boolean;
  isPreview?: boolean;
  isHighlighted?: boolean;
  isShimmering?: boolean;
  props?: Record<string, unknown>;
}

export interface OpenTabOptions {
  activate?: boolean;
  replacePreview?: boolean;
}

export interface PanelController<TKind extends string = string> {
  panelId: PanelId;
  isOpen: boolean;
  tabs: PanelTab<TKind>[];
  activeTabId: string;
  activeTab?: PanelTab<TKind>;
  openPanel: (tabId?: string) => void;
  closePanel: () => void;
  togglePanel: () => void;
  activateTab: (tabId: string) => void;
  openTab: (tab: PanelTab<TKind>, options?: OpenTabOptions) => void;
  closeTab: (tabId: string) => void;
  updateTab: (tabId: string, patch: Partial<PanelTab<TKind>>) => void;
  pinTab: (tabId: string) => void;
}
