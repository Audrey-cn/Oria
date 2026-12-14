import {
  Activity,
  lazy,
  startTransition,
  Suspense,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../../../stores/useAppStore';
import { BotOrb } from '../components/BotOrb';
import type { BotShell as BotShellComponent, BotShellProps } from '../components/BotShell';
import { ShellModeTabs } from '../components/ShellModeTabs';
import { BotRuntimeProvider } from '../context/BotRuntimeContext';
import type { BotLanguage } from '../model/types';

interface SurfaceFlightRect {
  left: number;
  top: number;
  width: number;
  height: number;
  tilt?: number;
}

interface ChiefSurfaceFlight {
  id: number;
  direction: 'to-bots' | 'to-workbench';
  source: HTMLElement;
  from: SurfaceFlightRect;
}

const BOTS_CHIEF_SELECTORS = [
  '[data-shell-surface="bots"] .bot-drawer-hero[data-bot-chief="true"] .bot-orb--hero',
  '[data-shell-surface="bots"] .bot-card--hero[data-bot-chief="true"] .bot-orb--hero',
  '[data-shell-surface="bots"] .bot-card[data-bot-chief="true"] .bot-orb',
];
const WORKBENCH_CHIEF_SELECTORS = ['[data-shell-surface="workbench"] .bot-orb--hero'];
const FLIGHT_TARGET_WAIT_MS = 450;
const FLIGHT_DURATION_MS = 360;
const FLIGHT_HANDOFF_MS = 80;
const HANDOFF_START = 1 - FLIGHT_HANDOFF_MS / FLIGHT_DURATION_MS;

// Put movement, scale and handoff on the same compositor clock. Sampling
// smoothstep gives both ends zero velocity without reading layout every frame.
function flightFrames(from: SurfaceFlightRect, to: SurfaceFlightRect): Keyframe[] {
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const lift = Math.min(20, Math.abs(dx) * 0.03);
  const steps = 24;
  const frames = Array.from({ length: steps + 1 }, (_, index) => {
    const u = index / steps;
    const t = u * u * (3 - 2 * u);
    const arc = 4 * t * (1 - t);
    const x = dx * t;
    const y = dy * t - lift * arc;
    const sx = 1 + (to.width / from.width - 1) * t;
    const sy = 1 + (to.height / from.height - 1) * t;
    const tilt = (from.tilt ?? 0) * (1 - t) + Math.sign(dx) * 2.2 * arc;
    return {
      transform: `translate3d(${x}px, ${y}px, 0) scale(${sx}, ${sy}) rotate(${tilt}deg)`,
      opacity: 1,
      offset: u * HANDOFF_START,
    };
  });
  return [...frames, { ...frames[steps], offset: 1, opacity: 0 }];
}

// A second mode switch can interrupt the trip. Use the painted pose rather
// than the still-hidden destination. A rotated bounding box alone would
// inflate the portrait on every reversal.
function currentFlightPose(): SurfaceFlightRect | undefined {
  const portal = document.querySelector<HTMLElement>(
    '.bot-companion-portal[data-flight-direction]'
  );
  if (!portal || portal.style.visibility !== 'visible') return;
  const style = getComputedStyle(portal);
  if (!style.transform || style.transform === 'none' || Number(style.opacity) === 0) return;
  // Hold this frame until the new React surface commits and takes over.
  portal.getAnimations()[0]?.pause();
  const matrix = new DOMMatrixReadOnly(style.transform);
  const bounds = portal.getBoundingClientRect();
  const width = parseFloat(style.width) * Math.hypot(matrix.a, matrix.c);
  const height = parseFloat(style.height) * Math.hypot(matrix.b, matrix.d);
  return {
    left: bounds.left + (bounds.width - width) / 2,
    top: bounds.top + (bounds.height - height) / 2,
    width,
    height,
    tilt: (Math.atan2(-matrix.c, matrix.a) * 180) / Math.PI,
  };
}

function measureVisibleElement(
  selectors: readonly string[]
): { el: HTMLElement; rect: SurfaceFlightRect } | null {
  if (typeof document === 'undefined') return null;
  // A comma-separated query returns DOM order, so measure each surface in priority order.
  for (const selector of selectors) {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el.closest('[aria-hidden="true"], [inert], [hidden]')) continue;
      const visual = el.querySelector('.object-companion, .bot-orb-photo') ?? el;
      const r = visual.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;

      // The portal is fixed in the viewport, so both rectangles use viewport coordinates.
      return { el, rect: r };
    }
  }
  return null;
}

function ChiefSurfaceFlightPortal({
  flight,
  language,
  onDone,
}: {
  flight: ChiefSurfaceFlight | null;
  language: BotLanguage;
  onDone: () => void;
}) {
  const portalRef = useRef<HTMLDivElement | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useLayoutEffect(() => {
    if (!flight) return;
    const portalEl = portalRef.current;
    if (!portalEl) return;
    let cancelled = false;
    let rafId = 0;
    let activeAnim: Animation | null = null;
    let targetAnim: Animation | undefined;
    let layoutObserver: ResizeObserver | undefined;

    const targetSelectors =
      flight.direction === 'to-bots' ? BOTS_CHIEF_SELECTORS : WORKBENCH_CHIEF_SELECTORS;
    const deadline = performance.now() + FLIGHT_TARGET_WAIT_MS;

    const tryLaunch = () => {
      if (cancelled) return;
      if (performance.now() >= deadline) {
        onDoneRef.current();
        return;
      }
      const hit = measureVisibleElement(targetSelectors);
      if (!hit) {
        rafId = window.requestAnimationFrame(tryLaunch);
        return;
      }
      if (typeof portalEl.animate !== 'function') {
        onDoneRef.current();
        return;
      }

      const timing = { duration: FLIGHT_DURATION_MS, easing: 'linear', fill: 'forwards' } as const;
      portalEl.dataset.flightCompact = String(hit.rect.width <= 72);
      activeAnim = portalEl.animate(flightFrames(flight.from, hit.rect), timing);
      // When the app starts in Bots, Workbench measures its columns for the
      // first time during this commit. Resolve the final portrait in the
      // pre-paint resize pass, including a possible 90px → 72px breakpoint.
      const welcome = hit.el.closest('[data-oria-core-welcome]');
      if (welcome && typeof ResizeObserver !== 'undefined') {
        layoutObserver = new ResizeObserver(() => {
          if (cancelled || !targetAnim) return;
          const landing = measureVisibleElement(targetSelectors);
          if (!landing || landing.el !== hit.el) {
            activeAnim?.cancel();
            return;
          }
          const effect = activeAnim?.effect;
          if (effect instanceof KeyframeEffect) {
            portalEl.dataset.flightCompact = String(landing.rect.width <= 72);
            effect.setKeyframes(flightFrames(flight.from, landing.rect));
          }
        });
        layoutObserver.observe(welcome);
      }
      // Leave the last opacity implicit so the handoff fades to the live gateway
      // style, even when React changes it mid-flight.
      targetAnim = hit.el.animate(
        [
          { opacity: 0, offset: 0 },
          { opacity: 0, offset: HANDOFF_START },
        ],
        { ...timing, fill: 'backwards' }
      );
      flight.source.dataset.chiefFlightSource = '';
      portalEl.style.visibility = 'visible';

      const finish = () => {
        if (cancelled || !targetAnim) return;
        window.cancelAnimationFrame(rafId);
        layoutObserver?.disconnect();
        targetAnim.cancel();
        targetAnim = undefined;
        rafId = window.requestAnimationFrame(() => {
          if (cancelled) return;
          portalEl.style.visibility = 'hidden';
          onDoneRef.current();
        });
      };
      activeAnim.onfinish = finish;
      activeAnim.oncancel = finish;
    };

    tryLaunch();
    return () => {
      cancelled = true;
      delete flight.source.dataset.chiefFlightSource;
      if (rafId) window.cancelAnimationFrame(rafId);
      layoutObserver?.disconnect();
      activeAnim?.cancel();
      targetAnim?.cancel();
      portalEl.style.visibility = 'hidden';
    };
  }, [flight]);

  if (!flight || typeof document === 'undefined') return null;

  return createPortal(
    <div
      key={flight.id}
      ref={portalRef}
      className="bot-companion-portal"
      data-flight-direction={flight.direction}
      aria-hidden="true"
      style={{
        position: 'fixed',
        visibility: 'hidden',
        left: flight.from.left,
        top: flight.from.top,
        width: flight.from.width,
        height: flight.from.height,
        zIndex: 9600,
        pointerEvents: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        transformOrigin: 'center center',
        willChange: 'transform, opacity',
      }}
    >
      <BotOrb
        slug={null}
        size="hero"
        showOriaPlanet
        frameless
        animated={false}
        language={language}
      />
    </div>,
    document.body
  );
}

let loadedBotShell: typeof BotShellComponent | undefined;
let botShellImport: Promise<{ default: typeof BotShellComponent }> | undefined;

export const preloadBotShell = () =>
  (botShellImport ??= import('../components/BotShell').then(
    ({ BotShell }) => {
      loadedBotShell = BotShell;
      return { default: BotShell };
    },
    (error: unknown) => {
      botShellImport = undefined;
      throw error;
    }
  ));
const LazyBotShell = lazy(preloadBotShell);

function BotsSurface({ isVisible = true, ...props }: BotShellProps) {
  // React.lazy suspends on its first render even after a successful preload.
  // Keep the chosen component stable if the import completes during a cold visit.
  const [BotShell] = useState(() => loadedBotShell ?? LazyBotShell);
  const surfaceRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!isVisible) return;
    surfaceRef.current
      ?.querySelector<HTMLButtonElement>('[data-shell-mode-toggle="workbench"]')
      ?.focus();
  }, [isVisible]);

  return (
    <div
      ref={surfaceRef}
      className="shell-mode-surface h-screen overflow-hidden bg-transparent text-text-100"
      data-shell-surface="bots"
      aria-hidden={!isVisible}
      inert={!isVisible}
    >
      <BotShell {...props} isVisible={isVisible} />
    </div>
  );
}

export interface UseBotShellModeOptions {
  runtimeNeedsRepair?: boolean;
  prerenderBots?: boolean;
  deferToParentSuspense?: boolean;
  onOpenSettings?: () => void;
  onInspectInWorkbench?: (sessionId: string) => void;
  userAvatar?: string;
  userName?: string;
}

export type BotShellModeOptions = UseBotShellModeOptions;

export interface BotShellTarget {
  botId?: string;
  groupId?: string;
  drawerTab: 'tasks' | 'chat';
}

/** Keep the host's hooks mounted while switching its visible shell surface. */
export function useBotShellMode(language: BotLanguage, options?: UseBotShellModeOptions) {
  const pendingSpace = useAppStore((s) => s.pendingLaunchTask?.space);
  const coachmarkDismissed = useAppStore((s) => s.settings.onboardingCoachmarkDismissed);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [{ isBotsMode, hasVisitedBots }, setMode] = useState(() => {
    // Renderer startup hydrates settings before mounting the shell.
    const { defaultLandingMode } = useAppStore.getState().settings;
    const startsInBots = (pendingSpace ?? defaultLandingMode) === 'bots';
    return { isBotsMode: startsInBots, hasVisitedBots: startsInBots };
  });
  const toggleRef = useRef<HTMLButtonElement>(null);
  const hasSwitched = useRef(false);
  const flightSeq = useRef(0);
  const [chiefRevealRequest, setChiefRevealRequest] = useState(0);
  const [pendingBotTarget, setPendingBotTarget] = useState<BotShellTarget | null>(null);
  const [surfaceFlight, setSurfaceFlight] = useState<ChiefSurfaceFlight | null>(null);
  const clearSurfaceFlight = useCallback(() => setSurfaceFlight(null), []);
  const setIsBotsMode = useCallback((bots: boolean) => {
    startTransition(() => {
      setMode((mode) =>
        mode.isBotsMode === bots
          ? mode
          : { isBotsMode: bots, hasVisitedBots: mode.hasVisitedBots || bots }
      );
    });
  }, []);

  // Any user-driven mode switch permanently retires the one-time coachmark and
  // launches a continuous Chief orb flight when transitioning between Workbench
  // empty state and Bot Shell's top-left Chief spotlight.
  const switchMode = useCallback(
    (bots: boolean) => {
      const reduced =
        typeof window !== 'undefined' &&
        (document.documentElement.classList.contains('reduce-motion') ||
          Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches));
      startTransition(() => {
        if (bots !== isBotsMode) {
          const hit = reduced
            ? null
            : measureVisibleElement(bots ? WORKBENCH_CHIEF_SELECTORS : BOTS_CHIEF_SELECTORS);
          setSurfaceFlight(
            hit
              ? {
                  id: ++flightSeq.current,
                  direction: bots ? 'to-bots' : 'to-workbench',
                  source: hit.el,
                  from: currentFlightPose() ?? hit.rect,
                }
              : null
          );
        }
        setIsBotsMode(bots);
      });
      if (coachmarkDismissed === false) updateSettings({ onboardingCoachmarkDismissed: true });
    },
    [coachmarkDismissed, isBotsMode, setIsBotsMode, updateSettings]
  );
  const openBotTarget = useCallback(
    (target: BotShellTarget) => {
      startTransition(() => {
        setPendingBotTarget(target);
        switchMode(true);
      });
    },
    [switchMode]
  );
  const consumeBotTarget = useCallback((target?: BotShellTarget) => {
    setPendingBotTarget((pending) => (target && pending !== target ? pending : null));
  }, []);

  useLayoutEffect(
    () =>
      window.electronAPI?.notifications?.onSwitchMode?.((mode) => {
        startTransition(() => {
          setIsBotsMode(mode === 'bots');
          if (mode === 'bots') setChiefRevealRequest((request) => request + 1);
        });
      }),
    [setIsBotsMode]
  );

  useLayoutEffect(() => {
    if (pendingSpace) setIsBotsMode(pendingSpace === 'bots');
  }, [pendingSpace, setIsBotsMode]);

  useLayoutEffect(() => {
    if (isBotsMode) {
      hasSwitched.current = true;
    } else if (hasSwitched.current) {
      toggleRef.current?.focus();
    }
  }, [isBotsMode]);

  const { deferToParentSuspense, prerenderBots, runtimeNeedsRepair, ...surfaceOptions } =
    options ?? {};
  const showBotsSurface = isBotsMode && !runtimeNeedsRepair;
  const surface =
    hasVisitedBots || prerenderBots ? (
      <BotsSurface
        language={language}
        onSwitchToWorkbench={() => switchMode(false)}
        {...surfaceOptions}
        isVisible={showBotsSurface}
        chiefRevealRequest={chiefRevealRequest}
        pendingBotTarget={pendingBotTarget}
        consumeBotTarget={consumeBotTarget}
        onInspectInWorkbench={
          surfaceOptions.onInspectInWorkbench
            ? (sessionId) => {
                surfaceOptions.onInspectInWorkbench?.(sessionId);
                switchMode(false);
              }
            : undefined
        }
      />
    ) : null;

  // Prepare the first frame at background priority without running hidden
  // DOM effects, focusing controls or starting a remote screen. After the
  // first visit keep the normal live surface and its conversation state.
  const bots =
    prerenderBots || runtimeNeedsRepair ? (
      <Activity mode={hasVisitedBots && !runtimeNeedsRepair ? 'visible' : 'hidden'}>
        {surface}
      </Activity>
    ) : (
      surface
    );

  return {
    isBotsMode,
    showBotsSurface,
    pendingBotTarget,
    openBotTarget,
    consumeBotTarget,
    switchToBots: (target?: BotShellTarget) => {
      // This callback also serves as a button click handler.
      if (target?.drawerTab === 'tasks' || target?.drawerTab === 'chat') openBotTarget(target);
      else switchMode(true);
    },
    modeToggle: (
      <ShellModeTabs
        ref={toggleRef}
        mode="workbench"
        language={language}
        onSelect={(mode) => switchMode(mode === 'bots')}
      />
    ),
    botsSurface: (
      <BotRuntimeProvider language={language} isBotsMode={showBotsSurface}>
        {bots && !deferToParentSuspense ? (
          <Suspense
            fallback={
              showBotsSurface ? (
                <div aria-busy="true" className="h-screen bg-[var(--oria-surface-canvas)]" />
              ) : null
            }
          >
            {bots}
          </Suspense>
        ) : (
          bots
        )}
        <ChiefSurfaceFlightPortal
          flight={runtimeNeedsRepair ? null : surfaceFlight}
          language={language}
          onDone={clearSurfaceFlight}
        />
      </BotRuntimeProvider>
    ),
  };
}

// Keep the loader accessible through the bot-shell public entry.
useBotShellMode.preload = preloadBotShell;
