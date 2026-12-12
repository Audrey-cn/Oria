import { describe, expect, it } from 'vitest';
import {
  computeFitTransform,
  computeStarmapLayout,
} from '../../src/widgets/memory-starmap/starmapLayout';

describe('starmap layout', () => {
  it('is deterministic, separates 300 nodes, and expands with the graph', () => {
    const ids = Array.from({ length: 300 }, (_, i) => `node-${i}`);
    const edges = ids.slice(1).map((id, i) => ({ source: ids[i], target: id }));
    const points = computeStarmapLayout(ids, edges);
    expect(computeStarmapLayout([...ids].reverse(), edges)).toEqual(points);
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        expect(
          Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y)
        ).toBeGreaterThanOrEqual(44 - 1e-8);
      }
    }
    const extent = (p: typeof points) => Math.max(...p.map((v) => Math.hypot(v.x, v.y)));
    expect(extent(points)).toBeGreaterThan(extent(computeStarmapLayout(ids.slice(0, 10), [])));
  });
  it('centers a constellation and clamps its fitted scale', () => {
    expect(
      computeFitTransform(
        [
          { x: -50, y: -20 },
          { x: 50, y: 20 },
        ],
        640,
        420
      )
    ).toEqual({ scale: 1.35, x: 320, y: 210 });
    expect(
      computeFitTransform(
        [
          { x: -10000, y: 0 },
          { x: 10000, y: 0 },
        ],
        640,
        420
      ).scale
    ).toBe(0.45);
  });
});
