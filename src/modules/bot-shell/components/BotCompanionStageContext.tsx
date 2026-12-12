import { LayoutGroup } from 'framer-motion';
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { BotCardView, BotLanguage } from '../model/types';
import { BotOrb } from './BotOrb';

export const COMPANION_JUMP_SPRING = {
  type: 'spring' as const,
  stiffness: 240,
  damping: 26,
  mass: 0.95,
};

interface FlightRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface ActiveFlight {
  id: number;
  bot: BotCardView;
  language: BotLanguage;
  direction: 'to-right' | 'to-left';
  from: FlightRect;
}

interface BotCompanionStageContextValue {
  previewingBotId: string | null;
  flyingBotId: string | null;
  flyingDirection: 'to-right' | 'to-left' | null;
  startPreview: (bot: BotCardView, language: BotLanguage, animate?: boolean) => void;
  stopPreview: (animate?: boolean) => void;
  registerLeftOrb: (botId: string, el: HTMLElement | null) => void;
  registerRightOrb: (el: HTMLElement | null) => void;
}

const BotCompanionStageContext = createContext<BotCompanionStageContextValue>({
  previewingBotId: null,
  flyingBotId: null,
  flyingDirection: null,
  startPreview: () => {},
  stopPreview: () => {},
  registerLeftOrb: () => {},
  registerRightOrb: () => {},
});

function measureRect(el: HTMLElement | null | undefined): FlightRect | null {
  if (!el) return null;
  const orb = el.querySelector<HTMLElement>('.bot-orb--hero') ?? el;
  const r = orb.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function reducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
}

function buildFluidArcKeyframes(
  dx: number,
  dy: number,
  endScale: number,
  arcLift: number,
  tilt: number
): Keyframe[] {
  const steps = 20;
  const keyframes: Keyframe[] = [];
  // Quadratic Bézier control point lifted above the midpoint for a continuous arc.
  const cx = dx * 0.5;
  const cy = dy * 0.5 - arcLift;

  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    // Single continuous cubic ease-out across the entire flight (zero mid-flight velocity stops).
    const t = 1 - (1 - u) ** 3;
    const inv = 1 - t;
    const x = 2 * inv * t * cx + t * t * dx;
    const y = 2 * inv * t * cy + t * t * dy;
    const bell = Math.sin(Math.PI * t);
    const scale = 1 + (endScale - 1) * t + 0.06 * bell;
    const rot = tilt * bell;
    const shadowBlur = Math.round(28 * bell);
    const shadowAlpha = (0.3 * bell).toFixed(3);
    keyframes.push({
      offset: u,
      transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0px) scale(${scale.toFixed(3)}) rotate(${rot.toFixed(2)}deg)`,
      filter:
        shadowBlur > 0
          ? `drop-shadow(0 ${Math.round(14 * bell)}px ${shadowBlur}px rgba(140, 185, 255, ${shadowAlpha}))`
          : 'none',
    });
  }
  return keyframes;
}

export function BotCompanionStageProvider({ children }: { children: ReactNode }) {
  const [previewingBotId, setPreviewingBotId] = useState<string | null>(null);
  const [flight, setFlight] = useState<ActiveFlight | null>(null);
  const previewingBotRef = useRef<{ bot: BotCardView; language: BotLanguage } | null>(null);
  const leftOrbRefs = useRef(new Map<string, HTMLElement>());
  const rightOrbRef = useRef<HTMLElement | null>(null);
  const lastRightRectRef = useRef<FlightRect | null>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const flightSeq = useRef(0);

  const registerLeftOrb = useCallback((botId: string, el: HTMLElement | null) => {
    if (el) leftOrbRefs.current.set(botId, el);
    else leftOrbRefs.current.delete(botId);
  }, []);

  const registerRightOrb = useCallback((el: HTMLElement | null) => {
    rightOrbRef.current = el;
    const rect = measureRect(el);
    if (rect) lastRightRectRef.current = rect;
  }, []);

  const startPreview = useCallback((bot: BotCardView, language: BotLanguage, animate = true) => {
    previewingBotRef.current = { bot, language };
    const from = animate && !reducedMotion() ? measureRect(leftOrbRefs.current.get(bot.id)) : null;
    setPreviewingBotId(bot.id);
    if (from) {
      setFlight({
        id: ++flightSeq.current,
        bot,
        language,
        direction: 'to-right',
        from,
      });
    } else {
      setFlight(null);
    }
  }, []);

  const stopPreview = useCallback((animate = true) => {
    const current = previewingBotRef.current;
    previewingBotRef.current = null;
    const from =
      current && animate && !reducedMotion()
        ? (measureRect(rightOrbRef.current) ?? lastRightRectRef.current)
        : null;
    setPreviewingBotId(null);
    if (current && from) {
      setFlight({
        id: ++flightSeq.current,
        bot: current.bot,
        language: current.language,
        direction: 'to-left',
        from,
      });
    } else {
      setFlight(null);
    }
  }, []);

  // Run the Fluid Arc flight directly via Web Animations API on the mounted portal node.
  // Measuring target in useLayoutEffect avoids any 1-frame blank flash and guarantees
  // compositor-thread playback without React/Framer keyframe restart races.
  useLayoutEffect(() => {
    if (!flight) return;
    let cancelled = false;
    let activeAnim: Animation | null = null;
    let rafId = 0;

    const launch = (attempt: number) => {
      if (cancelled) return;
      const portalEl = portalRef.current;
      const rawTargetEl =
        flight.direction === 'to-right'
          ? (rightOrbRef.current ??
            document.querySelector<HTMLElement>('.bot-drawer-hero-orb-stage'))
          : (leftOrbRefs.current.get(flight.bot.id) ??
            document.querySelector<HTMLElement>(
              '.bot-card--hero .bot-card-orb-stage, .bot-card--hero .bot-orb--hero'
            ));
      const targetEl = rawTargetEl?.querySelector<HTMLElement>('.bot-orb--hero') ?? rawTargetEl;
      const toRect = measureRect(targetEl);
      if (!portalEl || !toRect) {
        if (attempt < 8) {
          rafId = window.requestAnimationFrame(() => launch(attempt + 1));
        } else {
          setFlight((prev) => (prev && prev.id === flight.id ? null : prev));
        }
        return;
      }
      if (flight.direction === 'to-right') {
        lastRightRectRef.current = toRect;
      }

      if (typeof portalEl.animate !== 'function') {
        setFlight((prev) => (prev && prev.id === flight.id ? null : prev));
        return;
      }

      const fromCx = flight.from.left + flight.from.width / 2;
      const fromCy = flight.from.top + flight.from.height / 2;
      const dx = toRect.left + toRect.width / 2 - fromCx;
      const dy = toRect.top + toRect.height / 2 - fromCy;
      const rawScale = flight.from.width > 0 ? toRect.width / flight.from.width : 1;
      const endScale = Math.max(0.45, Math.min(2.2, rawScale));
      const arcLift = Math.min(82, Math.max(42, Math.abs(dx) * 0.095));
      const tilt = flight.direction === 'to-right' ? 6.5 : -6.5;

      activeAnim = portalEl.animate(buildFluidArcKeyframes(dx, dy, endScale, arcLift, tilt), {
        duration: 460,
        easing: 'linear',
        fill: 'forwards',
      });

      const finish = () => {
        if (cancelled) return;
        setFlight((prev) => (prev && prev.id === flight.id ? null : prev));
      };
      activeAnim.onfinish = finish;
      activeAnim.oncancel = finish;
    };

    launch(0);

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      activeAnim?.cancel();
    };
  }, [flight]);

  const value = useMemo(
    () => ({
      previewingBotId,
      flyingBotId: flight ? flight.bot.id : null,
      flyingDirection: flight ? flight.direction : null,
      startPreview,
      stopPreview,
      registerLeftOrb,
      registerRightOrb,
    }),
    [previewingBotId, flight, startPreview, stopPreview, registerLeftOrb, registerRightOrb]
  );

  const portal =
    flight && typeof document !== 'undefined'
      ? createPortal(
          <div
            key={flight.id}
            ref={portalRef}
            className="bot-companion-portal"
            aria-hidden="true"
            style={{
              position: 'fixed',
              left: flight.from.left,
              top: flight.from.top,
              width: flight.from.width,
              height: flight.from.height,
              zIndex: 9500,
              pointerEvents: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transformOrigin: 'center center',
              willChange: 'transform, filter',
            }}
          >
            <BotOrb
              slug={flight.bot.sessionId ? flight.bot.id : flight.bot.profile}
              language={flight.language}
              size="hero"
              showOriaPlanet={
                flight.bot.kind === 'direct' &&
                (flight.bot.profile === null || flight.bot.profile.toLowerCase() === 'default')
              }
              running={flight.bot.running}
              motionState={flight.bot.motionState}
            />
          </div>,
          document.body
        )
      : null;

  return (
    <BotCompanionStageContext.Provider value={value}>
      <LayoutGroup id="bot-companion-stage">{children}</LayoutGroup>
      {portal}
    </BotCompanionStageContext.Provider>
  );
}

export function useBotCompanionStage() {
  return useContext(BotCompanionStageContext);
}
