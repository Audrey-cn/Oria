import type { Monitor } from 'lucide-react';
import type { AppSettings } from '../../../../types';
import type { PanelController } from '../../../../widgets/panel-controller';

export type PreviewTabKind = 'preview';
export type BrowserViewportId = 'desktop' | 'tablet' | 'mobile' | 'responsive';
export type EvidenceKind = 'screenshot' | 'annotation' | 'assets';
export type BrowserPlaywrightEventKind =
  | 'goto'
  | 'reload'
  | 'viewport'
  | 'screenshot'
  | 'annotation'
  | 'assets'
  | 'element'
  | 'visibility';
export type BrowserPlaywrightEventStatus = 'running' | 'complete' | 'error' | 'canceled';
export type BrowserVisualEffectKind = 'flash' | 'click' | 'highlight';

export interface BrowserAnnotationTarget {
  x: number;
  y: number;
  percentX: number;
  percentY: number;
  rect?: BrowserAnnotationRect;
  selector?: string;
  path?: string;
  text?: string;
  tagName?: string;
}

export interface BrowserAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
  percentX: number;
  percentY: number;
  percentWidth: number;
  percentHeight: number;
}

export interface BrowserAsset {
  type: 'document' | 'script' | 'style' | 'image' | 'font' | 'other';
  url: string;
  label?: string;
}

export interface PreviewTabItem {
  id: string;
  title: string;
  url: string;
  status: 'loading' | 'ready';
  history: string[];
  historyIndex: number;
  reloadKey: number;
  isPreview?: boolean;
}

export interface BrowserEvidenceItem {
  id: string;
  kind: EvidenceKind;
  title: string;
  url: string;
  note?: string;
  viewportLabel: string;
  createdAt: string;
  imageDataUrl?: string;
  imagePath?: string;
  assetCount?: number;
  target?: BrowserAnnotationTarget;
  source: string;
}

export interface BrowserPlaywrightEvent {
  id: string;
  kind: BrowserPlaywrightEventKind;
  title: string;
  detail?: string;
  status: BrowserPlaywrightEventStatus;
  createdAt: string;
  source?: BrowserRuntimeSource;
  selector?: string;
  url?: string;
  target?: BrowserAnnotationTarget;
}

export interface BrowserVisualEffect {
  id: string;
  kind: BrowserVisualEffectKind;
  label?: string;
  percentX?: number;
  percentY?: number;
  rect?: BrowserAnnotationRect;
}

export interface ViewportPreset {
  id: BrowserViewportId;
  label: string;
  size: string;
  width: number;
  height: number;
  icon: typeof Monitor;
}

export interface PreviewTabProps {
  language: AppSettings['language'];
  panelController?: PanelController<PreviewTabKind>;
  createRequestNonce?: number;
  initialUrl?: string;
  suggestedUrls?: string[];
  activePreviewRequestId?: string;
  closePreviewRequest?: { id: string; nonce: number };
  showInternalTabs?: boolean;
  onPreviewTabsChange?: (tabs: PreviewTabItem[], activeId: string) => void;
  onBrowserEvidence?: (summary: string, attachmentPaths?: string[], thumbnailUrl?: string) => void;
}
