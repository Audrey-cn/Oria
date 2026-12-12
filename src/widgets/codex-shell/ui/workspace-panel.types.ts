import type { LucideIcon } from 'lucide-react';
import type { DetailPanelView } from '../../../entities/run';
import type { WorkspaceTabInstance } from '../model/workspace-tab-controller';

export type WorkspacePlacement = 'right' | 'bottom';

export interface WorkspaceTabDefinition {
  view: DetailPanelView;
  label: string;
  icon: LucideIcon;
  count?: number;
}

export interface WorkspaceTabState extends WorkspaceTabDefinition {
  id: string;
  kind?: WorkspaceTabInstance['kind'];
  isLive: boolean;
  isOpen: boolean;
  title?: string;
}
