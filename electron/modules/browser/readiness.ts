import { probePlaywrightAvailability, type BrowserRoutingInfo } from './CDPClient';
import { diagnoseSystemCdp, SYSTEM_CDP_HINT } from './policy';
import type { BrowserReadiness } from './types';

async function probeCuaDriverHealth(): Promise<boolean> {
  try {
    const [
      { configuredCuaDriverRuntime, isCuaDriverEnabled },
      { mcpHostService },
      { buildCuaDriverHealth, getCuaDriverPermissionStatus },
    ] = await Promise.all([
      import('../plugins/builtin-plugins'),
      import('../mcp'),
      import('../computer-use/cua-driver-runtime'),
    ]);
    const runtime = configuredCuaDriverRuntime();
    const connection = mcpHostService.getTrustedCuaConnection();
    const health = buildCuaDriverHealth({
      runtime,
      enabled: isCuaDriverEnabled(),
      connection: connection
        ? {
            status: connection.status,
            toolCount: connection.server.tools?.length ?? 0,
            error: connection.server.error,
          }
        : undefined,
      permissions: getCuaDriverPermissionStatus(runtime),
    });
    return health.status === 'ready';
  } catch {
    return false;
  }
}

export async function checkBrowserReadiness(
  routing?: BrowserRoutingInfo
): Promise<BrowserReadiness> {
  const [playwright, cuaDriverHealthy, discovery] = await Promise.all([
    probePlaywrightAvailability(),
    probeCuaDriverHealth(),
    diagnoseSystemCdp().catch(() => ({
      endpoint: null,
      reason: 'endpoint-unreachable' as const,
      hint: SYSTEM_CDP_HINT,
    })),
  ]);
  const systemCdp = {
    available: Boolean(discovery.endpoint),
    ...(discovery.reason ? { reason: discovery.reason } : {}),
    ...(discovery.hint ? { hint: discovery.hint } : {}),
  };
  return {
    ...playwright,
    cuaDriverHealthy,
    activeTier: routing?.tier ?? null,
    fallthroughReasons: routing?.fallthroughReasons ?? [],
    systemCdp,
    summary: [
      `Playwright: ${playwright.playwrightAvailable ? 'available' : 'missing'}`,
      `Chromium: ${playwright.chromiumAvailable ? 'available' : 'missing'}`,
      `CUA Driver: ${cuaDriverHealthy ? 'ready' : 'not ready'}`,
      `System browser: ${systemCdp.available ? 'connectable' : `not found (${systemCdp.hint})`}`,
      ...(routing?.tier ? [`Active tier: ${routing.tier}`] : []),
      ...(routing?.fallthroughReasons.length
        ? [`Skipped: ${routing.fallthroughReasons.join('; ')}`]
        : []),
    ].join(' · '),
  };
}
