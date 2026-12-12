import { expect, type TestInfo } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  launchElectronApp,
  launchPackagedRenderer,
  stopIsolatedStandardGateway,
  usesStandardGatewayForE2E,
} from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

const normalPrompt = 'Ponytail acceptance plain turn';
const skillPrompt = 'Ponytail acceptance explicit turn';
const modeRule = 'Preserve existing interface semantics and existing test assertions';

export async function verifyPonytailChat(testInfo: TestInfo, executablePath?: string) {
  // Installed builds cold-start a bundled gateway on both launches, then a model worker.
  const coldStart = !!executablePath || process.platform === 'win32';
  const replyTimeout = coldStart ? 50_000 : 15_000;
  testInfo.setTimeout(coldStart ? 175_000 : 120_000);
  const userDataDir = await mkdtemp(path.join(tmpdir(), 'newcc-ponytail-'));
  const home = path.join(userDataDir, 'oria-core');
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    if (request.url?.endsWith('/models')) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'mimo-v2.6-pro' }] }));
      return;
    }
    if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    requests.push(body);
    const input = JSON.parse(body) as { stream?: boolean };
    const reply = body.includes(modeRule) ? 'Ponytail skill received' : 'Plain prompt received';
    const result = {
      id: 'chatcmpl-ponytail',
      created: 1,
      model: 'mimo-v2.6-pro',
      choices: [
        { index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' },
      ],
    };
    if (!input.stream) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ ...result, object: 'chat.completion' }));
      return;
    }
    response.setHeader('Content-Type', 'text/event-stream');
    response.write(
      `data: ${JSON.stringify({
        ...result,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }],
      })}\n\n`
    );
    response.end(
      `data: ${JSON.stringify({
        ...result,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      })}\n\ndata: [DONE]\n\n`
    );
  });
  let desktop: Pick<Awaited<ReturnType<typeof launchElectronApp>>, 'page' | 'cleanup'> | undefined;
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture server is unavailable');
    const options = {
      userDataDir,
      executablePath,
      env: {
        NEW_CC_E2E: '0',
        NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
        NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
      },
    };
    const launch = () =>
      executablePath
        ? launchPackagedRenderer(executablePath, userDataDir, options.env)
        : launchElectronApp(options);
    desktop = await launch();
    await completeOriaCoreFirstRun(desktop.page, { waitReady: true, deferred: true });
    await desktop.cleanup();
    desktop = undefined;
    if (usesStandardGatewayForE2E()) await stopIsolatedStandardGateway(home, executablePath);
    await writeFile(
      path.join(home, 'config.yaml'),
      'model:\n  default: mimo-v2.6-pro\n  provider: xiaomi\n'
    );
    await writeFile(
      path.join(home, '.env'),
      `XIAOMI_API_KEY=ponytail-test-key\nXIAOMI_BASE_URL=http://127.0.0.1:${address.port}/v1\n`
    );

    desktop = await launch();
    const { page } = desktop;
    await expect
      .poll(
        () => page.evaluate(async () => (await window.electronAPI.oriaCore.getStatus()).state),
        { timeout: 60_000 }
      )
      .toBe('ready');
    expect(await readFile(path.join(home, 'skills', 'ponytail', 'SKILL.md'), 'utf8')).toContain(
      modeRule
    );
    await expect
      .poll(
        async () =>
          page.evaluate(
            async () =>
              (await window.electronAPI.oriaCore.listModelOptions({ profile: null })).current?.model
          ),
        { timeout: 45_000 }
      )
      .toBe('mimo-v2.6-pro');
    const composer = page.locator('[data-composer-input]');
    await expect(composer).toBeVisible();
    await composer.fill(normalPrompt);
    await page.locator('[data-composer-action="send"]').click();
    await expect(
      page.getByRole('paragraph').filter({ hasText: /^Plain prompt received$/ })
    ).toBeVisible({ timeout: replyTimeout });
    const plainRequest = requests.find((body) => body.includes(normalPrompt));
    expect(plainRequest).toBeDefined();
    expect(plainRequest).not.toContain(modeRule);

    await composer.fill(`/ponytail ${skillPrompt}`);
    await page.locator('[data-composer-action="send"]').click();
    await expect(
      page.getByRole('paragraph').filter({ hasText: /^Ponytail skill received$/ })
    ).toBeVisible({ timeout: replyTimeout });
    const skillRequest = requests.find(
      (body) => body.includes(skillPrompt) && body.includes(modeRule)
    );
    expect(skillRequest).toContain(`lite ${skillPrompt}`);

    if (process.platform === 'darwin') {
      const sidebar = page.locator('[data-shell-sidebar]');
      const main = page.locator('[data-shell-main-column]');
      for (const mode of ['light', 'dark'] as const) {
        await page.evaluate((theme) => window.electronAPI.setNativeTheme?.(theme), mode);
        await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
        // Both shell rails share the sidebar material. The message canvas
        // is painted by the nested main surface.
        const material =
          mode === 'light'
            ? 'color(srgb 0.92549 0.933333 0.945098 / 0.96)'
            : 'color(srgb 0.0745098 0.0862745 0.101961 / 0.96)';
        await expect(sidebar).toHaveCSS('background-color', material);
        await expect(main).toHaveCSS('background-color', material);
        await expect(main.locator('[data-shell-main-surface]')).toHaveCSS(
          'background-color',
          mode === 'light' ? 'rgb(245, 246, 247)' : 'rgb(14, 16, 19)'
        );
        await page.screenshot({ path: testInfo.outputPath(`ponytail-${mode}.png`) });
      }
    }
  } finally {
    await desktop?.cleanup();
    server.closeAllConnections();
    server.close();
    if (usesStandardGatewayForE2E()) {
      await stopIsolatedStandardGateway(home, executablePath);
    }
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  }
}
