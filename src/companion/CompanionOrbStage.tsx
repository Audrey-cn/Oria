import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { BellOff } from 'lucide-react';
import { isCompanionTurnRunning } from '../../electron/shared/companion';
import { useReducedMotion } from '../shared/motion/useReducedMotion';
import './companion-orb.css';
import { CompanionPortrait, CompanionGroupStack } from './CompanionPortrait';
import { readDroppedFile, useEnglishUi } from './companionPeek';
import type {
  CompanionLayoutState,
  CompanionMissionSnapshot,
  CompanionTurnState,
} from '../../electron/shared/companion';
import { companionDraftScope } from '../../electron/shared/companion';
type Position = { x: number; y: number };
export interface CompanionDreamBubble {
  id: string;
  text: string;
  sparkId?: string;
}
export function CompanionOrbStage({
  snapshot,
  fallbackTurnState,
  expanded,
  onToggle,
  onRestore,
  onMove,
  onSnap,
  onMenu,
  quietMode = false,
  dreamBubble = null,
  onOpenDreamBubble,
  onMuteDreamToday,
  onHoverChange,
}: {
  snapshot: CompanionMissionSnapshot | null;
  fallbackTurnState?: CompanionTurnState;
  expanded: boolean;
  onToggle: () => void;
  onRestore: () => void;
  onMove: (p: Position) => void;
  onSnap: (p: Position) => void;
  onMenu: () => void;
  quietMode?: boolean;
  dreamBubble?: CompanionDreamBubble | null;
  onOpenDreamBubble?: (sparkId?: string) => void;
  onMuteDreamToday?: () => void;
  onHoverChange?: (hovered: boolean) => void;
}) {
  const en = useEnglishUi();
  const t = (zh: string, english: string) => (en ? english : zh);
  const start = useRef<{ screenX: number; screenY: number; winX: number; winY: number } | null>(
    null
  );
  const moved = useRef(false);
  const frame = useRef<number | null>(null);
  const pending = useRef<Position | null>(null);
  const reducedMotion = useReducedMotion();
  const still = quietMode || reducedMotion || !!snapshot?.theme?.reduceMotion;
  const [entering, setEntering] = useState(true);
  const [dropActive, setDropActive] = useState(false);
  const [dropError, setDropError] = useState('');
  const dropSequence = useRef(0);
  const dropScope = companionDraftScope(snapshot);
  useEffect(
    () => () => {
      dropSequence.current++;
    },
    [dropScope]
  );
  const [delivery, setDelivery] = useState<'lift' | 'shown' | null>(null);
  const [cursorGaze, setCursorGaze] = useState<{ tx: number; ty: number } | null>(null);
  useEffect(() => {
    const api = window.electronAPI?.companion;
    if (still || api?.surface !== 'companion') return;
    const off = api.onCursorGaze?.((gaze) => setCursorGaze(gaze));
    return () => off?.();
  }, [still]);
  const [dismissedBubbleId, setDismissedBubbleId] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dock, setDock] = useState<CompanionLayoutState['dock']>();
  // The native window recesses the docked side off-screen in Peek, so the visible edge is the opposite one.
  const halfHidden = dock?.halfHidden === true;
  const tucked = halfHidden && !hovered && !expanded;
  const peekEdge = dock?.edge === 'left' ? 'right' : 'left';
  useEffect(() => {
    const api = window.electronAPI?.companion;
    if (api?.surface !== 'companion') return;
    let live = true;
    let receivedLayout = false;
    const off = api.onLayoutState?.((layout) => {
      receivedLayout = true;
      if (live) setDock(layout.dock);
    });
    void api
      .getLayoutState?.()
      .then((layout) => {
        if (live && !receivedLayout) setDock(layout.dock);
      })
      .catch(() => {});
    return () => {
      live = false;
      off?.();
    };
  }, []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let entranceFrame: number | undefined;
    const enter = () => {
      setEntering(false);
      if (entranceFrame !== undefined) cancelAnimationFrame(entranceFrame);
      entranceFrame = requestAnimationFrame(() => setEntering(true));
      clearTimeout(timer);
      timer = setTimeout(() => setEntering(false), 380);
    };
    timer = setTimeout(() => setEntering(false), 380);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') enter();
      else setHovered(false);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer);
      if (entranceFrame !== undefined) cancelAnimationFrame(entranceFrame);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  const deliveredId = snapshot?.deliveredCount
    ? (snapshot.items.find((item) => item.status === 'delivered')?.id ?? snapshot.deliveredCount)
    : undefined;
  useEffect(() => {
    if (deliveredId === undefined) {
      setDelivery(null);
      return;
    }
    setDelivery('lift');
    const settle = setTimeout(() => setDelivery('shown'), 900);
    const dismiss = setTimeout(() => setDelivery(null), 6000);
    return () => {
      clearTimeout(settle);
      clearTimeout(dismiss);
    };
  }, [deliveredId]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    []
  );
  useEffect(() => {
    if (!dropError) return;
    const timer = setTimeout(() => setDropError(''), 4000);
    return () => clearTimeout(timer);
  }, [dropError]);
  const activeTarget = snapshot?.targets?.find((target) => target.id === snapshot.activeTargetId);
  const isGroup = activeTarget?.ref.kind === 'group';
  const appearance =
    activeTarget?.ref.kind === 'bot'
      ? activeTarget.appearance
      : (activeTarget?.appearance ?? snapshot?.chiefBotAppearance);
  const turn =
    activeTarget && activeTarget.ref.kind !== 'chief'
      ? snapshot?.activeTargetTurnState
      : (fallbackTurnState ?? snapshot?.chiefTurnState);
  const statusKind = snapshot?.pendingApprovalCount
    ? 'approval'
    : snapshot?.runningCount || isCompanionTurnRunning(turn) || activeTarget?.running
      ? 'running'
      : delivery && deliveredId !== undefined
        ? 'delivered'
        : undefined;
  const motion = still
    ? 'still'
    : statusKind === 'delivered' && delivery !== 'lift'
      ? 'idle'
      : (statusKind ?? 'idle');
  const portraitState =
    motion === 'running' ? (turn?.status === 'streaming' ? 'streaming' : 'working') : 'idle';
  const showLabel = !expanded && !quietMode && !tucked && !dropActive && !dropError;
  const statusText =
    statusKind === 'approval'
      ? t('等待审批', 'Approval')
      : statusKind === 'running'
        ? t('执行中', 'Working')
        : t('已完成', 'Done');
  const dreamId = dreamBubble?.id;
  const showDreamBubble = Boolean(
    dreamId &&
    !isGroup &&
    !snapshot?.activeTargetId?.startsWith('group:') &&
    dreamId !== dismissedBubbleId &&
    showLabel &&
    !dragging &&
    !statusKind
  );
  useEffect(() => {
    if (!showDreamBubble || !dreamId) return;
    // RFC-DREAM-V2: silently retract after 9s with zero sound and zero focus steal.
    const timer = setTimeout(() => setDismissedBubbleId(dreamId), 9000);
    return () => clearTimeout(timer);
  }, [showDreamBubble, dreamId]);

  return (
    <div
      className="companion-stage"
      data-half-hidden={halfHidden || undefined}
      data-peek-edge={halfHidden ? peekEdge : undefined}
      data-motion={motion}
      data-labeled={(showLabel && !!statusKind) || showDreamBubble || undefined}
      onPointerEnter={() => {
        setHovered(true);
        onHoverChange?.(true);
      }}
      onPointerLeave={() => {
        setHovered(false);
        onHoverChange?.(false);
      }}
      onClick={(event) => {
        if (expanded && event.target === event.currentTarget) onToggle();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu();
      }}
    >
      {showLabel && statusKind && (
        <button
          className={`companion-status is-${statusKind}`}
          onClick={onToggle}
          aria-label={statusKind === 'approval' && en ? 'Awaiting approval' : undefined}
        >
          <i aria-hidden="true" />
          <span>{statusText}</span>
        </button>
      )}
      <button
        onDragOver={(event) => {
          event.preventDefault();
          setDropActive(true);
        }}
        onDragLeave={() => setDropActive(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDropActive(false);
          setDropError('');
          if (isGroup || snapshot?.activeTargetId?.startsWith('group:')) {
            setDropError(t('群聊仅支持文字消息', 'Groups support text only'));
            return;
          }
          const sequence = ++dropSequence.current;
          void readDroppedFile(event.dataTransfer)
            .then(async (drop) => {
              if (!drop || sequence !== dropSequence.current) return;
              const api = window.electronAPI?.companion;
              if (
                api?.surface !== 'companion' ||
                !(await api.stageDrop({ ...drop, scope: dropScope }))
              )
                throw new Error(
                  t('对话已切换，请重新拖入', 'Conversation changed. Drop the file again.')
                );
              if (sequence === dropSequence.current) await api.setExpanded(true);
            })
            .catch(() => {
              if (sequence === dropSequence.current)
                setDropError(t('未能附加，请重新拖入', 'Could not attach. Drop the file again.'));
            });
        }}
        className={`companion-orb ${dropActive ? 'is-drop-active' : ''} ${entering && motion === 'idle' ? 'is-entering' : ''} ${halfHidden && hovered && !expanded && !still ? 'is-peek-wake' : ''}`}
        aria-label={activeTarget?.name || appearance?.name || 'Oria'}
        data-turn={turn?.status ?? 'idle'}
        data-held={dragging || undefined}
        data-quiet={quietMode || undefined}
        data-photo={!!appearance?.photoDataUrl || undefined}
        style={
          {
            '--peek-tilt': dock?.edge === 'left' ? '-8deg' : '8deg',
          } as CSSProperties
        }
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          start.current = {
            screenX: e.screenX,
            screenY: e.screenY,
            winX: window.screenX,
            winY: window.screenY,
          };
          moved.current = false;
          setDragging(true);
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          const p = start.current;
          if (!p) return;
          const dx = e.screenX - p.screenX,
            dy = e.screenY - p.screenY;
          if (Math.hypot(dx, dy) <= 4 && !moved.current) return;
          moved.current = true;
          pending.current = { x: Math.round(p.winX + dx), y: Math.round(p.winY + dy) };
          if (frame.current === null)
            frame.current = requestAnimationFrame(() => {
              frame.current = null;
              if (pending.current) onMove(pending.current);
            });
        }}
        onPointerUp={(e) => {
          const p = start.current;
          if (p && moved.current) {
            if (frame.current !== null) cancelAnimationFrame(frame.current);
            frame.current = null;
            pending.current = null;
            onSnap({
              x: Math.round(p.winX + e.screenX - p.screenX),
              y: Math.round(p.winY + e.screenY - p.screenY),
            });
          }
          start.current = null;
          setDragging(false);
        }}
        onPointerCancel={() => {
          if (moved.current && pending.current) {
            onSnap(pending.current);
          }
          start.current = null;
          setDragging(false);
          if (frame.current !== null) cancelAnimationFrame(frame.current);
          frame.current = null;
          pending.current = null;
        }}
        onClick={(e) => {
          if (moved.current || e.detail > 1) return;
          if (showDreamBubble && onOpenDreamBubble && dreamBubble) {
            setDismissedBubbleId(dreamBubble.id);
            onOpenDreamBubble(dreamBubble.sparkId);
          } else onToggle();
        }}
        onDoubleClick={() => {
          if (moved.current) return;
          setEntering(false);
          onRestore();
        }}
      >
        <span className="companion-plinth" aria-hidden="true" />
        <span className="companion-figure" aria-hidden="true" key={deliveredId}>
          {isGroup ? (
            <CompanionGroupStack
              group={activeTarget}
              targets={snapshot?.targets}
              variant="orb"
              state={portraitState}
            />
          ) : (
            <CompanionPortrait
              className="companion-orb-vector"
              appearance={appearance}
              profile={activeTarget?.ref.kind === 'bot' ? activeTarget.ref.profileId : null}
              state={portraitState}
              interactive={!still}
              externalGaze={still ? null : cursorGaze}
            />
          )}
        </span>
      </button>
      {tucked && <i className="companion-peek-arc" aria-hidden="true" />}
      {(dropActive || dropError) && (
        <span className="companion-drop-label" role={dropError ? 'status' : undefined}>
          {dropError || t('松手即看', 'Drop to peek')}
        </span>
      )}
      {showDreamBubble && dreamBubble && (
        <div
          className="companion-dream-bubble"
          role="status"
          aria-live="polite"
          data-companion-dream-bubble
        >
          <button
            type="button"
            className="companion-dream-bubble-body"
            aria-label={dreamBubble.text}
            onClick={(event) => {
              event.stopPropagation();
              setDismissedBubbleId(dreamBubble.id);
              if (onOpenDreamBubble) {
                onOpenDreamBubble(dreamBubble.sparkId);
              } else {
                onToggle();
              }
            }}
          >
            {t('新灵感', 'New idea')}
          </button>
          <button
            type="button"
            className="companion-dream-bubble-mute"
            aria-label={t('今日不再提醒', 'Mute today')}
            title={t('今日不再提醒', 'Mute today')}
            onClick={(event) => {
              event.stopPropagation();
              setDismissedBubbleId(dreamBubble.id);
              onMuteDreamToday?.();
            }}
          >
            <BellOff size={12} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
