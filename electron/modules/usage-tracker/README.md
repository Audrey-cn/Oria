# Usage Tracker

## Responsibility

- Record each API request with provider, model, token counts (input, output, cache read, cache write), latency, and status.
- Estimate cost per request using a built-in pricing table for Claude, GPT-4o, and DeepSeek models.
- Aggregate records into summaries grouped by provider+model, filterable by period (today, week, month, all).
- Persist records to `<userData>/usage-records.json` with automatic trimming when the file exceeds 5000 entries.

## Non-Goals

- Does not enforce rate limits or spending caps; that is a policy-layer concern.
- Does not fetch pricing from a remote source; the pricing table is hardcoded and must be updated manually.
- Does not send usage data to external analytics; `telemetry` owns remote reporting.
- Does not track non-API resource usage (CPU, memory, disk).

## Public Entry

- `index.ts`: exports `usageTrackerService`, `findPricing`, `registerUsageTrackerIpc`, `UsageRecord`, `UsageSummary`, `ModelPricing`.
- `service.ts`: `usageTrackerService` singleton with `record()`, `getRecords()`, `getSummary()`, `getTotalCost()`.
- `types.ts`: `UsageRecord`, `UsageSummary`, `ModelPricing` interfaces.
- `ipc.ts`: `registerUsageTrackerIpc()` — registers IPC handlers.

## IPC / Events

- `usage-tracker:get-records` — return recent usage records, optionally filtered by session ID and limited by count.
- `usage-tracker:get-summary` — return aggregated cost/token summaries for a given period.
- `usage-tracker:get-total-cost` — return the total USD cost for a given period.

## Safety Boundary

- Cost estimates return `null` when no pricing entry matches the model ID; callers must handle unknown-model costs.
- The record store auto-trims to 3000 entries when it exceeds 5000, preventing unbounded disk growth.
- No API keys or user content is stored in usage records.

## Verification

- `npm run typecheck`
- `npm run lint`
- Call `usageTrackerService.record(...)` with a known model, then `getSummary('all')` to confirm cost calculation.
- Verify `findPricing('claude-3-5-sonnet')` returns the expected per-1k token rates.

## Known Gaps

- Pricing table is static; new models require a code update to get cost estimates.
- No per-session budget alerts or spending thresholds.
- Record trimming is coarse (drop oldest 2000 when hitting 5000); no configurable retention policy.
