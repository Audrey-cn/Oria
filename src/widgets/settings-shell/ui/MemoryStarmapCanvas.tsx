import { useEffect, useMemo, useState } from 'react';
import { formatTimestamp } from '../../../shared/utils';
import type {
  PublicOriaCoreStarmapGraph,
  PublicOriaCoreStarmapMemoryCard,
  PublicOriaCoreStarmapNode,
} from '../../../types/electron-api-oria-core';

const WIDTH = 420;
const MIN_HEIGHT = 222;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

const COPY = {
  en: {
    name: 'Memory and skill constellation',
    memory: 'Memory',
    skill: 'Learned skill',
    hint: 'Hover over, focus, or tap a point to see its details.',
    undated: 'No date recorded',
    skillUses: (count: number) => `${count} ${count === 1 ? 'use' : 'uses'}`,
  },
  zh: {
    name: '记忆与技能星图',
    memory: '记忆',
    skill: '已学习的技能',
    hint: '悬停、聚焦或点按星点可查看详情。',
    undated: '暂无日期',
    skillUses: (count: number) => `使用 ${count} 次`,
  },
} as const;

export function memoryEntrySummary(entry: PublicOriaCoreStarmapMemoryCard): string {
  const [firstLine, ...rest] = entry.body.split(/\r?\n/);
  return firstLine.replace(/^#+\s*/, '').trim() === entry.title.trim()
    ? rest.join('\n').trim()
    : entry.body;
}

function layoutGraph(graph: PublicOriaCoreStarmapGraph) {
  const ids = new Set(graph.nodes.map(({ id }) => id));
  const edges = graph.edges.filter(({ source, target }) => ids.has(source) && ids.has(target));
  const degrees = new Map<string, number>();
  for (const { source, target } of edges) {
    degrees.set(source, (degrees.get(source) ?? 0) + 1);
    degrees.set(target, (degrees.get(target) ?? 0) + 1);
  }

  const now = Date.now() / 1000;
  const ranked = graph.nodes
    .map((node) => {
      const recency =
        node.timestamp == null ? 0 : Math.exp(-Math.max(0, now - node.timestamp) / 7_776_000);
      const weight = Math.log1p(node.useCount + (degrees.get(node.id) ?? 0)) + recency;
      return { node, weight };
    })
    .sort((a, b) => b.weight - a.weight);

  // Use a spiral for small constellations and give dense graphs additional rows.
  const dense = ranked.length > 24;
  const columns = 7;
  const height = dense
    ? Math.max(MIN_HEIGHT, Math.ceil(ranked.length / columns) * 52 + 24)
    : MIN_HEIGHT;
  const nodes = ranked.map(({ node, weight }, index) => {
    const angle = index * GOLDEN_ANGLE;
    const ring = Math.sqrt(index / Math.max(1, ranked.length - 1));
    const column = index % columns;
    return {
      node,
      x: dense ? 36 + column * 58 + Math.sin(angle) * 8 : WIDTH / 2 + Math.cos(angle) * ring * 174,
      y: dense
        ? 38 + Math.floor(index / columns) * 52 + Math.cos(angle) * 8
        : height / 2 + Math.sin(angle) * ring * 89,
      radius: 4 + Math.min(4, weight * 1.15),
    };
  });
  return { height, nodes, edges, positions: new Map(nodes.map((point) => [point.node.id, point])) };
}

function memoryCardFor(node: PublicOriaCoreStarmapNode, graph: PublicOriaCoreStarmapGraph) {
  if (node.kind !== 'memory') return undefined;
  // The runtime uses the index into graph.memory in both legacy and fingerprinted node IDs.
  const index = /^memory:(?:memory|profile):(\d+)(?::|$)/.exec(node.id)?.[1];
  const card = index == null ? undefined : graph.memory[Number(index)];
  if (card && card.source === node.memorySource && card.title === node.label) return card;
  return graph.memory.find(
    (entry) => entry.title === node.label && entry.source === node.memorySource
  );
}

export function MemoryStarmapCanvas({
  api,
  graph,
  language,
}: {
  api: Partial<Pick<NonNullable<typeof window.electronAPI>['oriaCore'], 'listHubSkills'>>;
  graph: PublicOriaCoreStarmapGraph;
  language: 'en' | 'zh';
}) {
  const t = COPY[language];
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [descriptions, setDescriptions] = useState<Map<string, string>>();
  const layout = useMemo(() => layoutGraph(graph), [graph]);
  const hasSkills = graph.nodes.some(({ kind }) => kind === 'skill');

  useEffect(() => {
    if (!hasSkills || !api.listHubSkills) return;
    let active = true;
    void api
      .listHubSkills({ profile: null })
      .then((skills) => {
        if (active)
          setDescriptions(new Map(skills.map(({ name, description }) => [name, description])));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [api, graph, hasSkills]);

  const activeId = hoveredId ?? focusedId ?? selectedId;
  const activeNode = activeId == null ? undefined : layout.positions.get(activeId)?.node;
  const card = activeNode && memoryCardFor(activeNode, graph);
  const title = card?.title || activeNode?.label;
  const summary =
    activeNode?.kind === 'skill'
      ? descriptions?.get(activeNode.id) ||
        `${activeNode.category} · ${t.skillUses(activeNode.useCount)}`
      : card && memoryEntrySummary(card);
  const timestamp = activeNode?.timestamp ?? card?.timestamp;
  const formattedDate = formatTimestamp(timestamp, { seconds: true, locale: language });

  return (
    <div className="space-y-2.5 px-3 pb-3 sm:px-4 sm:pb-4">
      <div className="max-h-96 overflow-auto overscroll-contain rounded-lg border border-border-subtle bg-control/40">
        <svg
          role="group"
          aria-label={t.name}
          viewBox={`0 0 ${WIDTH} ${layout.height}`}
          className="mx-auto block h-auto w-full max-w-[34rem]"
        >
          <g aria-hidden="true" className="text-text-300">
            {layout.edges.map(({ source, target }, index) => {
              const start = layout.positions.get(source)!;
              const end = layout.positions.get(target)!;
              const lit = source === activeId || target === activeId;
              return (
                <line
                  key={`${source}:${target}:${index}`}
                  x1={start.x}
                  y1={start.y}
                  x2={end.x}
                  y2={end.y}
                  stroke={lit ? 'var(--oria-brand-accent)' : 'currentColor'}
                  strokeOpacity={lit ? 0.85 : 0.45}
                  strokeWidth={lit ? 1.25 : 0.8}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </g>
          {layout.nodes.map(({ node, x, y, radius }) => {
            const { id } = node;
            const active = id === activeId;
            const toggleSelection = () => setSelectedId((current) => (current === id ? null : id));
            return (
              <g
                key={id}
                role="button"
                tabIndex={0}
                aria-label={node.label}
                aria-pressed={id === selectedId}
                transform={`translate(${x} ${y})`}
                className="group cursor-pointer outline-none"
                onMouseEnter={() => setHoveredId(id)}
                onMouseLeave={() => setHoveredId(null)}
                onFocus={() => {
                  setHoveredId(null);
                  setFocusedId(id);
                }}
                onBlur={() => setFocusedId(null)}
                onClick={toggleSelection}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    toggleSelection();
                  }
                  if (event.key === 'Escape') setSelectedId(null);
                }}
              >
                <circle r={18} fill="transparent" />
                <circle
                  r={radius + (active ? 7 : 4)}
                  fill="var(--oria-brand-accent)"
                  opacity={active ? 0.22 : 0.12}
                  className="motion-safe:transition-opacity"
                  pointerEvents="none"
                />
                <circle
                  r={radius}
                  fill={node.kind === 'memory' ? 'var(--oria-brand-accent)' : 'currentColor'}
                  className="text-text-300"
                  pointerEvents="none"
                />
                <circle
                  r={radius + 4}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                  className="text-text-100 opacity-0 group-focus-visible:opacity-100"
                  pointerEvents="none"
                />
              </g>
            );
          })}
        </svg>
      </div>
      <div
        aria-hidden="true"
        className="flex flex-wrap gap-x-4 gap-y-1 px-1 text-[11px] text-text-300"
      >
        <span className="inline-flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-[var(--oria-brand-accent)]" />
          {t.memory}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-current" />
          {t.skill}
        </span>
      </div>
      <div
        aria-live="polite"
        className="min-h-20 rounded-lg border border-border-subtle bg-control/40 px-3 py-2.5"
      >
        {activeNode ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h4 className="text-sm font-medium text-text-100 [overflow-wrap:anywhere]">
                {title}
              </h4>
              {formattedDate && timestamp != null ? (
                <time
                  className="text-[11px] text-text-300"
                  dateTime={new Date(timestamp * 1000).toISOString()}
                >
                  {formattedDate}
                </time>
              ) : (
                <span className="text-[11px] text-text-300">{t.undated}</span>
              )}
            </div>
            {summary && (
              <p className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap text-xs leading-relaxed text-text-200 [overflow-wrap:anywhere]">
                {summary}
              </p>
            )}
          </>
        ) : (
          <p className="text-xs text-text-300">{t.hint}</p>
        )}
      </div>
    </div>
  );
}
