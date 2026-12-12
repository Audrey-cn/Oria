// @vitest-environment node
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

it('generates a desktop entry with the URL argument and the default Electron sandbox', async () => {
  const load = createRequire(import.meta.url);
  const config = load('../../package.json').build;
  const { default: AppImageTarget } = load(
    'app-builder-lib/out/targets/appimage/AppImageTarget.js'
  );
  const target = new AppImageTarget(
    null,
    { platformSpecificBuildOptions: config.linux, config, appInfo: { buildVersion: 'test' } },
    { computeDesktopEntry: (_options: unknown, exec: string) => exec },
    'unused'
  );
  expect(await target.desktopEntry.value).toBe('AppRun %U');
});
