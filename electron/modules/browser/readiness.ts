import { probePlaywrightAvailability } from './CDPClient';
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

export async function checkBrowserReadiness(): Promise<BrowserReadiness> {
  const [playwright, cuaDriverHealthy] = await Promise.all([
    probePlaywrightAvailability(),
    probeCuaDriverHealth(),
  ]);
  return {
    ...playwright,
    cuaDriverHealthy,
    summary: [
      `Playwright: ${playwright.playwrightAvailable ? 'available' : 'missing'}`,
      `Chromium: ${playwright.chromiumAvailable ? 'available' : 'missing'}`,
      `CUA Driver: ${cuaDriverHealthy ? 'ready' : 'not ready'}`,
    ].join(' · '),
  };
}
