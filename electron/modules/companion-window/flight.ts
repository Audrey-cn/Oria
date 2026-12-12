import { BrowserWindow, screen } from 'electron';
import type { Point, Rectangle } from 'electron';

const ORB_RADIUS = 48;
const GENIE_PEAK_MS = 190;
const GENIE_DURATION_MS = 380;
const GENIE_DONE_MS = 400;
const GENIE_START_TIMEOUT_MS = 1200;
const HERO_LOOKUP_TIMEOUT_MS = 1200;
const CROUCH_MS = 70;
const LEAP_END_MS = 370;
const BLOOM_START_MS = 240;
const SPRITE_FADE_END_MS = 410;
const HOME_DIVE_HANDOFF_MS = 440;
const HOME_DIVE_PAINT_TIMEOUT_MS = 180;
const HOME_DIVE_DISSOLVE_MS = 100;
const NATIVE_CROUCH_MS = 65;
const NATIVE_FLIGHT_END_MS = 380;
const FRAME_MS = 16;
const OVERLAY_URL = `data:text/html;charset=utf-8,${encodeURIComponent(
  `<!doctype html><html style="background:transparent!important;background-color:transparent!important"><head><meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src data:;style-src 'unsafe-inline'"></head><body style="margin:0;overflow:hidden;background:transparent!important;background-color:transparent!important"></body></html>`
)}`;
const WAIT_FOR_PAINT =
  'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))';
const WAIT_FOR_FRAME = 'new Promise(resolve => requestAnimationFrame(() => resolve()))';

type DockEdge = 'left' | 'right';
type HeroRect = { left: number; top: number; width: number; height: number };
type Hero = { center: Point; size: number };
type MainFrame = { snapshot: string; mainBounds: Rectangle; hero?: Hero };
const collapseFrames = new WeakMap<BrowserWindow, MainFrame>();
let motionOverlay: BrowserWindow | undefined;
let motionOverlayReady: Promise<void> | undefined;

function locateHero(main: BrowserWindow, rect?: HeroRect | null): Hero | undefined {
  if (!rect || rect.width <= 0 || rect.height <= 0) return;
  const { x, y } = main.getContentBounds();
  const zoom = main.webContents.getZoomFactor();
  return {
    center: {
      x: x + (rect.left + rect.width / 2) * zoom,
      y: y + (rect.top + rect.height / 2) * zoom,
    },
    size: Math.min(rect.width, rect.height) * zoom,
  };
}

async function captureMainFrame(
  main: BrowserWindow,
  stayHidden = false
): Promise<MainFrame | undefined> {
  const mainBounds = main.getBounds();
  const image = await main.webContents.capturePage(undefined, { stayHidden });
  if (image.isEmpty()) return;
  const resized =
    image.getSize().width > 1600 ? image.resize({ width: 1600, quality: 'good' }) : image;
  const snapshot = 'data:image/jpeg;base64,' + resized.toJPEG(88).toString('base64');
  return { snapshot, mainBounds };
}

export function quadraticBezierPoint(p0: Point, p1: Point, p2: Point, t: number): Point {
  const remaining = 1 - t;
  return {
    x: remaining ** 2 * p0.x + 2 * remaining * t * p1.x + t ** 2 * p2.x,
    y: remaining ** 2 * p0.y + 2 * remaining * t * p1.y + t ** 2 * p2.y,
  };
}

export function computeLeapArc(
  start: Point,
  target: Point,
  liftPx = 110
): { p0: Point; p1: Point; p2: Point } {
  const apex = Math.min(start.y, target.y) - liftPx;
  // The vertical Bézier is tangent to the horizontal line through the apex.
  const controlY = apex - Math.sqrt((start.y - apex) * (target.y - apex));
  return {
    p0: start,
    p1: { x: (start.x + target.x) / 2, y: controlY },
    p2: target,
  };
}

function createMotionOverlay(workArea: Rectangle) {
  const window = new BrowserWindow({
    ...workArea,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    paintWhenInitiallyHidden: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.setIgnoreMouseEvents(true);
  window.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
  window.setAlwaysOnTop(true, 'screen-saver');
  window.webContents.on('render-process-gone', () => {
    if (motionOverlay === window) motionOverlayReady = undefined;
  });
  window.once('closed', () => {
    if (motionOverlay !== window) return;
    motionOverlay = undefined;
    motionOverlayReady = undefined;
  });
  return window;
}

export async function prewarmMotionOverlay(workArea: Rectangle): Promise<BrowserWindow> {
  const window = (motionOverlay ??= createMotionOverlay(workArea));
  const ready = (motionOverlayReady ??= window.loadURL(OVERLAY_URL));
  try {
    await ready;
  } catch (error) {
    if (motionOverlayReady === ready) motionOverlayReady = undefined;
    throw error;
  }
  if (motionOverlayReady !== ready) throw new Error('Motion overlay became unavailable');
  return window;
}

export function destroyMotionOverlay(): void {
  motionOverlay?.destroy();
}

function hideMotionOverlay(window: BrowserWindow, onUnavailable: () => void): void {
  if (window.isDestroyed()) return;
  window.removeListener('closed', onUnavailable);
  window.webContents.removeListener('render-process-gone', onUnavailable);
  window.hide();
  if (!motionOverlayReady) return;
  void window.webContents
    .executeJavaScript(
      `document.body.replaceChildren();
      delete window.startSuction;
      delete window.startHomeDive;
      delete window.finishHomeDive;`
    )
    .catch(() => {});
}

function genieScript(payload: {
  snapshot: string;
  bounds: Rectangle;
  anchor: Point;
  accentColor: string;
}) {
  return `(async ({ snapshot, bounds, anchor, accentColor }) => {
    const { x, y, width, height } = bounds;
    const color = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(accentColor)
      ? accentColor : '#c4b7fb';
    const frame = document.createElement('div');
    const still = new Image();
    const ring = document.createElement('div');
    frame.style.cssText = \`position:absolute;left:\${x}px;top:\${y}px;width:\${width}px;height:\${height}px;will-change:transform,opacity\`;
    still.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    still.src = snapshot;
    ring.style.cssText = \`position:absolute;left:\${anchor.x - ${ORB_RADIUS}}px;top:\${anchor.y - ${ORB_RADIUS}}px;width:96px;height:96px;box-sizing:border-box;border:2px solid \${color};border-radius:50%;box-shadow:0 0 20px \${color},inset 0 0 14px \${color};opacity:0\`;
    frame.append(still);
    document.body.append(frame, ring);

    const dx = anchor.x - (x + width / 2);
    const dy = anchor.y - (y + height / 2);
    const direction = Math.sign(dx) || 1;
    const bow = Math.min(85, Math.abs(dx) * 0.25 + Math.abs(dy) * 0.12);
    const stripCount = 24;
    const stripHeight = height / stripCount;
    const samples = Array.from({ length: 17 }, (_, i) => i / 16);
    const timing = { duration: ${GENIE_DURATION_MS}, fill: 'forwards' };
    const strips = [];
    for (let i = 0; i < stripCount; i++) {
      const strip = document.createElement('div');
      strip.style.cssText = \`position:absolute;width:100%;top:\${i * stripHeight}px;height:\${stripHeight + (i < stripCount - 1 ? 0.5 : 0)}px;background-size:\${width}px \${height}px;background-repeat:no-repeat;background-position-y:\${-i * stripHeight}px;will-change:transform\`;
      strip.style.backgroundImage = 'url("' + snapshot + '")';
      frame.insertBefore(strip, still);
      strips.push(strip);
    }

    window.startSuction = () => {
      frame.animate(samples.map((t) => {
        const travel = t * (2 - t);
        const curve = Math.sin(Math.PI * travel);
        const scale = 1 - 0.94 * travel;
        const tx = dx * travel + direction * bow * 0.4 * curve;
        const ty = dy * travel - bow * curve;
        return {
          transform: 'translate3d(' + tx + 'px,' + ty + 'px,0) perspective(950px) rotateY(' +
            (-direction * 27 * curve) + 'deg) skewX(' + (direction * 9 * curve) +
            'deg) scale(' + scale + ')',
          opacity: t < 0.82 ? 1 : (1 - t) / 0.18,
        };
      }), timing);

      // Pull the rows nearest the orb in first and bow their centers into the funnel.
      strips.forEach((strip, i) => {
        const row = (i + 0.5) / stripCount;
        const near = dy < 0 ? 1 - row : row;
        strip.animate(samples.map((t) => {
          const bend = Math.sin(Math.PI * t);
          const pull = direction * width * 0.27 * bend * near ** 2;
          const taper = 1 - 0.72 * bend * near ** 1.4;
          return { transform: 'translate3d(' + pull + 'px,0,0) scaleX(' + taper + ')' };
        }), timing);
      });
      still.remove();

      ring.animate([
        { transform: 'scale(0.35)', opacity: 0, offset: 0 },
        { transform: 'scale(0.55)', opacity: 0.25, offset: 0.35 },
        { transform: 'scale(1)', opacity: 1, offset: ${GENIE_PEAK_MS / GENIE_DURATION_MS} },
        { transform: 'scale(1.65)', opacity: 0, offset: 1 },
      ], timing);
    };

    await still.decode();
  })(${JSON.stringify(payload)})`;
}

export function playGenieSuctionOverlay({
  main,
  targetOrbBounds,
  accentColor,
  onPeak,
  onDone,
  signal,
}: {
  main: BrowserWindow;
  targetOrbBounds: Rectangle;
  accentColor: string;
  onPeak: () => void;
  onDone: () => void;
  signal?: AbortSignal;
}): void {
  if (signal?.aborted) return;
  collapseFrames.delete(main);
  let overlay: BrowserWindow | undefined;
  let finished = false;
  let peaked = false;
  let mainHidden = false;
  let peakTimer: ReturnType<typeof setTimeout> | undefined;
  let endTimer: ReturnType<typeof setTimeout> | undefined;
  const startupTimer = setTimeout(fallback, GENIE_START_TIMEOUT_MS);

  function peak() {
    if (peaked) return;
    peaked = true;
    onPeak();
  }

  function cleanup() {
    finished = true;
    clearTimeout(startupTimer);
    clearTimeout(peakTimer);
    clearTimeout(endTimer);
    signal?.removeEventListener('abort', cleanup);
    main.removeListener('closed', finish);
    if (overlay) hideMotionOverlay(overlay, fallback);
  }

  function finish() {
    if (finished) return;
    cleanup();
    onDone();
  }

  function fallback() {
    if (finished) return;
    if (!main.isDestroyed()) {
      peak();
      if (!finished && !mainHidden) main.hide();
    }
    finish();
  }

  signal?.addEventListener('abort', cleanup, { once: true });
  main.once('closed', finish);

  async function start() {
    if (main.isDestroyed()) return finish();
    const frame = await captureMainFrame(main);
    if (finished) return;
    if (!frame) return fallback();

    const { snapshot, mainBounds } = frame;
    collapseFrames.set(main, frame);
    void main.webContents
      .executeJavaScript(`(${READ_HERO})()`)
      .then((rect: HeroRect | null) => {
        if (!main.isDestroyed() && collapseFrames.get(main) === frame)
          frame.hero = locateHero(main, rect);
      })
      .catch(() => {});
    const { workArea } = screen.getDisplayMatching(mainBounds);
    const window = await prewarmMotionOverlay(workArea);
    if (finished) return;
    overlay = window;
    window.setBounds(workArea);
    window.webContents.once('render-process-gone', fallback);
    window.once('closed', fallback);

    await window.webContents.executeJavaScript(
      genieScript({
        snapshot,
        bounds: { ...mainBounds, x: mainBounds.x - workArea.x, y: mainBounds.y - workArea.y },
        anchor: {
          x: targetOrbBounds.x + targetOrbBounds.width / 2 - workArea.x,
          y: targetOrbBounds.y + targetOrbBounds.height / 2 - workArea.y,
        },
        accentColor,
      })
    );
    if (finished) return;

    window.showInactive();
    await window.webContents.executeJavaScript(WAIT_FOR_FRAME);
    if (finished) return;

    clearTimeout(startupTimer);
    main.hide();
    mainHidden = true;
    peakTimer = setTimeout(peak, GENIE_PEAK_MS);
    endTimer = setTimeout(finish, GENIE_DONE_MS);
    await window.webContents.executeJavaScript('window.startSuction()');
  }

  void start().catch(fallback);
}

const READ_HERO = `(scroll = false) => {
  const selectors = [
    '.bot-drawer-hero .bot-orb--hero',
    '.bot-card--hero .bot-orb--hero',
    '[data-shell-surface="workbench"] .bot-orb--hero',
    '.bot-group-avatar--hero',
  ];
  let hero = null;
  for (const selector of selectors) {
    const candidates = document.querySelectorAll(selector);
    for (const candidate of candidates) {
      if (candidate.closest('[aria-hidden="true"], [inert], [hidden]')) continue;
      if (!candidate.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) continue;
      const r = candidate.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        hero = candidate;
        break;
      }
    }
    if (hero) break;
  }
  if (!hero) return null;
  if (scroll) hero.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const { left, top, width, height } = hero.getBoundingClientRect();
  const cx = left + width / 2;
  const cy = top + height / 2;
  return width > 0 && height > 0 && cx >= 0 && cx < innerWidth && cy >= 0 && cy < innerHeight
    ? { left, top, width, height } : null;
}`;

const FIND_HERO = `new Promise(resolve => {
  const deadline = performance.now() + ${HERO_LOOKUP_TIMEOUT_MS};
  const readHero = ${READ_HERO};
  function measure() {
    const rect = readHero(true);
    if (rect || performance.now() >= deadline) resolve(rect);
    else requestAnimationFrame(measure);
  }
  // Allow the mode switch to commit, including a lazily mounted Bot Studio.
  requestAnimationFrame(() => requestAnimationFrame(measure));
})`;

export function notifyHomeDive(main: BrowserWindow, edge: DockEdge, signal?: AbortSignal): void {
  const notify = () => {
    if (!signal?.aborted && !main.isDestroyed() && !main.webContents.isDestroyed()) {
      main.webContents.send('companion:home-dive', { edge });
    }
  };
  if (main.isDestroyed() || main.webContents.isDestroyed()) return;
  if (main.webContents.isLoadingMainFrame()) main.webContents.once('did-finish-load', notify);
  else notify();
}

function animateOnInterval(duration: number, draw: (t: number) => void, onDone: () => void) {
  const start = performance.now();
  const frames = setInterval(
    () => draw(Math.min(1, (performance.now() - start) / duration)),
    FRAME_MS
  );
  const end = setTimeout(() => {
    clearInterval(frames);
    draw(1);
    onDone();
  }, duration);
  return () => {
    clearInterval(frames);
    clearTimeout(end);
  };
}

function homeDiveScript(payload: {
  spriteSnapshot: string;
  bloom?: MainFrame;
  arc: ReturnType<typeof computeLeapArc>;
  orbWidth: number;
  orbHeight: number;
  heroSize: number;
}) {
  return `(async ({ spriteSnapshot, bloom, arc: { p0, p1, p2 }, orbWidth, orbHeight, heroSize }) => {
    const surface = document.createElement('div');
    surface.style.cssText = 'position:absolute;inset:0;will-change:opacity';
    document.body.append(surface);
    let frame;
    if (bloom) {
      const { x, y, width, height } = bloom.mainBounds;
      frame = new Image();
      frame.style.cssText = \`position:absolute;left:\${x}px;top:\${y}px;width:\${width}px;height:\${height}px;transform-origin:\${p2.x - x}px \${p2.y - y}px;transform:scale(0.18);opacity:0;will-change:transform,opacity\`;
      frame.src = bloom.snapshot;
      surface.append(frame);
    }

    const sprite = new Image();
    sprite.style.cssText = \`position:absolute;left:\${-orbWidth / 2}px;top:\${-orbHeight / 2}px;width:\${orbWidth}px;height:\${orbHeight}px;will-change:transform,opacity\`;
    sprite.src = spriteSnapshot;
    surface.append(sprite);
    const ease = (t) => t * t * (3 - 2 * t);
    const mix = (a, b, t) => a + (b - a) * t;
    const pose = (x, y, tilt, sx, sy) => {
      sprite.style.transform = \`translate3d(\${x}px,\${y}px,0) rotate(\${tilt}rad) scale(\${sx},\${sy})\`;
    };
    pose(p0.x, p0.y, 0, 1, 1);

    await Promise.all([
      sprite.decode(),
      frame?.decode().catch(() => {
        frame.remove();
        frame = undefined;
      }),
    ]);
    await ${WAIT_FOR_PAINT};

    window.startHomeDive = () => new Promise(resolve => {
      let started;
      function draw(now) {
        if (!surface.isConnected) return resolve();
        if (started === undefined) {
          started = now;
          const animation = frame?.animate([
            { transform: 'scale(0.18)', opacity: 0 },
            { transform: 'scale(1)', opacity: 1 },
          ], {
            delay: ${BLOOM_START_MS},
            duration: ${HOME_DIVE_HANDOFF_MS - BLOOM_START_MS},
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'both',
          });
          if (animation) animation.startTime = now;
        }
        const elapsed = now - started;
        if (elapsed < ${CROUCH_MS}) {
          const squat = ease(elapsed / ${CROUCH_MS});
          pose(p0.x, p0.y + 4 * squat, 0, 1 + 0.14 * squat, 1 - 0.16 * squat);
        } else {
          const progress = Math.min(1, (elapsed - ${CROUCH_MS}) / ${LEAP_END_MS - CROUCH_MS});
          const t = ease(progress);
          const remaining = 1 - t;
          const x = remaining ** 2 * p0.x + 2 * remaining * t * p1.x + t ** 2 * p2.x;
          const y = remaining ** 2 * p0.y + 2 * remaining * t * p1.y + t ** 2 * p2.y;
          const dx = remaining * (p1.x - p0.x) + t * (p2.x - p1.x);
          const dy = remaining * (p1.y - p0.y) + t * (p2.y - p1.y);
          const tilt = Math.atan2(dy, Math.abs(dx)) * (Math.sign(dx) || 1) *
            Math.sin(Math.PI * progress) * 0.32;
          const release = 1 - ease(Math.min(1, progress / 0.22));
          const size = progress < 0.5
            ? mix(orbWidth, 118, ease(progress * 2))
            : mix(118, heroSize, ease(progress * 2 - 1));
          const scale = size / orbWidth;
          pose(x, y + 4 * release, tilt, scale * (1 + 0.14 * release), scale * (1 - 0.16 * release));
          if (frame && elapsed >= ${LEAP_END_MS}) {
            const fade = Math.min(1, (elapsed - ${LEAP_END_MS}) / ${SPRITE_FADE_END_MS - LEAP_END_MS});
            sprite.style.opacity = String(1 - ease(fade));
          }
        }
        if (elapsed < ${HOME_DIVE_HANDOFF_MS}) requestAnimationFrame(draw);
        else resolve();
      }
      requestAnimationFrame(draw);
    });

    window.finishHomeDive = () => surface.animate(
      [{ opacity: 1 }, { opacity: 0 }],
      { duration: ${HOME_DIVE_DISSOLVE_MS}, fill: 'forwards' }
    ).finished.then(() => {});

  })(${JSON.stringify(payload)})`;
}

export function playHomeDiveFlight({
  main,
  companion,
  dockEdge,
  onLanded,
  dockedBounds = companion.getBounds(),
  signal,
}: {
  main: BrowserWindow;
  companion: BrowserWindow;
  dockEdge: DockEdge;
  onLanded: () => void;
  dockedBounds?: Rectangle;
  signal?: AbortSignal;
}): void {
  if (signal?.aborted) return;
  let finished = false;
  let mainRevealed = false;
  let companionHidden = false;
  let restoreThrottling = false;
  let overlay: BrowserWindow | undefined;
  let stopFlight: (() => void) | undefined;
  let crouchTimer: ReturnType<typeof setTimeout> | undefined;
  let lookupTimer: ReturnType<typeof setTimeout> | undefined;
  let overlayTimer: ReturnType<typeof setTimeout> | undefined;

  function cleanup() {
    finished = true;
    signal?.removeEventListener('abort', cleanup);
    main.removeListener('closed', land);
    companion.removeListener('closed', land);
    stopFlight?.();
    clearTimeout(crouchTimer);
    clearTimeout(lookupTimer);
    clearTimeout(overlayTimer);
    if (restoreThrottling && !main.isDestroyed() && !main.webContents.isDestroyed()) {
      main.webContents.setBackgroundThrottling(true);
    }
    if (overlay) hideMotionOverlay(overlay, land);
    if (!companion.isDestroyed()) {
      if (!companionHidden) companion.hide();
      companion.setBounds(dockedBounds, false);
    }
  }

  function revealMain(inactive = false) {
    if (mainRevealed || main.isDestroyed()) return;
    mainRevealed = true;
    main.setOpacity(1);
    if (main.isMinimized()) main.restore();
    if (inactive) main.showInactive();
    else main.show();
    notifyHomeDive(main, dockEdge, signal);
  }

  function land() {
    if (finished) return;
    finished = true;
    try {
      revealMain();
    } finally {
      cleanup();
      onLanded();
    }
    if (!main.isDestroyed()) main.focus();
  }

  function flyNative(start: Point, target: Point) {
    const { p0, p1, p2 } = computeLeapArc(start, target, 120);
    crouchTimer = setTimeout(() => {
      stopFlight = animateOnInterval(
        NATIVE_FLIGHT_END_MS - NATIVE_CROUCH_MS,
        (t) => {
          const point = quadraticBezierPoint(p0, p1, p2, t);
          try {
            companion.setPosition(Math.round(point.x), Math.round(point.y), false);
          } catch {
            land();
          }
        },
        land
      );
    }, NATIVE_CROUCH_MS);
  }

  async function start() {
    if (main.isDestroyed() || companion.isDestroyed()) return land();
    signal?.addEventListener('abort', cleanup, { once: true });
    main.once('closed', land);
    companion.once('closed', land);

    // Keep the hidden Bot Studio painting until its live window takes over.
    restoreThrottling = main.webContents.getBackgroundThrottling();
    if (restoreThrottling) main.webContents.setBackgroundThrottling(false);
    const bounds = main.getBounds();
    const previous = collapseFrames.get(main);
    const cached =
      previous?.mainBounds.x === bounds.x &&
      previous.mainBounds.y === bounds.y &&
      previous.mainBounds.width === bounds.width &&
      previous.mainBounds.height === bounds.height
        ? previous
        : undefined;
    const rect = await new Promise<HeroRect | null>((resolve) => {
      lookupTimer = setTimeout(() => resolve(null), HERO_LOOKUP_TIMEOUT_MS);
      void main.webContents.executeJavaScript(FIND_HERO).then(resolve, () => resolve(null));
    });
    if (finished) return;
    clearTimeout(lookupTimer);
    const landing = locateHero(main, rect) ?? cached?.hero;
    if (!landing) return land();

    const hero = landing.center;
    const orb = companion.getBounds();
    const target = { x: hero.x - orb.width / 2, y: hero.y - orb.height / 2 };
    const { workArea } = screen.getDisplayMatching(orb);
    if (
      hero.x < workArea.x ||
      hero.x >= workArea.x + workArea.width ||
      hero.y < workArea.y ||
      hero.y >= workArea.y + workArea.height
    )
      return flyNative(orb, target);

    overlayTimer = setTimeout(land, GENIE_START_TIMEOUT_MS);
    const image = await companion.webContents.capturePage?.().catch(() => undefined);
    if (finished) return;
    if (!image || image.isEmpty()) {
      clearTimeout(overlayTimer);
      return flyNative(orb, target);
    }

    // Reuse a Bot Studio frame only if its Hero still lines up with the current layout.
    const cachedHero = cached?.hero;
    const matchingFrame =
      cachedHero?.center.x === hero.x &&
      cachedHero.center.y === hero.y &&
      cachedHero.size === landing.size
        ? cached
        : undefined;
    const [frame, window] = await Promise.all([
      matchingFrame ?? captureMainFrame(main, true).catch(() => undefined),
      prewarmMotionOverlay(workArea),
    ]);
    if (finished) return;
    overlay = window;
    window.setBounds(workArea);
    window.webContents.once('render-process-gone', land);
    window.once('closed', land);
    await window.webContents.executeJavaScript(
      homeDiveScript({
        spriteSnapshot: image.toDataURL(),
        bloom: frame && {
          snapshot: frame.snapshot,
          mainBounds: {
            ...frame.mainBounds,
            x: frame.mainBounds.x - workArea.x,
            y: frame.mainBounds.y - workArea.y,
          },
        },
        arc: computeLeapArc(
          { x: orb.x + orb.width / 2 - workArea.x, y: orb.y + orb.height / 2 - workArea.y },
          { x: hero.x - workArea.x, y: hero.y - workArea.y },
          120
        ),
        orbWidth: orb.width,
        orbHeight: orb.height,
        heroSize: landing.size,
      })
    );
    if (finished) return;

    clearTimeout(overlayTimer);
    overlayTimer = setTimeout(land, HOME_DIVE_HANDOFF_MS + 250);
    window.showInactive();
    companion.hide();
    companionHidden = true;
    await window.webContents.executeJavaScript('window.startHomeDive()');
    if (finished) return;
    clearTimeout(overlayTimer);

    // Reveal & focus the live window underneath the screen-saver overlay BEFORE dissolving
    // so macOS active-window shadow and Retina backing store settle cleanly with zero flicker.
    revealMain(false);
    let paintTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve) => {
        paintTimeout = setTimeout(resolve, HOME_DIVE_PAINT_TIMEOUT_MS);
        void main.webContents.executeJavaScript(WAIT_FOR_PAINT).then(
          () => resolve(),
          () => {}
        );
      });
    } finally {
      clearTimeout(paintTimeout);
    }
    if (finished) return;
    overlayTimer = setTimeout(land, HOME_DIVE_DISSOLVE_MS + 250);
    await window.webContents.executeJavaScript('window.finishHomeDive()');
    land();
  }

  void start().catch(land);
}
