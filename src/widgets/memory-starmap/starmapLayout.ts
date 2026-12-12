export type StarmapPoint = { id: string; x: number; y: number };
export type StarmapEdge = { source: string; target: string };

/** Deterministic, synchronous layout in unbounded world coordinates. */
export function computeStarmapLayout(ids: string[], edges: StarmapEdge[]): StarmapPoint[] {
  const sorted = [...ids].sort();
  const points = sorted.map((id, i) => {
    let hash = 2166136261;
    for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    const angle = i * 2.399963 + ((hash >>> 0) / 0xffffffff) * 0.2;
    const radius = 35 * Math.sqrt(i + 1);
    return { id, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
  const byId = new Map(points.map((point, i) => [point.id, i]));
  const pairs = edges.flatMap(({ source, target }) => {
    const a = byId.get(source),
      b = byId.get(target);
    return a === undefined || b === undefined || a === b ? [] : [[a, b]];
  });
  for (let iteration = 0; iteration < 80; iteration++) {
    const fx = new Float64Array(points.length),
      fy = new Float64Array(points.length);
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const dx = points[j].x - points[i].x,
          dy = points[j].y - points[i].y;
        const distance = Math.max(0.01, Math.hypot(dx, dy));
        if (distance > 350) continue;
        const force = Math.min(8, 1100 / (distance * distance));
        const x = (dx / distance) * force,
          y = (dy / distance) * force;
        fx[i] -= x;
        fy[i] -= y;
        fx[j] += x;
        fy[j] += y;
      }
    }
    for (const [i, j] of pairs) {
      const dx = points[j].x - points[i].x,
        dy = points[j].y - points[i].y;
      const distance = Math.max(0.01, Math.hypot(dx, dy));
      const force = (distance - 105) * 0.018;
      const x = (dx / distance) * force,
        y = (dy / distance) * force;
      fx[i] += x;
      fy[i] += y;
      fx[j] -= x;
      fy[j] -= y;
    }
    const cooling = 1 - iteration / 100;
    points.forEach((p, i) => {
      p.x += (fx[i] - p.x * 0.002) * cooling;
      p.y += (fy[i] - p.y * 0.002) * cooling;
    });
  }
  // Resolve any residual collisions deterministically, including coincident inputs.
  for (let i = 0; i < points.length; i++) {
    const p = points[i],
      origin = { x: p.x, y: p.y };
    let attempt = 0;
    while (points.slice(0, i).some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 44)) {
      attempt++;
      const angle = attempt * 2.399963,
        radius = 44 * Math.sqrt(attempt);
      p.x = origin.x + Math.cos(angle) * radius;
      p.y = origin.y + Math.sin(angle) * radius;
    }
  }
  return points;
}

export function computeFitTransform(
  points: { x: number; y: number }[],
  width: number,
  height: number
) {
  if (!points.length) return { scale: 1, x: width / 2, y: height / 2 };
  const minX = Math.min(...points.map((p) => p.x)),
    maxX = Math.max(...points.map((p) => p.x));
  const minY = Math.min(...points.map((p) => p.y)),
    maxY = Math.max(...points.map((p) => p.y));
  const scale = Math.max(
    0.45,
    Math.min(
      1.35,
      (width - 100) / Math.max(1, maxX - minX),
      (height - 100) / Math.max(1, maxY - minY)
    )
  );
  return {
    scale,
    x: width / 2 - ((minX + maxX) / 2) * scale,
    y: height / 2 - ((minY + maxY) / 2) * scale,
  };
}

export function computeRingLayout(ids: string[]): StarmapPoint[] {
  const radius = Math.max(110, (ids.length * 54) / (2 * Math.PI));
  return [...ids].sort().map((id, index) => {
    const angle = (2 * Math.PI * index) / ids.length - Math.PI / 2;
    return {
      id,
      x: ids.length === 1 ? 0 : radius * Math.cos(angle),
      y: ids.length === 1 ? 0 : radius * Math.sin(angle),
    };
  });
}
