import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { launchElectronApp } from './electron-launch';
import { completeOriaCoreFirstRun, selectDraftProfile } from './oria-core-first-run';

const unknownError =
  /操作失败，请重试或运行诊断。|Something went wrong\. Try again or run diagnostics\./u;

interface FixtureModelIdentity {
  provider: string;
  model: string;
}

interface FixtureModelOption {
  id?: string;
  model?: string;
  name?: string;
  featured?: boolean;
  supports_fast?: boolean;
  supports_reasoning?: boolean;
  context_window?: number | null;
  input_price?: number | null;
  output_price?: number | null;
}

interface FixtureModelProvider {
  slug: string;
  name: string;
  configured: boolean;
  authenticated: boolean;
  is_user_defined?: boolean;
  models: Array<string | FixtureModelOption>;
}

interface FixtureProfileModels {
  profile: string | null;
  current: FixtureModelIdentity;
  providers: FixtureModelProvider[];
}

interface FixtureModelRequest {
  method: string;
  params: Record<string, unknown>;
}

interface FixtureAuthAttempt {
  provider: string;
  status: string;
}

interface FixtureSession {
  session_id?: string;
  title: string;
  profile: string | null;
  model_provider?: string;
  model?: string;
  deferred_model?: FixtureModelIdentity | null;
  once_model?: FixtureModelIdentity | null;
  prompts?: Array<{ text: string; provider: string; model: string }>;
  fast?: boolean;
  reasoning_effort?: 'none' | 'medium';
}

interface FixtureState {
  sessions: FixtureSession[];
  modelAuthority: {
    profiles: Record<'main' | 'qa', FixtureProfileModels>;
    requests: FixtureModelRequest[];
    authAttempts: FixtureAuthAttempt[];
  };
}

const API_KEY_SECRET = 'fixture-api-key-must-not-echo';
const OAUTH_CODE_SECRET = 'fixture-oauth-code-must-not-echo';
const PRIVATE_PROVIDER_PATTERN = /openai-compatible-\d+/u;
const MAIN_PROFILE_VALUE = '__oria_core_main_profile__';

let fixtureRoot = '';
let fixtureStatePath = '';
let userDataDir = '';
let discoveryUrl = '';
const discovery = createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== '/v1/models') {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ data: [{ id: 'lab-v1' }, { id: 'lab-v2' }] }));
});

async function discoverAndSave(form: Locator, model: string) {
  await form.locator('[data-model-center-test-provider]').click();
  const groups = form.locator('[data-discovered-model-curator]');
  await expect(groups).toBeVisible();
  for (const id of ['lab-v1', 'lab-v2']) {
    const option = groups.locator('input[type="checkbox"][aria-label="' + id + '"]');
    await expect(option).toHaveCount(1);
    if (!(await option.isVisible()))
      await groups
        .locator('details:not([open])')
        .filter({ has: option.page().locator('input[aria-label="' + id + '"]') })
        .locator('summary')
        .click();
    await option.check();
    await expect(option).toBeChecked();
  }
  await form.getByLabel(/Default model|默认模型/u).selectOption(model);
  await expect(form.getByLabel(/Default model|默认模型/u)).toHaveValue(model);
  await form.locator('[data-model-center-save-provider]').click();
  await expect(form).toHaveCount(0);
}

test.describe.serial('Hermes visible model authority', () => {
  test.beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      discovery.once('error', reject);
      discovery.listen(0, '127.0.0.1', resolve);
    });
    const address = discovery.address();
    if (!address || typeof address === 'string') throw new Error('Discovery fixture has no port');
    discoveryUrl = 'http://127.0.0.1:' + address.port + '/v1';
    fixtureRoot = await mkdtemp(path.join(tmpdir(), 'new-cc-oria-core-model-authority-'));
    fixtureStatePath = path.join(fixtureRoot, 'gateway-state.json');
    userDataDir = path.join(fixtureRoot, 'user-data');
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve) => discovery.close(() => resolve()));
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  test('changes the default through the model picker, confirms cost and persists the selection', async () => {
    const launched = await launchModelAuthorityApp();
    try {
      const { page } = launched;
      const center = await openModelCenter(page);
      await expect(center.locator('[data-model-center-default]')).toContainText('gpt-5-fast');
      await chooseDefault(center, 'openai', 'gpt-5-pro');
      const confirm = page.locator('[data-model-center-confirm-action]');
      await expect(confirm).toBeVisible();
      await confirm.click();
      await expect.poll(async () => (await profileState('main')).current.model).toBe('gpt-5-pro');
      await chooseDefault(center, 'openai', 'gpt-5-fast');
      await expect.poll(async () => (await profileState('main')).current.model).toBe('gpt-5-fast');
      await closeSettings(page);
      await page.reload();
      await openModelCenter(page);
      await expect(page.locator('[data-model-center-default]')).toContainText('gpt-5-fast');
      await expect.poll(async () => (await profileState('main')).current.model).toBe('gpt-5-fast');
    } finally {
      await launched.cleanup();
    }
  });

  test('projects two Profile catalogs and completes secret-safe provider lifecycles through visible Settings', async () => {
    const launched = await launchModelAuthorityApp();
    try {
      const { app, page } = launched;
      const center = await openModelCenter(page);

      await expect(center.locator('[data-provider-option="openai"]')).toBeVisible();
      await expectCatalogParity(center, await profileState('main'));
      const catalog = await page.evaluate(() =>
        window.electronAPI.oriaCore.listModelOptions({ profile: null })
      );
      const openai = catalog.providers.find((provider) => provider.slug === 'openai')!;
      expect(openai.models.find((model) => model.model === 'gpt-5-fast')).toMatchObject({
        featured: true,
        supportsFast: true,
        contextWindow: 128000,
        inputPrice: 1.25,
      });
      expect(openai.models.find((model) => model.model === 'gpt-5-pro')).toMatchObject({
        supportsReasoning: true,
        warning: 'Higher fixture cost',
      });
      // The app-wide center manages the main profile. Profile transfer is now a desktop API operation.
      const qa = await page.evaluate(() =>
        window.electronAPI.oriaCore.listModelOptions({ profile: 'qa' })
      );
      expect(qa.current).toEqual((await profileState('qa')).current);
      expect(qa.providers.map((p) => p.slug)).toEqual(catalog.providers.map((p) => p.slug));
      const preview = await page.evaluate(() =>
        window.electronAPI.oriaCore.preflightCopyProfileModels({
          sourceProfile: null,
          targetProfile: 'qa',
          providers: ['openai'],
        })
      );
      expect(preview).toMatchObject({
        continuousSync: false,
        providers: [{ provider: 'openai', ok: true, credentialEffect: 'copied_by_oria_core' }],
      });
      expect(
        (await profileState('qa')).providers.some((p) => p.slug === 'openai' && p.configured)
      ).toBe(false);
      const copied = await page.evaluate(() =>
        window.electronAPI.oriaCore.copyProfileModels({
          sourceProfile: null,
          targetProfile: 'qa',
          providers: ['openai'],
        })
      );
      expect(copied).toEqual(preview);
      expect((await profileState('qa')).providers.find((p) => p.slug === 'openai')).toMatchObject({
        configured: true,
      });
      const refreshed = await page.evaluate(() =>
        window.electronAPI.oriaCore.listModelOptions({ profile: 'qa', refresh: true })
      );
      expect(refreshed.providers.find((p) => p.slug === 'openai')).toMatchObject({
        configured: true,
      });
      await center.locator('[data-provider-option="ollama"]').click();
      await expect(center.locator('[data-model-center-local-refresh]')).toBeVisible();
      await center.locator('[data-model-center-local-refresh]').click();
      await center.locator('[data-model-center-delete-provider="ollama"]').click();
      await expect(page.getByRole('alertdialog')).toContainText(
        /Confirm provider deletion|确认删除服务商/u
      );
      await page.locator('[data-model-center-confirm-action]').click();
      await expect(center.locator('[data-provider-option="ollama"]')).toHaveCount(0);
      await expect(center.locator('[data-available-provider-option]')).toHaveCount(0);
      await center.locator('[data-model-center-add-provider]').click();
      const main = await profileState('main');
      const expectedAvailable = main.providers
        .filter((provider) => !provider.configured)
        .map((provider) => provider.slug);
      await expect
        .poll(() => dataValues(center, 'data-available-provider-option'))
        .toEqual(expectedAvailable);

      await center.locator('[data-available-provider-option="anthropic"]').click();
      await center.locator('[data-model-center-api-key]').fill(API_KEY_SECRET);
      await center.locator('[data-model-center-save-key]').click();
      await expect(center.locator('[data-provider-option="anthropic"]')).toBeVisible();
      await expect(center.locator('[data-model-center-api-key]')).toHaveValue('');
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

      await center.locator('[data-model-center-add-provider]').click();
      await center.locator('[data-available-provider-option="github-copilot"]').click();
      await center.locator('[data-model-center-oauth-start]').click();
      await expect(center.locator('[data-model-center-oauth-attempt]')).toBeVisible();
      await expect
        .poll(() => capturedExternalUrls(app))
        .toEqual([expect.stringMatching(/^https:\/\/auth\.fixture\.example\/fixture-oauth-/u)]);
      await center.getByLabel(/Authorization code|授权码/u).fill(OAUTH_CODE_SECRET);
      await center.getByRole('button', { name: /^(Complete|完成授权)$/u }).click();
      await expect(center.locator('[data-provider-option="github-copilot"]')).toBeVisible({
        timeout: 10000,
      });
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

      const copilot = center.locator('[data-provider-option="github-copilot"]');
      if ((await copilot.getAttribute('aria-expanded')) !== 'true') await copilot.click();
      await center.locator('[data-model-center-delete-provider="github-copilot"]').click();
      await page.locator('[data-model-center-confirm-action]').click();
      await center.locator('[data-model-center-add-provider]').click();
      await center.locator('[data-available-provider-option="github-copilot"]').click();
      await center.locator('[data-model-center-oauth-start]').click();
      await expect(center.locator('[data-model-center-oauth-attempt]')).toBeVisible();
      await center.getByRole('button', { name: /^(Cancel|取消)$/u }).click();
      await expect(center.locator('[data-model-center-oauth-attempt]')).toHaveCount(0);
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

      const beforeCustomCreate = await profileState('main');
      expect(beforeCustomCreate.providers.filter(({ is_user_defined }) => is_user_defined)).toEqual(
        []
      );
      await expect(center.locator('[data-provider-option="fixture-lab"]')).toHaveCount(0);
      await expect(center.locator('[data-available-provider-option="fixture-lab"]')).toHaveCount(0);
      await center.locator('[data-model-center-add-provider]').click();
      await center.locator('[data-model-center-create-custom-provider]').click();
      const customForm = center.locator('[data-model-center-custom-form]');
      await expect(customForm).toBeVisible();
      await customForm.getByLabel(/Provider name|服务商名称/u).fill('Fixture Lab');
      await customForm.getByLabel('Base URL').fill(discoveryUrl);
      await discoverAndSave(customForm, 'lab-v1');
      await expect(center.locator('[data-provider-option="fixture-lab"]')).toBeVisible();

      const state = await readFixtureState();
      const createRequest = state.modelAuthority.requests.find(
        ({ method, params }) => method === 'model.custom.upsert' && params.name === 'Fixture Lab'
      );
      expect(createRequest?.params).not.toHaveProperty('provider');
      expect(JSON.stringify(state.modelAuthority.requests)).not.toContain(API_KEY_SECRET);
      expect(JSON.stringify(state.modelAuthority.requests)).not.toContain(OAUTH_CODE_SECRET);
      expect(state.modelAuthority.authAttempts.map(({ status }) => status)).toEqual(
        expect.arrayContaining(['connected', 'cancelled'])
      );
    } finally {
      await launched.cleanup();
    }
  });

  test('persists custom/default authority and applies exact session, once, deferred, expensive, and failure semantics', async () => {
    const launched = await launchModelAuthorityApp();
    try {
      const { page } = launched;
      const center = await openModelCenter(page);
      const custom = center.locator('[data-provider-option="fixture-lab"]');
      await expect(custom).toBeVisible();
      await custom.click();
      await center.locator('[data-model-center-edit-provider="fixture-lab"]').click();
      const customForm = center.locator('[data-model-center-custom-form]');
      await customForm.getByLabel(/Provider name|服务商名称/u).fill('Fixture Lab Edited');
      await discoverAndSave(customForm, 'lab-v2');
      await expect(center.locator('[data-provider-option="fixture-lab"]')).toContainText(
        'Fixture Lab Edited'
      );

      await setProfileDefault(center, MAIN_PROFILE_VALUE, 'legacy-canonical', 'legacy-only');
      await setProfileDefault(center, MAIN_PROFILE_VALUE, 'openai', 'gpt-5-fast');
      await setProfileDefault(center, 'qa', 'qa-native', 'qa-reasoner');
      await setProfileDefault(center, 'qa', 'qa-native', 'qa-fast');

      await center.locator('[data-provider-option="fixture-lab"]').click();
      await center.locator('[data-model-center-delete-provider="fixture-lab"]').click();
      const deleteDialog = page.getByRole('alertdialog');
      await expect(deleteDialog).toContainText('Fixture Lab Edited');
      await expect(deleteDialog).toContainText(/Sessions: 2|会话：2/u);
      await expect(deleteDialog).toContainText(/Automations: 0|自动化：0/u);
      await deleteDialog.locator('[data-model-center-confirm-delete]').click();
      await expect(center.locator('[data-provider-option="fixture-lab"]')).toHaveCount(0);

      await closeSettings(page);
      await createConversation(page, null, 'Main authority session');
      await createConversation(page, 'qa', 'QA authority session');

      await page.reload();
      await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
      const mainRow = sessionRow(page, 'Main authority session');
      const qaRow = sessionRow(page, 'QA authority session');
      await expect(mainRow).toBeVisible();
      await expect(qaRow).toHaveCount(0);
      const qaSessions = await page.evaluate(() =>
        window.electronAPI.oriaCore.listSessions({ profile: 'qa' })
      );
      expect(qaSessions).toContainEqual(
        expect.objectContaining({ title: 'QA authority session', profile: 'qa' })
      );
      await mainRow.locator('button').first().click();
      await expect(page.locator('[data-shell-header-title]')).toContainText(
        'Main authority session'
      );

      const composer = page.locator('[data-composer-input]');
      await composer.fill('draft survives failed model switch');
      await page.locator('[data-oria-core-model-trigger]').click();
      await (
        await composerModelControl(page, 'data-oria-core-model-option', 'openai', 'fail-model')
      ).click();
      await expect(page.getByRole('menu', { name: /^(Model|模型)$/u })).toContainText(unknownError);
      await expect(composer).toHaveValue('draft survives failed model switch');

      await (
        await composerModelControl(page, 'data-oria-core-model-option', 'openai', 'gpt-5-pro')
      ).click();
      await expect(page.getByRole('alertdialog')).toContainText(
        /This model costs more|该模型单价较高/u
      );
      await page.locator('[data-confirm-expensive-model]').click();
      await expect(page.locator('[data-oria-core-model-trigger]')).toHaveText('gpt-5-pro');

      await page.locator('[data-oria-core-model-trigger]').click();
      const reasoningControl = page.locator('[data-oria-core-reasoning="medium"]');
      await expect(reasoningControl).toBeVisible();
      await page.locator('[data-oria-core-reasoning="none"]').click();
      await expect
        .poll(async () => (await sessionState('Main authority session')).reasoning_effort)
        .toBe('none');

      await (
        await composerModelControl(page, 'data-oria-core-model-once', 'openai', 'gpt-5-fast')
      ).click();
      await composer.fill('Consume one-turn model');
      await composer.press('Enter');
      await expect(page.locator('[data-message-role="user"]').last()).toContainText(
        'Consume one-turn model'
      );

      await composer.fill('[model-authority] stay busy');
      await composer.press('Enter');
      await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
      await page.locator('[data-oria-core-model-trigger]').click();
      await (
        await composerModelControl(page, 'data-oria-core-model-option', 'openai', 'gpt-5-fast')
      ).click();
      await page.locator('[data-oria-core-model-trigger]').click();
      await expect(
        await composerModelControl(page, 'data-oria-core-model-option', 'openai', 'gpt-5-fast')
      ).toHaveAttribute('aria-checked', 'true');
      const busy = await sessionState('Main authority session');
      expect(busy).toMatchObject({
        model_provider: 'openai',
        model: 'gpt-5-pro',
        deferred_model: { provider: 'openai', model: 'gpt-5-fast' },
      });
      expect(busy.prompts?.at(-1)).toMatchObject({
        text: '[model-authority] stay busy',
        provider: 'openai',
        model: 'gpt-5-pro',
      });
      const fastControl = page.locator('[data-oria-core-power="smarter"]');
      await expect(fastControl).toHaveAttribute('aria-checked', 'true');
      await page.locator('[data-oria-core-power="faster"]').click();
      await expect.poll(async () => (await sessionState('Main authority session')).fast).toBe(true);
      await page.locator('[data-oria-core-model-trigger]').click();

      const deferred = await sessionState('Main authority session');
      expect(deferred.deferred_model).toEqual({ provider: 'openai', model: 'gpt-5-fast' });
      const qaBeforeStop = await sessionState('QA authority session');
      expect(qaBeforeStop).toMatchObject({
        profile: 'qa',
        model_provider: 'qa-native',
        model: 'qa-fast',
      });

      await page.locator('[data-composer-action="stop"]').click();
      await expect(page.locator('[data-composer-action="send"]')).toBeVisible();
      await expect
        .poll(async () => (await sessionState('Main authority session')).deferred_model ?? null)
        .toBeNull();

      // The queued effort is written after the idle catalog refresh, which
      // can complete after the gateway has already cleared deferred_model.
      await expect
        .poll(
          async () =>
            (await readFixtureState()).modelAuthority.requests.filter(
              ({ method }) => method === 'config.set'
            ).length
        )
        .toBe(4);
      const state = await readFixtureState();
      const main = state.sessions.find(({ title }) => title === 'Main authority session');
      const qa = state.sessions.find(({ title }) => title === 'QA authority session');
      expect(state.modelAuthority.profiles.main.current).toEqual({
        provider: 'openai',
        model: 'gpt-5-fast',
      });
      expect(state.modelAuthority.profiles.qa.current).toEqual({
        provider: 'qa-native',
        model: 'qa-fast',
      });
      expect(main).toMatchObject({ model_provider: 'openai', model: 'gpt-5-fast' });
      expect(main?.once_model ?? null).toBeNull();
      expect(main).toMatchObject({ fast: true, reasoning_effort: 'none' });
      expect(main?.prompts?.find(({ text }) => text === 'Consume one-turn model')).toMatchObject({
        provider: 'openai',
        model: 'gpt-5-fast',
      });
      expect(qa).toMatchObject({ model_provider: 'qa-native', model: 'qa-fast' });
      const createRequests = state.modelAuthority.requests.filter(
        ({ method }) => method === 'session.create'
      );
      expect(
        createRequests.every(({ params }) => !('provider' in params) && !('model' in params))
      ).toBe(true);
      const capabilityRequests = state.modelAuthority.requests.filter(
        ({ method }) => method === 'config.set'
      );
      // The one-turn model inherits the selected effort and writes it to
      // the same live session before the next deferred model is applied.
      expect(capabilityRequests.map(({ params }) => params)).toEqual([
        expect.objectContaining({ key: 'reasoning', value: 'none' }),
        expect.objectContaining({ key: 'reasoning', value: 'none' }),
        expect.objectContaining({ key: 'fast', value: 'fast' }),
        expect.objectContaining({ key: 'reasoning', value: 'none' }),
      ]);
      expect(new Set(capabilityRequests.map(({ params }) => params.session_id)).size).toBe(1);
      for (const { params } of capabilityRequests) {
        expect(params).not.toHaveProperty('profile');
        expect(params.session_id).toMatch(/^fake-live-/u);
        expect(params.session_id).not.toBe(main?.session_id);
      }
    } finally {
      await launched.cleanup();
    }
  });

  test('relaunches persisted authority, repairs only a unique legacy identity, and keeps all model logs canonical', async () => {
    const launched = await launchModelAuthorityApp();
    try {
      const { page } = launched;
      const center = await openModelCenter(page);
      await expect(center.locator('[data-model-center-default]')).toContainText('gpt-5-fast');
      await expect(center.locator('[data-provider-option="fixture-lab"]')).toHaveCount(0);
      const qa = await page.evaluate(() =>
        window.electronAPI.oriaCore.listModelOptions({ profile: 'qa' })
      );
      expect(qa.current).toEqual({ provider: 'qa-native', model: 'qa-fast' });
      await closeSettings(page);

      await sessionRow(page, 'Legacy unique identity').locator('button').first().click();
      await expect(page.locator('[data-shell-header-title]')).toContainText(
        'Legacy unique identity'
      );
      await expect
        .poll(async () => {
          const session = await sessionState('Legacy unique identity');
          return { provider: session.model_provider, model: session.model };
        })
        .toEqual({ provider: 'legacy-canonical', model: 'legacy-only' });

      await sessionRow(page, 'Legacy ambiguous identity').locator('button').first().click();
      await expect(page.locator('[data-oria-shell-error]')).toContainText(unknownError);
      expect(await sessionState('Legacy ambiguous identity')).toMatchObject({
        model_provider: 'openai-compatible-2002',
        model: 'shared-ambiguous',
      });

      const state = await readFixtureState();
      const serializedRequests = JSON.stringify(state.modelAuthority.requests);
      expect(serializedRequests).not.toContain(API_KEY_SECRET);
      expect(serializedRequests).not.toContain(OAUTH_CODE_SECRET);
      expect(serializedRequests).not.toMatch(PRIVATE_PROVIDER_PATTERN);
      const providerRequests = state.modelAuthority.requests.filter(
        ({ method, params }) => method.startsWith('model.') && typeof params.provider === 'string'
      );
      expect(providerRequests.length).toBeGreaterThan(0);
      for (const { params } of providerRequests) {
        expect(String(params.provider)).toMatch(/^[a-z][a-z0-9-]*$/u);
      }
    } finally {
      await launched.cleanup();
    }
  });
});

async function launchModelAuthorityApp() {
  const launched = await launchElectronApp({
    userDataDir,
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'model-authority',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: fixtureStatePath,
    },
  });
  await completeOriaCoreFirstRun(launched.page, { waitReady: true });
  await mkdir(path.join(userDataDir, 'oria-core', 'profiles', 'qa'), { recursive: true });
  await installExternalUrlCapture(launched.app);
  return launched;
}

async function installExternalUrlCapture(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const state = globalThis as unknown as { __oriaCoreModelAuthorityUrls?: string[] };
    state.__oriaCoreModelAuthorityUrls = [];
    const mutableShell = shell as unknown as { openExternal(url: string): Promise<void> };
    mutableShell.openExternal = async (url: string) => {
      state.__oriaCoreModelAuthorityUrls!.push(url);
    };
  });
}

async function capturedExternalUrls(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => {
    const state = globalThis as unknown as { __oriaCoreModelAuthorityUrls?: string[] };
    return [...(state.__oriaCoreModelAuthorityUrls ?? [])];
  });
}

async function readFixtureState(): Promise<FixtureState> {
  return JSON.parse(await readFile(fixtureStatePath, 'utf8')) as FixtureState;
}

async function profileState(profile: 'main' | 'qa'): Promise<FixtureProfileModels> {
  return (await readFixtureState()).modelAuthority.profiles[profile];
}

async function sessionState(title: string): Promise<FixtureSession> {
  const session = (await readFixtureState()).sessions.find(
    (candidate) => candidate.title === title
  );
  if (!session) throw new Error(`Fixture session not found by visible title: ${title}`);
  return session;
}

async function openModelCenter(page: Page): Promise<Locator> {
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  await page.locator('[data-oria-core-model-trigger]').click();
  await page.locator('[data-manage-oria-core-models]').click();
  const settings = page.locator('[data-settings-shell]');
  await expect(settings).toBeVisible();
  const models = settings.locator('[data-settings-nav-item="models"]');
  await expect(models).toHaveAttribute('aria-current', 'page');
  const center = settings.locator('[data-oria-core-model-center]');
  await expect(center).toBeVisible();
  return page.locator('body');
}

async function closeSettings(page: Page): Promise<void> {
  await page.locator('[data-settings-back-button]').click();
  await expect(page.locator('[data-settings-shell]')).toHaveCount(0);
}

async function dataValues(root: Locator, attribute: string): Promise<string[]> {
  return root
    .locator(`[${attribute}]`)
    .evaluateAll(
      (elements, name) =>
        elements
          .map((element) => element.getAttribute(name))
          .filter((value): value is string => !!value),
      attribute
    );
}

function modelId(option: string | FixtureModelOption): string {
  return typeof option === 'string' ? option : (option.id ?? option.model ?? '');
}

async function expectCatalogParity(center: Locator, profile: FixtureProfileModels): Promise<void> {
  const configured = profile.providers.filter((provider) => provider.configured);
  await expect
    .poll(() => dataValues(center, 'data-provider-option'))
    .toEqual(configured.map((provider) => provider.slug));
  for (const provider of configured) {
    const row = center.locator(`[data-provider-option="${provider.slug}"]`);
    await expect(row).toContainText(provider.name);
    // The profile's focused provider is auto-expanded; clicking an expanded row
    // would collapse it and hide the model options.
    if ((await row.getAttribute('aria-expanded')) !== 'true') {
      await row.click();
    }
    const panel = center.locator(`[id="oria-core-provider-panel-${provider.slug}"]`);
    await expect(panel.getByRole('checkbox')).toHaveCount(provider.models.length);
    for (const option of provider.models)
      await expect(
        panel.getByRole('checkbox', { name: modelId(option), exact: true })
      ).toBeChecked();
  }
  await expect(center.locator('[data-model-center-default]')).toContainText(profile.current.model);
}

async function chooseDefault(center: Locator, provider: string, model: string) {
  const toggle = center.locator('[data-model-center-change-model]');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await (
    await composerModelControl(center.page(), 'data-oria-core-model-option', provider, model)
  ).click();
}

async function setProfileDefault(
  center: Locator,
  profile: typeof MAIN_PROFILE_VALUE | 'qa',
  provider: string,
  model: string
) {
  if (profile === 'qa') {
    const result = await center.page().evaluate(
      ({ provider, model }) =>
        window.electronAPI.oriaCore.setModel({
          profile: 'qa',
          provider,
          model,
          scope: 'profile',
        }),
      { provider, model }
    );
    expect(result).toMatchObject({
      provider,
      model,
      scope: 'profile',
      confirmationRequired: false,
    });
  } else {
    await chooseDefault(center, provider, model);
    await expect(center.locator('[data-model-center-default]')).toContainText(model);
  }
  await expect
    .poll(async () => (await profileState(profile === 'qa' ? 'qa' : 'main')).current)
    .toEqual({ provider, model });
}

async function createConversation(page: Page, profile: 'qa' | null, title: string): Promise<void> {
  await page
    .getByRole('complementary')
    .getByRole('button', { name: /^(New conversation|新建对话|New chat|新对话)$/u })
    .first()
    .click();
  const composer = page.locator('[data-composer-input]');
  if (profile) {
    await selectDraftProfile(page, profile);
    await expect(page.locator('[data-composer-context-chip]')).toContainText(profile);
  }
  await composer.fill(title);
  await composer.press('Enter');
  await expect(page.locator('[data-message-role="user"]').last()).toContainText(title);
  await expect
    .poll(
      async () =>
        (await readFixtureState()).sessions.find(
          (item) => item.title === title && item.profile === profile
        )?.model
    )
    .toBe(profile ? 'qa-fast' : 'gpt-5-fast');
}

function sessionRow(page: Page, title: string): Locator {
  return page.locator('[data-sidebar-thread-row]').filter({ hasText: title });
}

async function composerModelControl(
  page: Page,
  attribute: 'data-oria-core-model-option' | 'data-oria-core-model-once',
  provider: string,
  model: string
): Promise<Locator> {
  const control = page.locator(`[${attribute}]`).filter({ visible: true });
  const expected = `${provider}\u0000${model}`;
  await expect
    .poll(async () =>
      control.evaluateAll(
        (elements, name) => elements.map((element) => element.getAttribute(name)),
        attribute
      )
    )
    .toContain(expected);
  const controls = page.locator(`[${attribute}]`);
  for (let index = 0; index < (await controls.count()); index += 1) {
    const candidate = controls.nth(index);
    if ((await candidate.getAttribute(attribute)) === expected) return candidate;
  }
  throw new Error(`Visible composer model control not found: ${provider}/${model}`);
}
