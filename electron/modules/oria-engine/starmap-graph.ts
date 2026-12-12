import { z } from 'zod';

/**
 * Typed Oria Core learning-graph bridge (`GET /api/learning/graph`).
 *
 * Mirrors the official Desktop `StarmapGraph` contract
 * (`runtime/oria-engine/apps/desktop/src/types/hermes.ts`) so the renderer
 * receives only validated node/edge records. The `stats` object is
 * free-form because the backend mixes density diagnostics into it and no
 * renderer surface consumes it yet; everything rendered is strictly typed.
 */

const starmapNodeSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    kind: z.enum(['memory', 'skill']),
    memorySource: z.enum(['memory', 'profile']).optional(),
    timestamp: z.number().nullable().optional(),
    category: z.string().min(1),
    useCount: z.number().int().min(0),
    state: z.string().min(1),
    createdBy: z.string().nullable(),
    pinned: z.boolean(),
  })
  .strict();

const starmapEdgeSchema = z
  .object({
    source: z.string().min(1),
    target: z.string().min(1),
  })
  .strict();

const starmapClusterSchema = z
  .object({
    category: z.string().min(1),
    count: z.number().int().min(0),
  })
  .strict();

const starmapMemoryCardSchema = z
  .object({
    source: z.enum(['memory', 'profile']),
    timestamp: z.number().nullable().optional(),
    title: z.string(),
    body: z.string(),
    fingerprint: z.string().optional(),
  })
  .strict();

export const oriaCoreStarmapGraphSchema = z
  .object({
    nodes: z.array(starmapNodeSchema).optional().default([]),
    edges: z.array(starmapEdgeSchema).optional().default([]),
    clusters: z.array(starmapClusterSchema).optional().default([]),
    memory: z.array(starmapMemoryCardSchema).optional().default([]),
    stats: z.record(z.string(), z.unknown()).optional().default({}),
  })
  .strict();

export type OriaCoreStarmapNode = z.infer<typeof starmapNodeSchema>;
export type OriaCoreStarmapEdge = z.infer<typeof starmapEdgeSchema>;
export type OriaCoreStarmapCluster = z.infer<typeof starmapClusterSchema>;
export type OriaCoreStarmapMemoryCard = z.infer<typeof starmapMemoryCardSchema>;
export type OriaCoreStarmapGraph = z.infer<typeof oriaCoreStarmapGraphSchema>;

/**
 * Missing graphs and error envelopes represent an unavailable/empty graph.
 * Payloads claiming graph fields still validate strictly (fail-closed).
 */
export function parseOriaCoreStarmapGraphPayload(payload: unknown): OriaCoreStarmapGraph {
  if (payload == null) {
    return oriaCoreStarmapGraphSchema.parse({});
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Oria Core returned an invalid learning graph payload');
  }
  if (
    !['nodes', 'edges', 'clusters', 'memory', 'stats'].some((key) => key in payload) &&
    ('error' in payload ||
      'detail' in payload ||
      ('ok' in payload && payload.ok === false) ||
      ('success' in payload && payload.success === false))
  ) {
    return oriaCoreStarmapGraphSchema.parse({});
  }
  const result = oriaCoreStarmapGraphSchema.safeParse(payload);
  if (!result.success) {
    throw new Error('Oria Core returned an invalid learning graph payload');
  }
  return result.data;
}
