import { CacheTelemetry } from '@oria/agent-core';

/**
 * Process-wide prompt-cache telemetry — accumulates cache hit-rate and read
 * ratio across all model requests (fed by NewCcModelClient on each usage event).
 * An IPC/debug surface can read `stats()`.
 */
export const cacheTelemetry = new CacheTelemetry();
