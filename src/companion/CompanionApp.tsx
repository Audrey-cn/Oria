import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import {
  isCompanionTurnRunning,
  type CompanionLayoutState,
  type CompanionMissionSnapshot,
  type CompanionTurnState,
} from '../../electron/shared/companion';
import { CompanionOrbStage } from './CompanionOrbStage';
import { CompanionMicroPanel } from './CompanionMicroPanel';
import './companion.css';
import { setReducedMotionPreference } from '../shared/motion/useReducedMotion';
import { applySurfaceMaterial } from '../shared/lib/appTheme';
import { useQuietMode } from './companionPeek';

const DREAM_MUTE_KEY = 'oria.companion.dreamMutedDay';
const dreamDayKey = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
};

function useCompanionState() {
  const surface = window.electronAPI?.companion;
  const api = surface?.surface === 'companion' ? surface : undefined;
  const [layout, setLayout] = useState<CompanionLayoutState>();
  const [snapshot, setSnapshot] = useState<CompanionMissionSnapshot | null>();
  const [fallbackTurnState, setFallbackTurnState] = useState<CompanionTurnState>();

  const { brandTheme, accentPreset, textContrast, surfaceMaterial, reduceMotion } =
    snapshot?.theme ?? {};
  useLayoutEffect(() => {
    if (!brandTheme || !accentPreset || !textContrast || !surfaceMaterial) return;
    const root = document.documentElement;
    root.dataset.brandTheme = brandTheme;
    root.dataset.accentPreset = accentPreset;
    root.dataset.textContrast = textContrast;
    applySurfaceMaterial(surfaceMaterial);
    root.classList.toggle('reduce-motion', !!reduceMotion);
    setReducedMotionPreference(!!reduceMotion);
  }, [brandTheme, accentPreset, textContrast, surfaceMaterial, reduceMotion]);

  const clearFallbackTurnState = useCallback(() => setFallbackTurnState(undefined), []);
  const chiefRunning = isCompanionTurnRunning(snapshot?.chiefTurnState);
  useEffect(() => {
    if (chiefRunning) clearFallbackTurnState();
  }, [chiefRunning, clearFallbackTurnState]);

  useEffect(() => {
    if (!api) return;
    let live = true;
    let receivedMission = false;
    let receivedLayout = false;
    const offMission = api.onMissionState?.((state) => {
      receivedMission = true;
      setSnapshot(state);
    });
    const offLayout = api.onLayoutState?.((state) => {
      receivedLayout = true;
      setLayout(state);
    });
    const offTurnStatus = api.onTurnStatus?.((state) =>
      setFallbackTurnState(state.status === 'idle' ? undefined : state)
    );
    void api.getMissionState?.().then((state) => {
      if (live && !receivedMission) setSnapshot(state);
    });
    void api.getLayoutState?.().then((state) => {
      if (live && !receivedLayout) setLayout(state);
    });
    return () => {
      live = false;
      offMission?.();
      offLayout?.();
      offTurnStatus?.();
    };
  }, [api]);

  const screenReady = snapshot !== undefined || !api?.getMissionState;
  return {
    api,
    layout,
    snapshot: snapshot ?? null,
    screenReady,
    fallbackTurnState,
    clearFallbackTurnState,
  };
}

function useDreamBubble(
  snapshot: CompanionMissionSnapshot | null | undefined,
  api: ReturnType<typeof useCompanionState>['api']
) {
  const [dreamMutedDay, setDreamMutedDay] = useState(() => localStorage.getItem(DREAM_MUTE_KEY));
  const dreamBubble = dreamMutedDay === dreamDayKey() ? null : (snapshot?.dreamBubble ?? null);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === DREAM_MUTE_KEY) setDreamMutedDay(event.newValue);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const muteToday = () => {
    const day = dreamDayKey();
    localStorage.setItem(DREAM_MUTE_KEY, day);
    setDreamMutedDay(day);
    void api?.dismissDreamToday?.();
  };
  return { dreamBubble, muteToday };
}

export function CompanionApp() {
  const { api, layout, snapshot, fallbackTurnState } = useCompanionState();
  const [quietMode] = useQuietMode();
  const { dreamBubble, muteToday } = useDreamBubble(snapshot, api);
  return (
    <main className="companion-root">
      <CompanionOrbStage
        snapshot={snapshot}
        fallbackTurnState={fallbackTurnState}
        quietMode={quietMode}
        dreamBubble={dreamBubble}
        onOpenDreamBubble={() => void api?.setExpanded(true, 'idea')}
        onMuteDreamToday={muteToday}
        onHoverChange={(hovered) => void api?.setOrbHovered?.(hovered)}
        expanded={layout?.expanded ?? false}
        onToggle={() => void api?.setExpanded(!layout?.expanded)}
        onRestore={() => void api?.restoreMain()}
        onMove={(position) => void api?.movePosition(position)}
        onSnap={(position) => void api?.snapToEdge(position)}
        onMenu={() => void api?.showContextMenu()}
      />
    </main>
  );
}

export function CompanionPopoverApp() {
  const { api, layout, snapshot, screenReady, fallbackTurnState, clearFallbackTurnState } =
    useCompanionState();
  const { dreamBubble, muteToday } = useDreamBubble(snapshot, api);
  return (
    <main
      className="companion-root companion-popover"
      data-valign={layout?.verticalAlign ?? 'down'}
      data-edge={layout?.dock.edge ?? 'right'}
      onClick={(event) => {
        if (event.target === event.currentTarget) void api?.setExpanded(false);
      }}
    >
      <CompanionMicroPanel
        snapshot={snapshot}
        fallbackTurnState={fallbackTurnState}
        screenReady={screenReady}
        onSendStart={clearFallbackTurnState}
        expanded={layout?.expanded}
        focusRequest={layout?.focusRequest}
        ideaRequested={layout?.ideaRequested}
        quickShortcut={layout?.quickShortcut}
        onRestore={() => void api?.restoreMain()}
        onClose={() => void api?.setExpanded(false)}
        onSetPinned={(pinned) => void api?.setPinned?.(pinned)}
        dreamBubble={dreamBubble}
        onMuteDreamToday={muteToday}
      />
    </main>
  );
}
