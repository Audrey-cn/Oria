import { z } from 'zod';
import { desktopPreferenceFields, type DesktopPreferences } from './desktop-preferences';

export type CompanionDockState = NonNullable<DesktopPreferences['companionDock']>;

export interface CompanionLayoutState {
  dock: CompanionDockState;
  expanded: boolean;
  verticalAlign: 'up' | 'down';
  orbOffsetY: number;
  focusRequest?: number;
  ideaRequested?: boolean;
  quickShortcut?: string | null;
}

export const COMPANION_IMAGE_DATA_URL_LIMIT = 4_000_000;
export const COMPANION_IMAGE_TITLE_LIMIT = 240;

const companionTargetKeySchema = z.string().min(1).max(256);

export const companionTargetRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chief') }).strict(),
  z.object({ kind: z.literal('bot'), profileId: companionTargetKeySchema }).strict(),
  z.object({ kind: z.literal('group'), roomId: companionTargetKeySchema }).strict(),
]);

export type CompanionTargetRef = z.infer<typeof companionTargetRefSchema>;

export function companionTargetId(target?: CompanionTargetRef): string {
  if (target?.kind === 'bot') return `bot:${target.profileId}`;
  if (target?.kind === 'group') return `group:${target.roomId}`;
  return 'chief';
}

export interface CompanionTargetSummary {
  id: string;
  ref: CompanionTargetRef;
  name: string;
  appearance?: CompanionMissionSnapshot['chiefBotAppearance'];
  memberCount?: number;
  memberSilhouettes?: string[];
  /** Resolve member portraits from the target list without repeating photos in a snapshot. */
  memberTargetIds?: string[];
  running?: boolean;
  unread?: boolean;
}

export const companionSendQuickMessageInputSchema = z.object({
  message: z.string().min(1).max(16384),
  draftScope: z.string().min(1).max(4096).optional(),
  imageDataUrl: z.string().max(COMPANION_IMAGE_DATA_URL_LIMIT).optional(),
  imageTitle: z.string().max(COMPANION_IMAGE_TITLE_LIMIT).optional(),
  target: companionTargetRefSchema.optional(),
});

export type CompanionSendQuickMessageInput = z.infer<typeof companionSendQuickMessageInputSchema>;

export interface CompanionMissionItem {
  id: string;
  title: string;
  status: 'running' | 'pending-approval' | 'delivered';
  detail?: string;
  sessionId?: string;
  approvalId?: string;
  decisions?: CompanionDecision[];
  restoreMode?: CompanionRestoreMode;
}

export type CompanionRestoreMode = 'bots' | 'workbench';
export interface CompanionRestoreRequest {
  mode: CompanionRestoreMode;
  target: Exclude<CompanionTargetRef, { kind: 'chief' }>;
}
export type CompanionEngineStatus = 'ready' | 'starting' | 'stopped' | 'error';
export interface CompanionConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: string[];
  timestamp?: number;
  senderName?: string;
}

export interface CompanionTurnState {
  status: 'idle' | 'thinking' | 'tool' | 'streaming' | 'error';
  detail?: string;
  activeTool?: string;
  streamingText?: string;
  error?: string;
}

export interface CompanionChiefPrompt {
  text: string;
  attachmentIds?: string[];
  target?: CompanionTargetRef;
}

export interface CompanionChiefPromptRequest extends CompanionChiefPrompt {
  id: string;
}

export interface CompanionChiefPromptCancellation {
  id?: string;
  sessionId?: string;
  target?: CompanionTargetRef;
}

export function isCompanionTurnRunning(turn?: CompanionTurnState): boolean {
  return turn?.status === 'thinking' || turn?.status === 'tool' || turn?.status === 'streaming';
}

/** Remove engine directives and represent structured cards in the compact chat. */
export function companionAssistantText(text: string, language: string): string {
  return text
    .replace(/<think\b[^>]*>[\s\S]*?(?:<\/think\s*>|$)/gi, '')
    .replace(/MEDIA:[ \t]*(?:"[^"\r\n]*"|'[^'\r\n]*'|\S*)/g, '')
    .replace(/^[ \t]*ORIA_GROUP_PROGRESS\b[^\r\n]*/gm, '')
    .replace(
      /^ {0,3}((`|~)\2{2,})(?:oria|newcc)-(proposal|takeover-request|[\w-]+-draft|hygiene-plan)[ \t]*(?:\r?\n|$)[\s\S]*?(?:^ {0,3}\1\2*[ \t]*(?=\r?$)|$(?![\s\S]))/gm,
      (_block, _fence, _marker, kind: string) => {
        if (kind === 'proposal')
          return language === 'en' ? 'Proposal · View in main window' : '提案 · 在主窗口查看';
        if (kind === 'takeover-request')
          return language === 'en'
            ? 'Takeover request · View in main window'
            : '接管请求 · 在主窗口查看';
        return language === 'en' ? 'Draft · View in main window' : '草稿 · 在主窗口查看';
      }
    )
    .trim();
}

export type CompanionChiefPromptAck = 'claim' | 'unavailable' | 'submitted' | 'failed';

// Renderer and main may reload separately. Project known appearance preferences
// so an added visual option cannot discard the current target and conversation.
export const companionThemeSchema = z.object({
  brandTheme: desktopPreferenceFields.brandTheme,
  accentPreset: desktopPreferenceFields.appearanceAccentPreset,
  textContrast: desktopPreferenceFields.textContrast,
  surfaceMaterial: z.enum(['matte', 'crystalline']),
  reduceMotion: desktopPreferenceFields.reduceMotion.optional(),
});

export interface CompanionMissionSnapshot {
  theme?: z.infer<typeof companionThemeSchema>;
  runningCount: number;
  pendingApprovalCount: number;
  deliveredCount: number;
  items: CompanionMissionItem[];
  chiefBotAppearance: {
    silhouette: string;
    accentColor: string;
    name: string;
    paletteName?: string;
    photoDataUrl?: string;
  };
  engineStatus?: CompanionEngineStatus;
  chiefSessionId?: string;
  chiefConversation?: CompanionConversationMessage[];
  chiefTurnState?: CompanionTurnState;
  targets?: CompanionTargetSummary[];
  activeTargetId?: string;
  activeTargetConversation?: CompanionConversationMessage[];
  activeTargetTurnState?: CompanionTurnState;
  activeTargetSessionId?: string;
  heartbeatDigest?: { title: string; detail?: string; count: number };
  /** Transient Dream v2 reminder; null/absent when no bubble is active. */
  dreamBubble?: { id: string; text: string; sparkId?: string; actionPrompt?: string } | null;
}

export type CompanionDecision = 'approve' | 'reject';
export type CompanionMissionOutcome = 'succeeded' | 'failed' | 'stale' | 'busy' | 'unknown';
export interface CompanionApprovalAction {
  action: CompanionDecision | 'inspect';
  itemId: string;
  approvalId?: string;
  sessionId?: string;
}
export interface CompanionMissionRequest extends CompanionApprovalAction {
  requestId: string;
}

export interface CompanionCursorGaze {
  tx: number;
  ty: number;
}

export function companionDraftScope(snapshot: CompanionMissionSnapshot | null): string {
  const target = snapshot?.activeTargetId ?? 'chief';
  const session =
    snapshot?.activeTargetSessionId ?? (target === 'chief' ? snapshot?.chiefSessionId : undefined);
  return JSON.stringify([target, session ?? null]);
}

export const companionDropSchema = z
  .object({
    scope: z.string().min(1).max(4096),
    artifact: z
      .object({
        title: z.string().max(240),
        kind: z.enum(['text', 'image', 'pdf', 'tabular', 'code']),
        facts: z
          .object({ summary: z.string().max(256), badge: z.string().max(256).optional() })
          .optional(),
        snippet: z.string().max(600),
        content: z.string().max(4000),
        truncated: z.boolean().optional(),
        imageDataUrl: z
          .string()
          .max(COMPANION_IMAGE_DATA_URL_LIMIT)
          .startsWith('data:image/')
          .optional(),
      })
      .optional(),
    file: z
      .object({ title: z.string().max(512), path: z.string().max(8192).optional() })
      .optional(),
  })
  .refine((value) => !!(value.artifact || value.file));
export type CompanionDrop = z.infer<typeof companionDropSchema>;

export const companionScreenRequestSchema = z.object({
  choose: z.boolean().optional(),
  source: z
    .object({
      id: z.string().min(1).max(512),
      title: z.string().max(COMPANION_IMAGE_TITLE_LIMIT),
      displayId: z.string().max(128).optional(),
    })
    .optional(),
  english: z.boolean().optional(),
});
export type CompanionScreenRequest = z.infer<typeof companionScreenRequestSchema>;
export type CompanionScreenSource = NonNullable<CompanionScreenRequest['source']>;
export type CompanionScreenLookupResult =
  | { ok: false; sources: CompanionScreenSource[]; unavailable?: boolean }
  | { ok: true; sourceId: string; title: string; dataUrl: string }
  | { ok: false; needsPermission: true; privacyUrl: string }
  | { ok: false; error: 'no-active-window' | 'capture-failed' };

interface CompanionMissionApi {
  getDock(): Promise<CompanionDockState>;
  getMissionState(): Promise<CompanionMissionSnapshot | null>;
  onMissionState(callback: (snapshot: CompanionMissionSnapshot) => void): () => void;
}

export interface MainCompanionApi extends CompanionMissionApi {
  surface: 'main';
  updateMissionState(snapshot: CompanionMissionSnapshot): Promise<void>;
  setChiefRelayReady(ready: boolean): Promise<void>;
  ackChiefPrompt(id: string, status: CompanionChiefPromptAck): Promise<boolean>;
  onTargetSelected(callback: (target: CompanionTargetRef) => void): () => void;
  onChiefPrompt(callback: (prompt: CompanionChiefPromptRequest) => void): () => void;
  onCancelChiefPrompt(callback: (request: CompanionChiefPromptCancellation) => void): () => void;
  onRestoreMode(
    callback: (mode: CompanionRestoreMode, target?: CompanionRestoreRequest['target']) => void
  ): () => void;
  onApprovalAction(callback: (action: CompanionMissionRequest) => void): () => void;
  ackMissionAction(id: string, status: CompanionMissionOutcome | 'claim'): Promise<boolean>;
  onGenieCollapse(callback: (dock: Pick<CompanionDockState, 'edge'>) => void): () => void;
  onHomeDive(callback: (dock: Pick<CompanionDockState, 'edge'>) => void): () => void;
}

export interface QuickCompanionApi extends CompanionMissionApi {
  surface: 'companion';
  getLayoutState(): Promise<CompanionLayoutState>;
  movePosition(position: { x: number; y: number }): Promise<void>;
  snapToEdge(position?: { x: number; y: number }): Promise<CompanionDockState>;
  showContextMenu(): Promise<void>;
  setHalfHidden(halfHidden: boolean): Promise<CompanionDockState>;
  setOrbHovered?: (hovered: boolean) => Promise<void>;
  setPinned?: (pinned: boolean) => Promise<void>;
  dismissDreamToday?: () => Promise<void>;
  setExpanded(expanded: boolean, intent?: 'idea'): Promise<void>;
  restoreMain(mode?: CompanionRestoreMode): Promise<void>;
  setQuietMode(quiet: boolean): Promise<void>;
  screenLookup(request?: CompanionScreenRequest): Promise<CompanionScreenLookupResult>;
  stageDrop(drop: CompanionDrop): Promise<boolean>;
  takeDrop(scope: string): Promise<CompanionDrop | null>;
  sendQuickMessageWithContext(input: CompanionSendQuickMessageInput): Promise<void>;
  selectTarget(target: CompanionTargetRef): Promise<boolean>;
  cancelQuickMessage?: (target?: CompanionTargetRef) => Promise<boolean>;
  approvalAction(action: CompanionApprovalAction): Promise<CompanionMissionOutcome>;
  onLayoutState(callback: (layout: CompanionLayoutState) => void): () => void;
  onTurnStatus(callback: (state: CompanionTurnState) => void): () => void;
  onCursorGaze?: (callback: (gaze: CompanionCursorGaze) => void) => () => void;
  onTriggerScreenLookup(callback: () => void): () => void;
}
