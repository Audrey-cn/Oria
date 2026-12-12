import { randomUUID } from 'node:crypto';
import type { BrowserWindow, WebContents } from 'electron';
import { ch } from '../../shared/ipc-channels';
import {
  companionTargetId,
  isCompanionTurnRunning,
  type CompanionChiefPrompt,
  type CompanionChiefPromptAck,
  type CompanionMissionOutcome,
  type CompanionTargetRef,
} from '../../shared/companion';
import { dismissCompanionBubblesForToday } from '../../modules/memory/dream-scheduler';
import type { CompanionApprovalAction, CompanionMissionSnapshot } from './types';

const CHIEF_RELAY_STALE_MS = 120_000;

function normalizePrompt(text: string): string {
  return text
    .replace(
      /\[Image attached at:[^\]\r\n]*\]|\[screenshot(?:[ \t]+detail=(?:low|high|auto))?\]/gi,
      ''
    )
    .replace(/<oria-attached-material\b[^>]*>[\s\S]*?(?:<\/oria-attached-material>|$)/gi, '')
    .replace(/<((?:oria|newcc)-bot-delegation-context)>[\s\S]*?(?:<\/\1>|$)/gi, '')
    .replace(/^[ \t]*User-provided attachment contents:[\s\S]*$/im, '')
    .replace(/^\s*📎[^\r\n]*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ChiefRelay {
  id: string;
  owner: WebContents;
  sender: WebContents;
  classic: boolean;
  target?: CompanionTargetRef;
  text: string;
  previousIds: Set<string>;
  acknowledge: (claimed: boolean) => void;
  claimed: boolean;
  submitted: boolean;
  started: boolean;
  streamed: string;
  expiry?: ReturnType<typeof setTimeout>;
}

export function createCompanionMissionBridge(
  getMainWindow: () => BrowserWindow | null,
  ...getCompanionWindows: Array<() => BrowserWindow | null>
) {
  let selectedTarget: CompanionTargetRef = { kind: 'chief' };
  let snapshot: CompanionMissionSnapshot | null = null;
  let dreamBubble: CompanionMissionSnapshot['dreamBubble'] = null;
  let readyOwner: WebContents | undefined;
  let stopWatchingOwner: (() => void) | undefined;
  const relays = new Map<string, ChiefRelay>();
  const missionRequests = new Map<
    string,
    {
      owner: WebContents;
      key: string;
      claim: () => boolean;
      finish: (outcome: CompanionMissionOutcome) => void;
    }
  >();
  // A stale snapshot can remain visible after success, or after losing an
  // acknowledgement. Never allow a second decision against that same request.
  const settled = new Map<string, 'stale' | 'unknown'>();
  const missionKey = (itemId: string, sessionId?: string, approvalId?: string) =>
    JSON.stringify([itemId, sessionId, approvalId]);
  let quiet = false;

  function removeRelay(current: ChiefRelay) {
    clearTimeout(current.expiry);
    relays.delete(companionTargetId(current.target));
  }

  function failRelay(current: ChiefRelay, error: string) {
    removeRelay(current);
    const { sender, claimed, acknowledge } = current;
    if (!claimed) acknowledge(false);
    else if (!sender.isDestroyed())
      sender.send(ch('agent:error'), {
        sessionId: sessionForTarget(current.target) ?? 'quick',
        error,
      });
  }

  function refreshRelayExpiry(current: ChiefRelay) {
    clearTimeout(current.expiry);
    current.expiry = setTimeout(() => {
      if (relays.get(companionTargetId(current.target)) === current)
        failRelay(current, 'Oria Engine response timed out. Please try again.');
    }, CHIEF_RELAY_STALE_MS);
    current.expiry.unref();
  }

  function disconnectRelays(owner: WebContents) {
    for (const current of relays.values())
      if (current.owner === owner) failRelay(current, 'Oria Engine connection interrupted.');
  }

  function sessionForTarget(target?: CompanionTargetRef) {
    const id = companionTargetId(target);
    return id === 'chief'
      ? snapshot?.chiefSessionId
      : snapshot?.activeTargetId === id
        ? snapshot.activeTargetSessionId
        : undefined;
  }

  function mirrorChiefTurn(next: CompanionMissionSnapshot) {
    const current = relays.get('chief');
    if (!current?.claimed || !next.chiefTurnState) return;
    const { status, streamingText, error } = next.chiefTurnState;
    const { sender, classic, previousIds } = current;
    const sessionId = next.chiefSessionId ?? 'quick';
    const newestFirst = (next.chiefConversation ?? [])
      .filter(({ id }) => !previousIds.has(id))
      .reverse();
    const promptIndex = newestFirst.findIndex(
      (message) => message.role === 'user' && normalizePrompt(message.text) === current.text
    );
    const reply = newestFirst.find(
      (message, index) => message.role === 'assistant' && (promptIndex < 0 || index < promptIndex)
    );
    if (isCompanionTurnRunning(next.chiefTurnState)) {
      if (!current.started || (streamingText && streamingText !== current.streamed))
        refreshRelayExpiry(current);
      current.started = true;
      if (streamingText && streamingText !== current.streamed) {
        current.streamed = streamingText;
        if (classic && !sender.isDestroyed())
          sender.send(ch('agent:delta'), { sessionId, accumulated: streamingText });
      }
      return;
    }
    if (!current.submitted) return;
    if (status === 'error') {
      failRelay(current, error ?? 'Oria Engine could not complete the message.');
      return;
    }
    if (!current.started && promptIndex < 0 && !reply) return;
    removeRelay(current);
    const content = reply?.text ?? current.streamed;
    if (classic && !sender.isDestroyed()) sender.send(ch('agent:finish'), { sessionId, content });
  }

  function update(next: CompanionMissionSnapshot) {
    const merged = { ...next };
    if (dreamBubble) merged.dreamBubble = dreamBubble;
    else delete merged.dreamBubble;
    const previousTargetId = snapshot?.activeTargetId;
    snapshot = merged;
    const active = next.targets?.find(({ id }) => id === next.activeTargetId);
    if (active && active.id !== previousTargetId) selectedTarget = active.ref;
    else if (
      (next.activeTargetId === 'chief' && previousTargetId !== 'chief') ||
      (next.targets && !next.targets.some(({ id }) => id === companionTargetId(selectedTarget)))
    )
      selectedTarget = { kind: 'chief' };
    for (const getWindow of [getMainWindow, ...getCompanionWindows]) {
      const window = getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send('companion:mission-state', snapshot);
      }
    }
    mirrorChiefTurn(snapshot);
  }

  return {
    getSnapshot: () => snapshot,
    getSelectedTarget: () => selectedTarget,
    relaySelectTarget(target: CompanionTargetRef): boolean {
      const main = getMainWindow();
      if (!main || main.isDestroyed() || main.webContents.isDestroyed()) return false;
      if (
        target.kind !== 'chief' &&
        !snapshot?.targets?.some(({ id }) => id === companionTargetId(target))
      )
        return false;
      main.webContents.send('companion:target-selected', target);
      selectedTarget = target;
      return true;
    },
    isQuietMode: () => quiet,
    setQuietMode: (value: boolean) => {
      quiet = value;
    },
    update,
    setDreamBubble(next: CompanionMissionSnapshot['dreamBubble']) {
      dreamBubble = next ?? null;
      if (snapshot) update({ ...snapshot });
    },
    dismissDreamBubbleForToday() {
      dismissCompanionBubblesForToday();
      dreamBubble = null;
      if (snapshot) update({ ...snapshot });
    },
    setChiefRelayReady(owner: WebContents, ready: boolean) {
      if (ready && readyOwner !== owner) {
        if (readyOwner) disconnectRelays(readyOwner);
        stopWatchingOwner?.();
        readyOwner = owner;
        const reset = () => {
          stopWatchingOwner?.();
          if (readyOwner === owner) {
            readyOwner = undefined;
            selectedTarget = { kind: 'chief' };
          }
          disconnectRelays(owner);
          if (snapshot)
            update({
              ...snapshot,
              chiefTurnState: { status: 'idle' },
              activeTargetId: 'chief',
              activeTargetTurnState: { status: 'idle' },
              activeTargetConversation: snapshot.chiefConversation,
              activeTargetSessionId: snapshot.chiefSessionId,
            });
        };
        stopWatchingOwner = () => {
          owner.removeListener('did-start-loading', reset);
          owner.removeListener('destroyed', reset);
          stopWatchingOwner = undefined;
        };
        owner.once('did-start-loading', reset);
        owner.once('destroyed', reset);
      } else if (!ready && readyOwner === owner) {
        stopWatchingOwner?.();
        readyOwner = undefined;
        disconnectRelays(owner);
      }
    },
    async relayChiefPrompt(prompt: CompanionChiefPrompt, sender: WebContents, classic: boolean) {
      const owner = getMainWindow()?.webContents;
      if (!owner || readyOwner !== owner || owner.isDestroyed()) return false;
      const targetId = companionTargetId(prompt.target);
      if (relays.has(targetId)) throw new Error('Oria is already responding.');
      // Only a renderer that has claimed this request may dispatch it. A late
      // acknowledgement must lose to fallback, even if the renderer just woke up.
      return new Promise<boolean>((resolve) => {
        const id = randomUUID();
        const timer = setTimeout(() => {
          if (relays.get(targetId)?.id === id) relays.delete(targetId);
          resolve(false);
        }, 350);
        timer.unref();
        const relay: ChiefRelay = {
          id,
          owner,
          sender,
          classic,
          target: prompt.target,
          text: normalizePrompt(prompt.text),
          previousIds: new Set(snapshot?.chiefConversation?.map((message) => message.id)),
          acknowledge(claimed) {
            clearTimeout(timer);
            resolve(claimed);
          },
          claimed: false,
          submitted: false,
          started: false,
          streamed: '',
        };
        relays.set(targetId, relay);
        try {
          owner.send('companion:chief-prompt', { id, ...prompt });
        } catch {
          failRelay(relay, 'Oria Engine connection interrupted.');
        }
      });
    },
    acknowledgeChiefPrompt(owner: WebContents, id: string, status: CompanionChiefPromptAck) {
      const relay = [...relays.values()].find((request) => request.id === id);
      if (!relay || relay.owner !== owner) return false;
      if (status === 'failed' && relay.claimed) {
        failRelay(relay, 'Oria could not send the message. Please try again.');
        return true;
      }
      if (status === 'submitted' && relay.claimed) {
        // Non-Chief turns are tracked by target in the mission snapshot after admission.
        if (relay.target && relay.target.kind !== 'chief') removeRelay(relay);
        else {
          relay.submitted = true;
          if (snapshot) mirrorChiefTurn(snapshot);
        }
        return true;
      }
      if (relay.claimed || status === 'failed' || status === 'submitted') return false;
      if (status === 'unavailable') {
        failRelay(relay, 'Oria Engine is unavailable.');
        return true;
      }
      relay.claimed = true;
      relay.acknowledge(true);
      refreshRelayExpiry(relay);
      return true;
    },
    relayCancelChiefPrompt(target?: CompanionTargetRef): boolean {
      const requested = target ?? selectedTarget;
      const id = companionTargetId(requested);
      const current = relays.get(id);
      const owner = current?.owner ?? readyOwner;
      if (!owner || owner.isDestroyed()) return false;
      const running =
        id === 'chief'
          ? isCompanionTurnRunning(snapshot?.chiefTurnState)
          : snapshot?.targets?.find((entry) => entry.id === id)?.running;
      if (!current && !running) return false;
      if (current) removeRelay(current);
      // Resolving the unclaimed request as handled prevents fallback from starting it.
      if (current && !current.claimed) current.acknowledge(true);
      const cancellationTarget =
        current?.target ?? target ?? (id === 'chief' ? undefined : requested);
      owner.send('companion:cancel-chief-prompt', {
        id: current?.id,
        sessionId: sessionForTarget(requested),
        ...(cancellationTarget && { target: cancellationTarget }),
      });
      return true;
    },
    async relayApprovalAction(action: CompanionApprovalAction): Promise<CompanionMissionOutcome> {
      const main = getMainWindow();
      if (!main || main.isDestroyed() || main.webContents.isDestroyed()) return 'failed';
      const owner = main.webContents;
      const key = missionKey(action.itemId, action.sessionId, action.approvalId);
      const decision = action.action;
      const available = () =>
        snapshot?.items.some(
          (item) =>
            item.id === action.itemId &&
            item.sessionId === action.sessionId &&
            item.approvalId === action.approvalId &&
            (decision === 'inspect'
              ? item.status === 'delivered' || item.status === 'pending-approval'
              : item.status === 'pending-approval' &&
                !!item.approvalId &&
                item.decisions?.includes(decision))
        );
      if ([...missionRequests.values()].some((request) => request.key === key)) return 'busy';
      if (!available()) return 'stale';
      if (decision !== 'inspect' && settled.has(key)) return settled.get(key)!;
      return new Promise((resolve) => {
        const requestId = randomUUID();
        let claimed = false;
        const interrupted = () => finish(claimed ? 'unknown' : 'failed');
        let timer = setTimeout(interrupted, 5_000);
        const finish = (outcome: CompanionMissionOutcome) => {
          if (!missionRequests.delete(requestId)) return;
          clearTimeout(timer);
          owner.removeListener('did-start-loading', interrupted);
          owner.removeListener('destroyed', interrupted);
          if (
            decision !== 'inspect' &&
            claimed &&
            (outcome === 'succeeded' || outcome === 'unknown' || outcome === 'stale')
          ) {
            // A target switch also removes items from the snapshot. Keep a bounded
            // history across switches so a lost receipt cannot re-enable a request.
            settled.set(key, outcome === 'unknown' ? 'unknown' : 'stale');
            if (settled.size > 512) settled.delete(settled.keys().next().value!);
          }
          resolve(outcome);
        };
        missionRequests.set(requestId, {
          owner,
          key,
          claim() {
            if (claimed) return false;
            if (!available()) {
              finish('stale');
              return false;
            }
            claimed = true;
            clearTimeout(timer);
            timer = setTimeout(interrupted, 30_000);
            return true;
          },
          finish(outcome) {
            finish(claimed ? outcome : 'failed');
          },
        });
        owner.once('did-start-loading', interrupted);
        owner.once('destroyed', interrupted);
        try {
          owner.send('companion:approval-action', { ...action, requestId });
        } catch {
          interrupted();
        }
      });
    },
    acknowledgeMissionAction(
      owner: WebContents,
      id: string,
      status: CompanionMissionOutcome | 'claim'
    ) {
      const request = missionRequests.get(id);
      if (!request || request.owner !== owner || getMainWindow()?.webContents !== owner)
        return false;
      if (status === 'claim') return request.claim();
      request.finish(status);
      return true;
    },
  };
}
