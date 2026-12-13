import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { CircleDot, Minus, Network, Plus, ScanLine } from 'lucide-react';
import { categoryOf, connectedIds, type Note } from './starmapNotes';
import {
  computeFitTransform,
  computeRingLayout,
  computeStarmapLayout,
  type StarmapEdge,
} from './starmapLayout';

type Camera = { x: number; y: number; scale: number };
type Point = { x: number; y: number };
type Viewport = { width: number; height: number };

const fallbackViewport: Viewport = { width: 640, height: 420 };

const zoomLimit = (value: number) => Math.max(0.5, Math.min(2.5, value));

function zoomAt(camera: Camera, desiredScale: number, { x, y }: Point): Camera {
  const scale = zoomLimit(desiredScale);
  const ratio = scale / camera.scale;
  return { scale, x: x - (x - camera.x) * ratio, y: y - (y - camera.y) * ratio };
}

export function MemoryStarmapGraph({
  zh,
  notes,
  edges,
  matches,
  selected,
  local,
  focus,
  previewNodes,
  onSelect,
  onClear,
}: {
  zh: boolean;
  notes: Note[];
  edges: StarmapEdge[];
  matches: Set<string> | undefined;
  selected: string;
  local: boolean;
  focus: { id: string } | null;
  previewNodes: string[];
  onSelect: (id: string) => void;
  onClear: () => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{
    pointer: number;
    origin: Point;
    camera: Camera;
    node?: string;
    moved: boolean;
  } | null>(null);
  const [settledViewport, setSettledViewport] = useState<Viewport>();
  const viewport = settledViewport ?? fallbackViewport;
  const [view, setView] = useState<Camera>({ scale: 1, x: 320, y: 210 });
  const [moving, setMoving] = useState(false);
  const [animate, setAnimate] = useState(false);
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const [hovered, setHovered] = useState('');
  const [layout, setLayout] = useState<'constellation' | 'ring'>('constellation');

  const world = useMemo(() => {
    const ids = notes.map((note) => note.id);
    return layout === 'ring' ? computeRingLayout(ids) : computeStarmapLayout(ids, edges);
  }, [notes, edges, layout]);
  const points = new Map(world.map((point) => [point.id, positions[point.id] ?? point]));
  const degrees = useMemo(() => {
    const map = new Map<string, number>();
    for (const { source, target } of edges) {
      map.set(source, (map.get(source) ?? 0) + 1);
      map.set(target, (map.get(target) ?? 0) + 1);
    }
    return map;
  }, [edges]);
  const localIds = local && points.has(selected) ? connectedIds(edges, selected, 2) : undefined;
  const active = hovered || (points.has(selected) ? selected : '');
  const highlighted = hovered
    ? connectedIds(edges, hovered, 1)
    : (matches ?? (active ? connectedIds(edges, active, 2) : undefined));
  const center = { x: viewport.width / 2, y: viewport.height / 2 };

  const centerOn = (point?: Point) => {
    hasUserInteracted.current = true;
    setAnimate(true);
    setView((camera) =>
      point
        ? { ...camera, x: center.x - point.x * camera.scale, y: center.y - point.y * camera.scale }
        : fit(viewport)
    );
  };
  const fit = ({ width, height }: typeof viewport) => {
    const fit = computeFitTransform([...points.values()], width, height);
    const scale = zoomLimit(fit.scale);
    return {
      scale,
      x: width / 2 + ((fit.x - width / 2) * scale) / fit.scale,
      y: height / 2 + ((fit.y - height / 2) * scale) / fit.scale,
    };
  };

  const latest = useRef({ fit, points, viewport });
  latest.current = { fit, points, viewport };
  const previousViewport = useRef(viewport);
  const hasSettledInitialFit = useRef(false);
  const hasUserInteracted = useRef(false);
  useLayoutEffect(() => {
    const element = svg.current;
    if (!element) return;
    let settleTimer: number | undefined;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      // The right panel's collapse delivers intermediate sizes. Wait for changes to stop.
      window.clearTimeout(settleTimer);
      if (!(width > 0 && height > 0)) return;
      settleTimer = window.setTimeout(() => {
        setSettledViewport((current) =>
          current?.width === width && current.height === height ? current : { width, height }
        );
      }, 120);
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      window.clearTimeout(settleTimer);
    };
  }, []);

  const previousWorld = useRef<typeof world>(undefined);
  useLayoutEffect(() => {
    const previous = previousViewport.current;
    const oldWorld = previousWorld.current;
    previousViewport.current = viewport;
    previousWorld.current = world;
    const initialFit =
      settledViewport &&
      world.length > 0 &&
      !hasSettledInitialFit.current &&
      !hasUserInteracted.current;
    const refitLayout =
      oldWorld !== world && (!hasUserInteracted.current || (settledViewport && oldWorld?.length));
    if (initialFit) hasSettledInitialFit.current = true;

    setAnimate(false);
    if (initialFit || refitLayout) {
      const camera = latest.current.fit(viewport);
      const target = focus && latest.current.points.get(focus.id);
      setView(
        target
          ? {
              ...camera,
              x: viewport.width / 2 - target.x * camera.scale,
              y: viewport.height / 2 - target.y * camera.scale,
            }
          : camera
      );
    } else if (previous !== viewport) {
      // A wrapped toolbar can leave much less vertical space. Only shrink an
      // untouched map, never undo a manual pan/zoom or enlarge on resize.
      const smaller = viewport.width < previous.width || viewport.height < previous.height;
      const fitted =
        smaller && !hasUserInteracted.current && !focus ? latest.current.fit(viewport) : null;
      setView((camera) =>
        fitted && fitted.scale < camera.scale
          ? fitted
          : {
              ...camera,
              x: camera.x + (viewport.width - previous.width) / 2,
              y: camera.y + (viewport.height - previous.height) / 2,
            }
      );
    }
  }, [focus, settledViewport, viewport, world]);

  useEffect(() => {
    if (!focus) return;
    const point = latest.current.points.get(focus.id);
    if (!point) return;
    const { width, height } = latest.current.viewport;
    setAnimate(true);
    setView((camera) => ({
      ...camera,
      x: width / 2 - point.x * camera.scale,
      y: height / 2 - point.y * camera.scale,
    }));
  }, [focus, world]);

  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      setAnimate(false);
      hasUserInteracted.current = true;
      const box = element.getBoundingClientRect();
      const origin = { x: event.clientX - box.left, y: event.clientY - box.top };
      setView((camera) =>
        zoomAt(
          camera,
          camera.scale * Math.exp(-event.deltaY * (event.ctrlKey ? 0.014 : 0.0028)),
          origin
        )
      );
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);

  const startDrag = (event: ReactPointerEvent<SVGElement>, node?: string) => {
    if (event.button !== 0 || drag.current) return;
    event.stopPropagation();
    setAnimate(false);
    drag.current = {
      pointer: event.pointerId,
      node,
      moved: false,
      origin: { x: event.clientX, y: event.clientY },
      camera: view,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent<SVGSVGElement>) => {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    const dx = event.clientX - gesture.origin.x;
    const dy = event.clientY - gesture.origin.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true;
    hasUserInteracted.current = true;
    setMoving(true);
    if (gesture.node) {
      const box = event.currentTarget.getBoundingClientRect();
      const { x, y, scale } = gesture.camera;
      const id = gesture.node;
      setPositions((old) => ({
        ...old,
        [id]: {
          x: (event.clientX - box.left - x) / scale,
          y: (event.clientY - box.top - y) / scale,
        },
      }));
    } else {
      setView({ ...gesture.camera, x: gesture.camera.x + dx, y: gesture.camera.y + dy });
    }
  };

  const endDrag = (event: ReactPointerEvent<SVGSVGElement>, canceled = false) => {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    drag.current = null;
    setMoving(false);
    if (canceled || gesture.moved) return;
    if (gesture.node) onSelect(gesture.node);
    else onClear();
  };

  const zoom = (ratio: number) => {
    hasUserInteracted.current = true;
    setAnimate(false);
    setView((camera) => zoomAt(camera, camera.scale * ratio, center));
  };
  const displayed = (id: string) => points.has(id) && (!localIds || localIds.has(id));
  const preview = [...new Set(previewNodes)].filter(displayed);
  const anchor = points.get(preview[0]);
  const canClearOnClick = (event: React.MouseEvent<SVGSVGElement>) => {
    if (event.detail === 0 && !(event.target as Element).closest('.starmap-node')) onClear();
  };

  return (
    <>
      <svg
        ref={svg}
        role="img"
        aria-label={zh ? '记忆星图' : 'Memory map'}
        className="starmap-graph"
        data-dragging={moving}
        viewBox={`0 0 ${viewport.width} ${viewport.height}`}
        onPointerDown={(event) => startDrag(event)}
        onPointerMove={moveDrag}
        onPointerUp={(event) => endDrag(event)}
        onPointerCancel={(event) => endDrag(event, true)}
        onLostPointerCapture={(event) => endDrag(event, true)}
        onClick={canClearOnClick}
      >
        <g
          className={animate ? 'starmap-camera starmap-camera-animated' : 'starmap-camera'}
          transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}
        >
          <g pointerEvents="none">
            {edges
              .filter(({ source, target }) => displayed(source) && displayed(target))
              .map(({ source, target }) => {
                const a = points.get(source)!;
                const b = points.get(target)!;
                const lit = highlighted?.has(source) && highlighted.has(target);
                return (
                  <line
                    key={JSON.stringify([source, target])}
                    className="starmap-edge"
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    data-lit={Boolean(lit)}
                    opacity={!highlighted || lit ? 1 : 0.12}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            {anchor &&
              preview.slice(1).map((id) => {
                const target = points.get(id)!;
                return (
                  <line
                    key={id}
                    className="starmap-preview-edge"
                    x1={anchor.x}
                    y1={anchor.y}
                    x2={target.x}
                    y2={target.y}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
          </g>
          <g>
            {notes
              .filter(({ id }) => displayed(id))
              .map((note) => {
                const { id, title } = note;
                const point = points.get(id)!;
                const degree = degrees.get(id) ?? 0;
                const radius = Math.min(16, 5.5 + 1.3 * degree);
                const category = categoryOf(note);
                const hot = !!highlighted?.has(id);
                const isSelected = id === selected;
                const label = hot || isSelected || category === 'project' || degree >= 3;
                return (
                  <g
                    key={id}
                    className="starmap-node outline-none"
                    tabIndex={0}
                    role="button"
                    aria-label={title}
                    aria-pressed={isSelected}
                    data-kind={category}
                    data-hot={hot}
                    data-selected={isSelected}
                    opacity={!highlighted || hot ? 1 : 0.16}
                    onPointerEnter={() => setHovered(id)}
                    onPointerLeave={() => setHovered('')}
                    onPointerDown={(event) => startDrag(event, id)}
                    onClick={(event) => {
                      if (event.detail === 0) onSelect(id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return;
                      event.preventDefault();
                      onSelect(id);
                    }}
                  >
                    <circle
                      cx={point.x}
                      cy={point.y}
                      r={Math.max(12, radius + 6)}
                      fill="transparent"
                    />
                    <circle cx={point.x} cy={point.y} r={radius + 7} className="starmap-halo" />
                    <circle cx={point.x} cy={point.y} r={radius} className="starmap-core" />
                    <circle cx={point.x} cy={point.y} r={radius + 11} className="starmap-ring" />
                    <text
                      x={point.x}
                      y={point.y + radius + 14 / view.scale}
                      fontSize={12 / view.scale}
                      strokeWidth={3 / view.scale}
                      opacity={label ? 1 : 0}
                      className="starmap-label"
                      aria-hidden="true"
                    >
                      {title}
                    </text>
                  </g>
                );
              })}
          </g>
        </g>
      </svg>
      <div className="starmap-zoom starmap-hud-surface">
        <button
          type="button"
          disabled={view.scale <= 0.5}
          onClick={() => zoom(0.8)}
          aria-label={zh ? '缩小' : 'Zoom out'}
        >
          <Minus size={15} />
        </button>
        <span>{Math.round(view.scale * 100)}%</span>
        <button
          type="button"
          disabled={view.scale >= 2.5}
          onClick={() => zoom(1.25)}
          aria-label={zh ? '放大' : 'Zoom in'}
        >
          <Plus size={15} />
        </button>
        <i aria-hidden="true" />
        <button
          type="button"
          onClick={() => centerOn(points.get(selected))}
          title={zh ? '居中' : 'Center view'}
          aria-label={zh ? '居中' : 'Center view'}
        >
          <ScanLine size={15} />
        </button>
        <button
          type="button"
          aria-pressed={layout === 'ring'}
          aria-label={zh ? '切换环形布局' : 'Toggle ring layout'}
          title={
            layout === 'ring'
              ? zh
                ? '星座布局'
                : 'Constellation layout'
              : zh
                ? '环形布局'
                : 'Ring layout'
          }
          onClick={() => {
            setPositions({});
            setLayout((old) => (old === 'ring' ? 'constellation' : 'ring'));
          }}
        >
          {layout === 'ring' ? <CircleDot size={15} /> : <Network size={15} />}
        </button>
      </div>
    </>
  );
}
