import { ipcMain, shell } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { inspectAttachment } from '@oria/agent-core';
import { z } from 'zod';
import { getMainWindow } from '../../app/main-window';
import { MACOS_PRIVACY_URLS } from '../../app/tray';
import {
  COMPANION_IMAGE_DATA_URL_LIMIT,
  companionDraftScope,
  companionDropSchema,
  companionScreenRequestSchema,
  type CompanionDrop,
  companionSendQuickMessageInputSchema,
  companionTargetId,
  companionTargetRefSchema,
  companionThemeSchema,
  type CompanionSendQuickMessageInput,
  type CompanionTargetRef,
} from '../../shared/companion';
import { ch } from '../../shared/ipc-channels';
import { agentBridgeService } from '../agent-bridge/service';
import { storeLocalAttachmentBytes } from '../attachments';
import type { GatedOriaCoreRuntimeService } from '../oria-engine/service-types';
import { windowRegistryService } from '../window-registry';
import { createCompanionOriaCoreRoute, quickMessageError } from './oria-core-quick-message';
import {
  captureCompanionScreen,
  companionMissionBridge,
  COMPANION_AGENT_SESSION_ID,
  getCompanionDock,
  getCompanionLayoutState,
  getCompanionPopover,
  getCompanionWindow,
  moveCompanionWindowPosition,
  restoreMainWindowFromCompanion,
  sendToCompanionWindows,
  setCompanionExpanded,
  setCompanionHalfHidden,
  setCompanionOrbHovered,
  setCompanionPinned,
  showCompanionContextMenu,
  snapCompanionToEdge,
} from './window';

const idSchema = z.string().min(1).max(256);
// Mission keys can include several independent IDs (room, task, member, generation).
const missionIdSchema = z.string().min(1).max(4096);
const countSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const restoreModeSchema = z.enum(['bots', 'workbench']);
const companionTargetIdSchema = z.string().min(1).max(262);
const companionAppearanceSchema = z
  .object({
    silhouette: z.string().min(1).max(64),
    accentColor: z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i),
    name: z.string().min(1).max(128),
    paletteName: z.string().max(64).optional(),
    photoDataUrl: z
      .string()
      .max(COMPANION_IMAGE_DATA_URL_LIMIT)
      .regex(/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+=*$/i)
      .optional(),
  })
  .strict();
const companionConversationSchema = z
  .array(
    z
      .object({
        id: idSchema,
        role: z.enum(['user', 'assistant']),
        text: z.string().max(32768),
        attachments: z.array(z.string().max(240)).max(10).optional(),
        senderName: z.string().max(128).optional(),
        timestamp: z.number().finite().optional(),
      })
      .strict()
  )
  .max(8);
const companionTurnStateSchema = z
  .object({
    status: z.enum(['idle', 'thinking', 'tool', 'streaming', 'error']),
    detail: z.string().max(4096).optional(),
    activeTool: z.string().max(256).optional(),
    streamingText: z.string().max(32768).optional(),
    error: z.string().max(4096).optional(),
  })
  .strict();
const missionSnapshotSchema = z
  .object({
    theme: companionThemeSchema.optional(),
    runningCount: countSchema,
    pendingApprovalCount: countSchema,
    deliveredCount: countSchema,
    items: z
      .array(
        z
          .object({
            id: missionIdSchema,
            title: z.string().min(1).max(512),
            status: z.enum(['running', 'pending-approval', 'delivered']),
            detail: z.string().max(4096).optional(),
            sessionId: idSchema.optional(),
            approvalId: idSchema.optional(),
            decisions: z
              .array(z.enum(['approve', 'reject']))
              .max(2)
              .optional(),
            restoreMode: restoreModeSchema.optional(),
          })
          .strict()
      )
      .max(500),
    chiefBotAppearance: companionAppearanceSchema,
    engineStatus: z.enum(['ready', 'starting', 'stopped', 'error']).optional(),
    chiefSessionId: idSchema.optional(),
    chiefConversation: companionConversationSchema.optional(),
    chiefTurnState: companionTurnStateSchema.optional(),
    targets: z
      .array(
        z
          .object({
            id: companionTargetIdSchema,
            ref: companionTargetRefSchema,
            name: z.string().min(1).max(128),
            appearance: companionAppearanceSchema.optional(),
            memberCount: countSchema.optional(),
            memberTargetIds: z.array(companionTargetIdSchema).max(4).optional(),
            memberSilhouettes: z.array(z.string().min(1).max(32)).max(4).optional(),
            running: z.boolean().optional(),
            unread: z.boolean().optional(),
          })
          .strict()
      )
      .max(500)
      .optional(),
    activeTargetId: companionTargetIdSchema.optional(),
    activeTargetConversation: companionConversationSchema.optional(),
    activeTargetTurnState: companionTurnStateSchema.optional(),
    activeTargetSessionId: idSchema.optional(),
    heartbeatDigest: z
      .object({
        title: z.string().max(512),
        detail: z.string().max(4096).optional(),
        count: countSchema,
      })
      .strict()
      .optional(),
  })
  .strict();

const approvalActionSchema = z
  .object({
    action: z.enum(['approve', 'reject', 'inspect']),
    itemId: missionIdSchema,
    approvalId: idSchema.optional(),
    sessionId: idSchema.optional(),
  })
  .strict();

const coordinate = z.number().int().min(-100_000).max(100_000);
const positionSchema = z.object({ x: coordinate, y: coordinate }).strict().optional();
const dragCoordinate = z.number().finite().min(-100_000).max(100_000);
const dragPositionSchema = z.object({ x: dragCoordinate, y: dragCoordinate }).strict();

async function storeScreenshotAttachment(dataUrl: string, title?: string): Promise<string> {
  const match = /^data:(image\/(?:png|jpeg|webp|gif|bmp));base64,(.+)$/i.exec(dataUrl);
  if (!match) throw new Error('Expected a base64-encoded screenshot image.');
  const [, mime, encoded] = match;
  const bytes = Buffer.from(encoded, 'base64');
  if (
    bytes.toString('base64') !== encoded ||
    inspectAttachment(bytes).mime !== mime.toLowerCase()
  ) {
    throw new Error('Invalid screenshot image data.');
  }
  const extension = mime.toLowerCase().slice('image/'.length);
  const attachment = await storeLocalAttachmentBytes(
    bytes,
    `${title?.trim() || 'Screenshot'}.${extension}`
  );
  return attachment.id;
}

export { companionMissionBridge } from './window';

type EngineQuickMessage = (
  sender: WebContents,
  input: CompanionSendQuickMessageInput,
  classic: boolean
) => Promise<void>;

let engineQuickMessage: EngineQuickMessage | undefined;

export async function routeClassicQuickMessage(event: IpcMainInvokeEvent, message: unknown) {
  if (!engineQuickMessage) return false;
  if (
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame ||
    event.sender.isDestroyed() ||
    windowRegistryService.getByWebContentsId(event.sender.id)?.type !== 'quick'
  )
    throw new Error('Quick message requires an authorized main frame.');
  await engineQuickMessage(
    event.sender,
    companionSendQuickMessageInputSchema.parse({ message }),
    true
  );
  return true;
}

function requireCompanionSender(
  event: IpcMainInvokeEvent,
  surface: 'main' | 'companion' | 'either'
): void {
  const sender = event.sender;
  const isMainFrame = event.senderFrame && event.senderFrame === sender.mainFrame;
  const isMainWindow = surface !== 'companion' && getMainWindow()?.webContents === sender;
  const isCompanionWindow =
    surface !== 'main' &&
    (getCompanionWindow()?.webContents === sender || getCompanionPopover()?.webContents === sender);
  if (!isMainFrame || sender.isDestroyed() || (!isMainWindow && !isCompanionWindow)) {
    throw new Error('Companion IPC requires an authorized window and its main frame.');
  }
}

export function registerCompanionWindowIpc(deps?: {
  getOriaCoreRuntime?: () => GatedOriaCoreRuntimeService | undefined;
}): () => void {
  const getOriaCoreRuntime = deps?.getOriaCoreRuntime;
  let oriaCoreRoute: ReturnType<typeof createCompanionOriaCoreRoute> | undefined;
  let disposed = false;
  let dispatching: { cancelled: boolean; target: CompanionTargetRef } | undefined;
  const checkDraftScope = (input: CompanionSendQuickMessageInput, target: CompanionTargetRef) => {
    if (!input.draftScope) return;
    const snapshot = companionMissionBridge.getSnapshot();
    if (
      input.draftScope !== companionDraftScope(snapshot) ||
      companionTargetId(target) !== (snapshot?.activeTargetId ?? 'chief') ||
      companionTargetId(target) !== companionTargetId(companionMissionBridge.getSelectedTarget())
    )
      throw new Error('The active conversation changed. Please check the recipient and retry.');
  };
  const dispatchEngineQuickMessage: EngineQuickMessage = async (sender, input, classic) => {
    if (!input.message.trim()) throw new Error('Quick message is empty.');
    if (dispatching || oriaCoreRoute?.busy) throw new Error('Oria is already responding.');
    const target =
      input.target ?? (classic ? { kind: 'chief' } : companionMissionBridge.getSelectedTarget());
    if (target.kind === 'group') {
      if (input.imageDataUrl !== undefined)
        throw new Error('Screenshots cannot be sent to a group from Companion.');
      if (/<oria-attached-material\b|\[User attached file:/i.test(input.message))
        throw new Error('Attachments cannot be sent to a group from Companion.');
    }
    const dispatch = { cancelled: false, target };
    dispatching = dispatch;
    let scheduled = false;
    try {
      const attachmentIds =
        input.imageDataUrl === undefined
          ? undefined
          : [await storeScreenshotAttachment(input.imageDataUrl, input.imageTitle)];
      if (disposed || dispatch.cancelled || sender.isDestroyed()) return;
      checkDraftScope(input, target);
      const prompt = { text: input.message, attachmentIds, target };
      if (await companionMissionBridge.relayChiefPrompt(prompt, sender, classic)) return;
      if (disposed || dispatch.cancelled || sender.isDestroyed()) return;
      if (target.kind === 'group')
        throw new Error('Group messages require an available main window.');
      const runtime = getOriaCoreRuntime?.();
      if (!runtime) throw new Error('Oria Engine is unavailable.');
      scheduled = true;
      setImmediate(() => {
        if (dispatching === dispatch) dispatching = undefined;
        if (disposed || dispatch.cancelled || sender.isDestroyed()) return;
        if (oriaCoreRoute?.sender !== sender || oriaCoreRoute.runtime !== runtime) {
          oriaCoreRoute?.dispose();
          oriaCoreRoute = createCompanionOriaCoreRoute(runtime, sender, classic);
        }
        oriaCoreRoute.send(prompt);
      });
    } catch (error) {
      throw new Error(quickMessageError(error));
    } finally {
      if (!scheduled && dispatching === dispatch) dispatching = undefined;
    }
  };
  if (getOriaCoreRuntime) engineQuickMessage = dispatchEngineQuickMessage;
  ipcMain.handle(ch('companion:get-dock'), (event) => {
    requireCompanionSender(event, 'either');
    return getCompanionDock();
  });
  ipcMain.handle(ch('companion:get-layout-state'), (event) => {
    requireCompanionSender(event, 'companion');
    return getCompanionLayoutState();
  });
  ipcMain.handle(ch('companion:move-position'), (event, position: unknown) => {
    requireCompanionSender(event, 'companion');
    moveCompanionWindowPosition(dragPositionSchema.parse(position));
  });
  ipcMain.handle(ch('companion:snap-to-edge'), (event, position: unknown) => {
    requireCompanionSender(event, 'companion');
    return snapCompanionToEdge(positionSchema.parse(position));
  });
  ipcMain.handle(ch('companion:set-half-hidden'), (event, halfHidden: unknown) => {
    requireCompanionSender(event, 'companion');
    return setCompanionHalfHidden(z.boolean().parse(halfHidden));
  });
  ipcMain.handle(ch('companion:set-orb-hovered'), (event, hovered: unknown) => {
    requireCompanionSender(event, 'companion');
    setCompanionOrbHovered(z.boolean().parse(hovered));
  });
  ipcMain.handle(ch('companion:set-pinned'), (event, pinned: unknown) => {
    requireCompanionSender(event, 'companion');
    setCompanionPinned(z.boolean().parse(pinned));
  });
  ipcMain.handle(ch('companion:dismiss-dream-today'), (event) => {
    requireCompanionSender(event, 'companion');
    companionMissionBridge.dismissDreamBubbleForToday();
  });
  ipcMain.handle(ch('companion:set-expanded'), (event, expanded: unknown, intent?: unknown) => {
    requireCompanionSender(event, 'companion');
    return setCompanionExpanded(
      z.boolean().parse(expanded),
      z.literal('idea').optional().parse(intent)
    );
  });
  ipcMain.handle(ch('companion:show-context-menu'), (event) => {
    requireCompanionSender(event, 'companion');
    showCompanionContextMenu();
  });
  ipcMain.handle(ch('companion:restore-main'), (event, mode: unknown) => {
    requireCompanionSender(event, 'companion');
    restoreMainWindowFromCompanion(restoreModeSchema.optional().parse(mode));
  });
  ipcMain.handle(ch('companion:set-quiet-mode'), (event, quiet: unknown) => {
    requireCompanionSender(event, 'companion');
    companionMissionBridge.setQuietMode(z.boolean().parse(quiet));
  });
  ipcMain.handle(ch('companion:open-screen-privacy'), (event) => {
    requireCompanionSender(event, 'companion');
    return shell.openExternal(MACOS_PRIVACY_URLS['screen-capture']);
  });
  ipcMain.handle(ch('companion:screen-lookup'), (event, request: unknown) => {
    requireCompanionSender(event, 'companion');
    return captureCompanionScreen(companionScreenRequestSchema.optional().parse(request));
  });

  // Only the orb may stage material and only its popover may take it. A cold
  // popover can subscribe after expansion, so hold one bounded in-memory slot.
  let stagedDrop: CompanionDrop | undefined;
  let dropExpiry: ReturnType<typeof setTimeout> | undefined;
  const clearDrop = () => {
    clearTimeout(dropExpiry);
    stagedDrop = undefined;
  };
  const acceptsDrop = (scope: string) => {
    const snapshot = companionMissionBridge.getSnapshot();
    const target = companionMissionBridge.getSelectedTarget();
    return (
      target.kind !== 'group' &&
      companionTargetId(target) === (snapshot?.activeTargetId ?? 'chief') &&
      scope === companionDraftScope(snapshot)
    );
  };
  ipcMain.handle(ch('companion:stage-drop'), (event, input: unknown) => {
    requireCompanionSender(event, 'companion');
    if (event.sender !== getCompanionWindow()?.webContents) return false;
    clearDrop();
    const drop = companionDropSchema.parse(input);
    if (!acceptsDrop(drop.scope)) return false;
    stagedDrop = drop;
    dropExpiry = setTimeout(clearDrop, 15_000);
    return true;
  });
  ipcMain.handle(ch('companion:take-drop'), (event, scope: unknown) => {
    requireCompanionSender(event, 'companion');
    if (event.sender !== getCompanionPopover()?.webContents || !stagedDrop) return null;
    const drop = stagedDrop;
    if (!acceptsDrop(drop.scope)) {
      clearDrop();
      return null;
    }
    if (drop.scope !== scope) return null;
    clearDrop();
    return drop;
  });
  ipcMain.handle(ch('companion:select-target'), (event, target: unknown) => {
    requireCompanionSender(event, 'companion');
    return companionMissionBridge.relaySelectTarget(companionTargetRefSchema.parse(target));
  });
  ipcMain.handle(ch('companion:send-quick-message'), async (event, input: unknown) => {
    requireCompanionSender(event, 'companion');
    const parsed = companionSendQuickMessageInputSchema.parse(input);
    const target = parsed.target ?? companionMissionBridge.getSelectedTarget();
    checkDraftScope(parsed, target);
    if (getOriaCoreRuntime || target.kind !== 'chief')
      return dispatchEngineQuickMessage(event.sender, { ...parsed, target }, false);
    const { message, imageDataUrl, imageTitle } = parsed;
    if (!message.trim()) throw new Error('Quick message is empty.');
    const attachmentIds =
      imageDataUrl === undefined
        ? undefined
        : [await storeScreenshotAttachment(imageDataUrl, imageTitle)];
    checkDraftScope(parsed, target);
    const sender = event.sender;
    const sessionId = COMPANION_AGENT_SESSION_ID;
    setImmediate(() => {
      if (disposed || sender.isDestroyed()) return;
      void agentBridgeService
        .sendMessage({ sessionId, message, attachmentPaths: attachmentIds })
        .catch((error: unknown) => {
          if (sender.isDestroyed()) return;
          sendToCompanionWindows(ch('agent:error'), {
            sessionId,
            error: quickMessageError(error),
          });
        });
    });
  });
  ipcMain.handle(ch('companion:cancel-quick-message'), async (event, target: unknown) => {
    requireCompanionSender(event, 'companion');
    const selected =
      companionTargetRefSchema.optional().parse(target) ??
      companionMissionBridge.getSelectedTarget();
    const cancelledDispatch =
      !!dispatching && companionTargetId(dispatching.target) === companionTargetId(selected);
    if (dispatching && cancelledDispatch) dispatching.cancelled = true;
    if (oriaCoreRoute?.busy && (await oriaCoreRoute.cancel(selected))) return true;
    return companionMissionBridge.relayCancelChiefPrompt(selected) || cancelledDispatch;
  });
  ipcMain.handle(ch('companion:get-mission-state'), (event) => {
    requireCompanionSender(event, 'either');
    return companionMissionBridge.getSnapshot();
  });
  ipcMain.handle(ch('companion:update-mission-state'), (event, snapshot: unknown) => {
    requireCompanionSender(event, 'main');
    companionMissionBridge.update(missionSnapshotSchema.parse(snapshot));
  });
  ipcMain.handle(ch('companion:set-chief-relay-ready'), (event, ready: unknown) => {
    requireCompanionSender(event, 'main');
    companionMissionBridge.setChiefRelayReady(event.sender, z.boolean().parse(ready));
  });
  ipcMain.handle(ch('companion:ack-chief-prompt'), (event, id: unknown, status: unknown) => {
    requireCompanionSender(event, 'main');
    return companionMissionBridge.acknowledgeChiefPrompt(
      event.sender,
      idSchema.parse(id),
      z.enum(['claim', 'unavailable', 'submitted', 'failed']).parse(status)
    );
  });
  ipcMain.handle(ch('companion:ack-mission-action'), (event, id: unknown, status: unknown) => {
    requireCompanionSender(event, 'main');
    return companionMissionBridge.acknowledgeMissionAction(
      event.sender,
      idSchema.parse(id),
      z.enum(['claim', 'succeeded', 'failed', 'stale', 'busy', 'unknown']).parse(status)
    );
  });
  ipcMain.handle(ch('companion:submit-approval-action'), async (event, action: unknown) => {
    requireCompanionSender(event, 'companion');
    const parsed = approvalActionSchema.parse(action);
    if (parsed.action !== 'inspect') return companionMissionBridge.relayApprovalAction(parsed);
    const snapshot = companionMissionBridge.getSnapshot();
    const item = snapshot?.items.find(
      (entry) =>
        entry.id === parsed.itemId &&
        entry.sessionId === parsed.sessionId &&
        entry.approvalId === parsed.approvalId
    );
    if (!item?.restoreMode) return 'stale';
    const target = snapshot?.targets?.find(({ id }) => id === snapshot.activeTargetId)?.ref;
    if (
      item.restoreMode === 'bots' &&
      (!target || item.sessionId !== snapshot?.activeTargetSessionId)
    )
      return 'stale';
    const result = await companionMissionBridge.relayApprovalAction(parsed);
    if (result !== 'succeeded') return result;
    return restoreMainWindowFromCompanion(item.restoreMode, target) ? 'succeeded' : 'failed';
  });

  return () => {
    disposed = true;
    if (engineQuickMessage === dispatchEngineQuickMessage) engineQuickMessage = undefined;
    oriaCoreRoute?.dispose();
    ipcMain.removeHandler(ch('companion:get-dock'));
    ipcMain.removeHandler(ch('companion:get-layout-state'));
    ipcMain.removeHandler(ch('companion:move-position'));
    ipcMain.removeHandler(ch('companion:snap-to-edge'));
    ipcMain.removeHandler(ch('companion:set-half-hidden'));
    ipcMain.removeHandler(ch('companion:set-orb-hovered'));
    ipcMain.removeHandler(ch('companion:set-pinned'));
    ipcMain.removeHandler(ch('companion:dismiss-dream-today'));
    ipcMain.removeHandler(ch('companion:set-expanded'));
    ipcMain.removeHandler(ch('companion:show-context-menu'));
    ipcMain.removeHandler(ch('companion:restore-main'));
    ipcMain.removeHandler(ch('companion:set-quiet-mode'));
    clearDrop();
    ipcMain.removeHandler(ch('companion:stage-drop'));
    ipcMain.removeHandler(ch('companion:take-drop'));
    ipcMain.removeHandler(ch('companion:screen-lookup'));
    ipcMain.removeHandler(ch('companion:select-target'));
    ipcMain.removeHandler(ch('companion:send-quick-message'));
    ipcMain.removeHandler(ch('companion:cancel-quick-message'));
    ipcMain.removeHandler(ch('companion:open-screen-privacy'));
    ipcMain.removeHandler(ch('companion:get-mission-state'));
    ipcMain.removeHandler(ch('companion:update-mission-state'));
    ipcMain.removeHandler(ch('companion:set-chief-relay-ready'));
    ipcMain.removeHandler(ch('companion:ack-chief-prompt'));
    ipcMain.removeHandler(ch('companion:submit-approval-action'));
    ipcMain.removeHandler(ch('companion:ack-mission-action'));
  };
}
