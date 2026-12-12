import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  getRuntimeConfig: vi.fn(),
  getPath: vi.fn(),
  spawn: vi.fn(),
  stat: vi.fn(),
  realpath: vi.fn(),
  homedir: vi.fn(() => '/home/tester'),
}));

vi.mock('node:child_process', () => ({
  execFile: mocks.execFile,
  spawn: mocks.spawn,
  default: { execFile: mocks.execFile, spawn: mocks.spawn },
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: mocks.stat,
    realpath: mocks.realpath,
    default: { ...actual, stat: mocks.stat, realpath: mocks.realpath },
  };
});
vi.mock('electron', async (importOriginal) => {
  const actual = await importOriginal<typeof import('electron')>();
  return { ...actual, app: { getPath: mocks.getPath } };
});
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: mocks.homedir, default: { ...actual, homedir: mocks.homedir } };
});
vi.mock('../../electron/modules/model-settings/service', () => ({
  modelSettingsService: { getRuntimeConfig: mocks.getRuntimeConfig },
}));

import { RoutingPolicyStore } from '../../electron/modules/cli-agent-bot/routing-policy';
import { CliAgentBotService } from '../../electron/modules/cli-agent-bot/service';

function childProcess() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
    kill: vi.fn(() => true),
  });
}

function sender(id = 1) {
  return Object.assign(new EventEmitter(), {
    id,
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
  });
}

const validInput = {
  engine: 'codex-cli' as const,
  prompt: 'Explain $(touch /tmp/never-executed); "quoted"\n中文',
  sessionKey: 'session-a',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  mocks.homedir.mockReturnValue('/home/tester');
  mocks.realpath.mockImplementation(async (path: string) => resolve(path));
  mocks.stat.mockResolvedValue({ isDirectory: () => true });
  mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
    callback(null, 'agent 1.2.3\n', '');
  });
  mocks.spawn.mockImplementation(() => childProcess());
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('CLI agent binary detection', () => {
  it('probes all four home binaries with a bounded, shell-free version command', async () => {
    const statuses = await new CliAgentBotService().detect();

    expect(statuses).toEqual([
      {
        engine: 'codex-cli',
        available: true,
        path: '/home/tester/.local/bin/codex',
        version: 'agent 1.2.3',
      },
      {
        engine: 'claude-code',
        available: true,
        path: '/home/tester/.local/bin/claude',
        version: 'agent 1.2.3',
      },
      {
        engine: 'antigravity-cli',
        available: true,
        path: '/home/tester/.local/bin/agy',
        version: 'agent 1.2.3',
      },
      {
        engine: 'grok-cli',
        available: true,
        path: '/home/tester/.local/bin/grok',
        version: 'agent 1.2.3',
      },
    ]);
    for (const [file, args, options] of mocks.execFile.mock.calls) {
      expect(file).toMatch(/\.local\/bin\/(codex|claude|agy|grok)$/);
      expect(args).toEqual(['--version']);
      expect(options).toMatchObject({ timeout: 3000, shell: false });
    }
  });

  it('falls back to an absolute PATH executable when a home binary is missing', async () => {
    vi.stubEnv('PATH', '/test-bin');
    mocks.execFile.mockImplementation((file, _args, _options, callback) => {
      if (file.startsWith('/test-bin/')) callback(null, 'agent 2.0\n', '');
      else callback(new Error('ENOENT'), '', '');
    });

    expect(await new CliAgentBotService().detect()).toEqual([
      { engine: 'codex-cli', available: true, path: '/test-bin/codex', version: 'agent 2.0' },
      { engine: 'claude-code', available: true, path: '/test-bin/claude', version: 'agent 2.0' },
      { engine: 'antigravity-cli', available: true, path: '/test-bin/agy', version: 'agent 2.0' },
      { engine: 'grok-cli', available: true, path: '/test-bin/grok', version: 'agent 2.0' },
    ]);
    expect(mocks.execFile).toHaveBeenCalledTimes(8);
  });

  it('reports unavailable binaries without throwing on probe failures', async () => {
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      callback(new Error('ENOENT'), '', '');
    });

    expect(await new CliAgentBotService().detect()).toEqual([
      { engine: 'codex-cli', available: false },
      { engine: 'claude-code', available: false },
      { engine: 'antigravity-cli', available: false },
      { engine: 'grok-cli', available: false },
    ]);
    expect(await new CliAgentBotService().run(validInput, sender())).toMatchObject({ ok: false });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});

describe('CLI agent process execution', () => {
  it.each([
    ['antigravity-cli', 'agy'],
    ['grok-cli', 'grok'],
  ])('validates and runs %s headlessly without a shell', async (engine, binary) => {
    const service = new CliAgentBotService();
    expect(await service.testEngine({ engine })).toMatchObject({
      ok: true,
      path: '/home/tester/.local/bin/' + binary,
      version: 'agent 1.2.3',
    });
    expect(await service.run({ ...validInput, engine }, sender())).toMatchObject({ ok: true });
    const [[file, args, options]] = mocks.spawn.mock.calls;
    expect(file).toBe('/home/tester/.local/bin/' + binary);
    expect(args).toContain(engine === 'antigravity-cli' ? '--input-format' : '-p');
    expect(options.shell).toBe(false);
  });

  it.each([
    [
      'codex-cli',
      'deepseek',
      'deepseek-flash',
      'https://api.deepseek.com/v1',
      'ORIA_CLI_API_KEY',
      'CODEX_HOME',
    ],
    [
      'claude-code',
      'anthropic',
      'claude-sonnet',
      'https://api.anthropic.com',
      'ANTHROPIC_API_KEY',
      'CLAUDE_CONFIG_DIR',
    ],
    [
      'antigravity-cli',
      'gemini',
      'gemini-3.1-pro',
      'https://generativelanguage.googleapis.com/v1beta/openai',
      'GEMINI_API_KEY',
      'HOME',
    ],
    ['grok-cli', 'xai', 'grok-4', 'https://api.x.ai/v1', 'XAI_API_KEY', 'GROK_HOME'],
  ] as const)(
    'pins %s to its slot model and cleans up its private configuration',
    async (engine, provider, model, baseUrl, key, dir) => {
      const root = mkdtempSync(join(tmpdir(), 'oria-cli-route-'));
      try {
        mocks.getPath.mockReturnValue(root);
        const store = new RoutingPolicyStore(root);
        const policy = store.get();
        policy.engines[engine] = {
          authMode: 'oria-inject',
          injectedProviderId: 'custom:legacy',
          injectedModelId: 'obsolete-model',
        };
        store.save(policy);
        mocks.getRuntimeConfig.mockResolvedValue({
          providerId: provider,
          apiKey: 'private-pool-key',
          baseUrl,
        });
        const service = new CliAgentBotService(() => store);
        const input = { ...validInput, engine };
        expect(await service.run({ ...input, model: 'default' }, sender())).toMatchObject({
          ok: true,
        });
        expect(mocks.getRuntimeConfig).not.toHaveBeenCalled();
        expect(mocks.spawn.mock.calls[0][1].join(' ')).not.toContain('obsolete-model');
        mocks.spawn.mock.results[0].value.emit('close', 0);

        expect(
          await service.run({ ...input, model: `api:${provider}/${model}` }, sender())
        ).toMatchObject({ ok: true });
        expect(mocks.getRuntimeConfig).toHaveBeenCalledExactlyOnceWith(provider, model);
        const [, args, { env }] = mocks.spawn.mock.calls[1];
        const isolated = env[dir] as string;
        expect(existsSync(isolated)).toBe(true);
        expect(env[key]).toBe('private-pool-key');
        expect(args.join(' ')).toContain(model);
        expect(args.join(' ')).not.toContain('private-pool-key');
        if (engine === 'codex-cli') {
          expect(args).toContain('model_providers.oria_inject.base_url="https://api.deepseek.com"');
          expect(args).toContain('model_providers.oria_inject.wire_api="responses"');
        } else if (engine === 'antigravity-cli') {
          const path = join(isolated, '.gemini/antigravity-cli/settings.json');
          expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ modelProvider: 'gemini' });
          expect(env.GOOGLE_GEMINI_BASE_URL).toBe('https://generativelanguage.googleapis.com');
        } else if (engine === 'grok-cli') {
          const config = readFileSync(join(isolated, 'config.toml'), 'utf8');
          expect(config).toContain('base_url = "https://api.x.ai/v1"');
          expect(config).not.toContain('private-pool-key');
        }
        mocks.spawn.mock.results[1].value.emit('close', 0);
        expect(existsSync(isolated)).toBe(false);
        expect(store.get().engines[engine].injectedModelId).toBe('obsolete-model');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it.each([
    ['codex-cli', 'openai', 'OPENAI_API_KEY', 'ORIA_CLI_API_KEY'],
    ['claude-code', 'anthropic', 'ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY'],
  ] as const)(
    'isolates injected %s credentials by direct Bot session, including a missing profile key',
    async (engine, provider, key, childKey) => {
      const root = mkdtempSync(join(tmpdir(), 'oria-cli-direct-'));
      try {
        mocks.getPath.mockReturnValue(root);
        vi.stubEnv('ORIA_ENGINE_HOME', join(root, 'oria-core'));
        const store = new RoutingPolicyStore(root);
        const policy = store.get();
        policy.engines[engine] = {
          authMode: 'oria-inject',
          injectedProviderId: provider,
          injectedModelId: 'test-model',
        };
        store.save(policy);
        mocks.getRuntimeConfig.mockResolvedValue({
          providerId: provider,
          apiKey: 'global-key',
          baseUrl: 'https://gateway.invalid',
        });
        const profile = join(root, 'oria-core', 'profiles', 'research');
        mkdirSync(profile, { recursive: true });
        writeFileSync(join(profile, '.env'), `${key}=research-key\n`, { mode: 0o600 });
        const service = new CliAgentBotService(() => store);
        const run = (sessionKey: string) =>
          service.run({ ...validInput, engine, sessionKey }, sender());
        expect(await run('cli-bot:profile:research')).toMatchObject({ ok: true });
        const injected = mocks.spawn.mock.calls[0][2].env[childKey];
        mocks.spawn.mock.results[0].value.emit('close', 0);
        expect(injected).toBe('research-key');
        expect(await run('cli-bot:profile:missing')).toMatchObject({
          ok: false,
          error: expect.stringContaining('does not have an API key'),
        });
        expect(mocks.getRuntimeConfig).not.toHaveBeenCalled();
        expect(mocks.spawn).toHaveBeenCalledOnce();
        expect(await run('cli-bot:default')).toMatchObject({ ok: true });
        mocks.spawn.mock.results[1].value.emit('close', 0);
        expect(mocks.spawn.mock.calls[1][2].env[childKey]).toBe('global-key');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it('uses named-profile credentials for Antigravity without loading legacy global settings', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oria-cli-profile-'));
    try {
      mocks.getPath.mockReturnValue(root);
      const profile = join(root, 'oria-core', 'profiles', 'research');
      mkdirSync(profile, { recursive: true });
      writeFileSync(join(profile, '.env'), 'GEMINI_API_KEY=profile-gemini-key\n', { mode: 0o600 });
      const service = new CliAgentBotService(() => new RoutingPolicyStore(root));
      expect(
        await service.run(
          {
            ...validInput,
            engine: 'antigravity-cli',
            model: 'api:google/gemini-pro',
            profile: 'research',
          },
          sender()
        )
      ).toMatchObject({ ok: true });
      expect(mocks.getRuntimeConfig).not.toHaveBeenCalled();
      expect(mocks.spawn.mock.calls[0][2].env.GEMINI_API_KEY).toBe('profile-gemini-key');
      mocks.spawn.mock.results[0].value.emit('close', 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects incompatible slot selections before running the CLI', async () => {
    const service = new CliAgentBotService();
    expect(
      await service.run(
        {
          ...validInput,
          engine: 'grok-cli',
          model: 'api:gemini/gemini-pro',
        },
        sender()
      )
    ).toEqual({ ok: false, error: 'The selected provider is incompatible with the CLI engine.' });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it.each(['SUCCESS', 'ERROR'])(
    'consumes Antigravity stream responses with terminal status %s',
    async (status) => {
      const service = new CliAgentBotService();
      const proc = childProcess();
      const owner = sender();
      mocks.spawn.mockReturnValue(proc);
      await service.run({ ...validInput, engine: 'antigravity-cli' }, owner);
      expect(JSON.parse(proc.stdin.end.mock.lastCall?.[0])).toEqual({
        event: 'user',
        message: { content: validInput.prompt },
      });
      const frame = JSON.stringify({ event: 'result', result: { status, response: 'completed' } });
      proc.stdout.emit('data', frame.slice(0, 25));
      proc.stdout.emit('data', frame.slice(25) + '\n');
      proc.emit('close', 0);
      const events = owner.send.mock.calls.map(([, event]) => event);
      expect(events.map(({ type }) => type)).toEqual(
        status === 'SUCCESS' ? ['delta', 'done'] : ['error']
      );
      if (status === 'SUCCESS') expect(events[0].text).toBe('completed');
    }
  );

  it.each([
    ['codex-cli', 'openai-compatible', 'ORIA_CLI_API_KEY'],
    ['claude-code', 'anthropic-compatible', 'ANTHROPIC_API_KEY'],
    ['claude-code', 'mimo', 'ANTHROPIC_API_KEY'],
  ] as const)(
    'injects the selected model and uses the saved executable for %s',
    async (engine, provider, credential) => {
      const root = mkdtempSync(join(tmpdir(), 'oria-cli-run-'));
      try {
        mocks.getPath.mockReturnValue(root);
        const store = new RoutingPolicyStore(root);
        const policy = store.get();
        const customBinaryPath = join(root, 'engine with spaces');
        policy.engines[engine] = {
          authMode: 'oria-inject',
          injectedProviderId: 'orchestrator-gateway',
          injectedModelId: 'custom/model',
          customBinaryPath,
          extraEnv: { TEST_CUSTOM_VAR: 'test', TEST_PRIVATE_TOKEN: 'extra-secret' },
        };
        store.save(policy);
        mocks.getRuntimeConfig.mockResolvedValue({
          providerId: provider,
          modelId: 'custom/model',
          baseUrl: 'https://gateway.invalid',
          ...(provider === 'mimo'
            ? { headers: { 'api-key': 'provider-private-key' } }
            : { apiKey: 'provider-private-key' }),
        });

        const service = new CliAgentBotService(() => store);
        expect(await service.run({ ...validInput, engine }, sender())).toMatchObject({ ok: true });
        expect(mocks.getRuntimeConfig).toHaveBeenCalledWith('orchestrator-gateway', 'custom/model');
        expect(mocks.execFile).toHaveBeenCalledWith(
          customBinaryPath,
          ['--version'],
          expect.objectContaining({
            timeout: 3000,
            env: expect.not.objectContaining({ TEST_PRIVATE_TOKEN: expect.any(String) }),
          }),
          expect.any(Function)
        );
        const [[file, args, options]] = mocks.spawn.mock.calls;
        expect(file).toBe(customBinaryPath);
        expect(args).toContain('--model=custom/model');
        expect(args.join(' ')).not.toContain('provider-private-key');
        if (engine === 'claude-code') {
          const settingsPath = args[args.indexOf('--settings') + 1];
          expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toMatchObject({
            permissions: { denyInsteadOfPrompting: true },
            env: { ANTHROPIC_BASE_URL: 'https://gateway.invalid' },
          });
          if (process.platform !== 'win32') expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
          mocks.spawn.mock.results[0].value.emit('close', 0);
          expect(existsSync(settingsPath)).toBe(false);
        } else {
          expect(args.join(' ')).toContain('https://gateway.invalid');
        }
        expect(options.env).toMatchObject({
          [credential]: 'provider-private-key',
          TEST_CUSTOM_VAR: 'test',
          TEST_PRIVATE_TOKEN: 'extra-secret',
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it('resolves task routes through the service using the saved policy', () => {
    const root = mkdtempSync(join(tmpdir(), 'oria-cli-route-'));
    try {
      const service = new CliAgentBotService(() => new RoutingPolicyStore(root));
      const policy = service.getRoutingPolicy();
      policy.slots.frontend = { engine: 'antigravity-cli', model: 'api:gemini/gemini-3.1-pro' };
      service.saveRoutingPolicy(policy);
      expect(service.resolveTaskRoute('frontend')).toEqual({
        engine: 'antigravity-cli',
        model: 'api:gemini/gemini-3.1-pro',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    {
      engine: 'claude-code',
      provider: 'xiaomi',
      model: 'mimo-v2-pro',
      endpoint: 'https://mimo.invalid/anthropic',
      credentials:
        'XIAOMI_API_KEY="hermes-private-key"\nXIAOMI_BASE_URL=https://mimo.invalid/anthropic\n',
      yaml: '',
      recovered: false,
    },
    {
      engine: 'claude-code',
      provider: 'deepseek',
      model: 'deepseek-chat',
      endpoint: 'https://api.deepseek.com/anthropic',
      credentials: 'DEEPSEEK_API_KEY=hermes-private-key\n',
      yaml: '',
      recovered: true,
    },
    {
      engine: 'codex-cli',
      provider: 'custom:company-gateway',
      model: 'team/model',
      endpoint: 'https://gateway.invalid/v1',
      credentials: 'ORIA_CORE_CUSTOM_COMPANY_GATEWAY_API_KEY=hermes-private-key\n',
      yaml: [
        'providers:',
        '  company-gateway:',
        '    base_url: https://gateway.invalid/v1',
        '    key_env: ORIA_CORE_CUSTOM_COMPANY_GATEWAY_API_KEY',
        '    api_mode: codex_responses',
      ].join('\n'),
      recovered: false,
    },
  ] as const)('injects Hermes-only $provider into $engine', async (fixture) => {
    const { engine, provider, model, endpoint, credentials, yaml, recovered } = fixture;
    const root = mkdtempSync(join(tmpdir(), 'oria-cli-oria-core-'));
    try {
      mocks.getPath.mockReturnValue(root);
      let oriaCore = join(root, 'oria-core');
      if (recovered) {
        const id = '00000000-0000-4000-8000-000000000001';
        const control = join(root, 'hermes-control');
        mkdirSync(control);
        writeFileSync(
          join(control, 'active-instance.json'),
          JSON.stringify({ formatVersion: 1, id })
        );
        oriaCore = join(root, `hermes-recovered-${id}`);
      }
      mkdirSync(oriaCore);
      writeFileSync(join(oriaCore, '.env'), credentials, { mode: 0o600 });
      writeFileSync(join(oriaCore, 'config.yaml'), yaml);
      const store = new RoutingPolicyStore(root);
      const policy = store.get();
      policy.engines[engine] = {
        authMode: 'oria-inject',
        injectedProviderId: provider,
        injectedModelId: model,
        extraEnv: {
          ANTHROPIC_AUTH_TOKEN: 'previous-token',
          ANTHROPIC_MODEL: 'previous-model',
          OPENAI_API_KEY: 'previous-key',
          OPENAI_BASE_URL: 'https://previous.invalid',
        },
      };
      store.save(policy);
      mocks.getRuntimeConfig.mockResolvedValue(
        engine === 'claude-code' ? { providerId: 'mimo', modelId: model } : undefined
      );

      const service = new CliAgentBotService(() => store);
      expect(await service.run({ ...validInput, engine }, sender())).toMatchObject({ ok: true });
      const [[, args, { env }]] = mocks.spawn.mock.calls;
      expect(args).toContain('--model=' + model);
      expect(args.join(' ')).not.toContain('hermes-private-key');
      if (engine === 'claude-code') {
        const settingsPath = args[args.indexOf('--settings') + 1];
        const overrides = {
          ANTHROPIC_BASE_URL: endpoint,
          ANTHROPIC_AUTH_TOKEN: 'hermes-private-key',
          ANTHROPIC_API_KEY: 'hermes-private-key',
          ANTHROPIC_MODEL: model,
          ANTHROPIC_DEFAULT_SONNET_MODEL: model,
          ANTHROPIC_DEFAULT_OPUS_MODEL: model,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
        };
        expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toMatchObject({ env: overrides });
        expect(env).toMatchObject(overrides);
      } else {
        expect(env.ORIA_CLI_API_KEY).toBe('hermes-private-key');
        expect(env.OPENAI_API_KEY).toBeUndefined();
        expect(env.OPENAI_BASE_URL).toBeUndefined();
        expect(args).toContain(`model_providers.oria_inject.base_url="${endpoint}"`);
        expect(args).toContain('model_providers.oria_inject.wire_api="responses"');
      }
      mocks.spawn.mock.results[0].value.emit('close', 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('passes Codex explicit arguments, defaults to read-only home, and closes prompt stdin', async () => {
    const proc = childProcess();
    mocks.spawn.mockReturnValue(proc);

    expect(await new CliAgentBotService().run(validInput, sender())).toEqual({
      ok: true,
      runId: expect.any(String),
    });
    expect(mocks.spawn).toHaveBeenCalledWith(
      '/home/tester/.local/bin/codex',
      ['exec', '-s', 'read-only', '-c', 'approval_policy="never"', '-C', '/home/tester', '-'],
      expect.objectContaining({ shell: false, cwd: '/home/tester' })
    );
    expect(proc.stdin.end).toHaveBeenCalledWith(validInput.prompt);
  });

  it('preserves workspace-write and resolves the working directory for Codex', async () => {
    await new CliAgentBotService().run(
      { ...validInput, permissionMode: 'workspace-write', cwd: '/home/tester/project/../project' },
      sender()
    );

    expect(mocks.stat).toHaveBeenCalledWith('/home/tester/project');
    expect(mocks.spawn).toHaveBeenCalledWith(
      '/home/tester/.local/bin/codex',
      [
        'exec',
        '-s',
        'workspace-write',
        '-c',
        'approval_policy="never"',
        '-C',
        '/home/tester/project',
        '-',
      ],
      expect.objectContaining({ shell: false, cwd: '/home/tester/project' })
    );
  });

  it.each([
    ['read-only', 'dontAsk'],
    ['workspace-write', 'acceptEdits'],
  ] as const)(
    'maps Claude %s to %s and sends the prompt through stdin',
    async (permissionMode, mode) => {
      const proc = childProcess();
      mocks.spawn.mockReturnValue(proc);
      await new CliAgentBotService().run(
        { ...validInput, engine: 'claude-code', permissionMode, cwd: '/home/tester/project' },
        sender()
      );

      expect(mocks.spawn).toHaveBeenCalledWith(
        '/home/tester/.local/bin/claude',
        [
          '-p',
          '--permission-mode',
          mode,
          '--settings',
          '{"permissions":{"denyInsteadOfPrompting":true}}',
          ...(permissionMode === 'read-only' ? ['--tools', 'Read,Glob,Grep'] : []),
        ],
        expect.objectContaining({ shell: false, cwd: '/home/tester/project' })
      );
      expect(proc.stdin.end).toHaveBeenCalledWith(validInput.prompt);
    }
  );

  it('defaults an explicit project to unattended workspace writes', async () => {
    await new CliAgentBotService().run({ ...validInput, cwd: '/home/tester/project' }, sender());
    expect(mocks.spawn.mock.calls[0][1]).toEqual([
      'exec',
      '-s',
      'workspace-write',
      '-c',
      'approval_policy="never"',
      '-C',
      '/home/tester/project',
      '-',
    ]);
  });

  it.each(['codex-cli', 'claude-code'] as const)(
    'supports explicit autonomous posture for %s',
    async (engine) => {
      await new CliAgentBotService().run(
        { ...validInput, engine, cwd: '/home/tester/project', permissionPosture: 'autonomous' },
        sender()
      );
      expect(mocks.spawn.mock.calls[0][1]).toEqual(
        engine === 'codex-cli'
          ? [
              'exec',
              '-s',
              'danger-full-access',
              '-c',
              'approval_policy="never"',
              '-C',
              '/home/tester/project',
              '-',
            ]
          : [
              '-p',
              '--permission-mode',
              'bypassPermissions',
              '--settings',
              '{"permissions":{"denyInsteadOfPrompting":true}}',
            ]
      );
    }
  );

  it.each([
    { permissionPosture: 'unknown', cwd: '/home/tester/project' },
    { permissionPosture: 'autonomous' },
    { permissionPosture: 'autonomous', cwd: '/home/tester' },
    { permissionPosture: 'autonomous', cwd: '/home/tester/.ssh' },
    { permissionPosture: 'autonomous', cwd: '/home/tester/project', permissionMode: 'read-only' },
  ])('rejects invalid or unbounded autonomous permission requests %#', async (options) => {
    expect(
      await new CliAgentBotService().run({ ...validInput, ...options }, sender())
    ).toMatchObject({ ok: false });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('streams only to the requesting sender with per-run metadata and emits one done', async () => {
    const service = new CliAgentBotService();
    const first = sender(1);
    const second = sender(2);
    const proc = childProcess();
    mocks.spawn.mockReturnValueOnce(proc);
    const result = await service.run(validInput, first);
    await service.run({ ...validInput, engine: 'claude-code', sessionKey: 'session-b' }, second);
    if (!result.ok) throw new Error(result.error);

    proc.stdout.write('hello');
    proc.stderr.write('diagnostic');
    proc.emit('close', 0);
    proc.emit('close', 0);
    const base = { runId: result.runId, sessionKey: validInput.sessionKey, engine: 'codex-cli' };
    expect(first.send.mock.calls).toEqual([
      ['cli-agent-bot:event', { ...base, type: 'delta', text: 'hello' }],
      ['cli-agent-bot:event', { ...base, type: 'stderr', text: 'diagnostic' }],
      ['cli-agent-bot:event', { ...base, type: 'done', exitCode: 0 }],
    ]);
    expect(second.send).not.toHaveBeenCalled();
    expect(service.cancel(result.runId, first.id)).toEqual({ ok: false });
  });

  it('decodes UTF-8 output across chunks', async () => {
    const proc = childProcess();
    mocks.spawn.mockReturnValue(proc);
    const owner = sender();
    await new CliAgentBotService().run(validInput, owner);
    const bytes = Buffer.from('你好');

    proc.stdout.write(bytes.subarray(0, 2));
    proc.stdout.write(bytes.subarray(2));

    expect(owner.send.mock.calls.map(([, event]) => event.text).join('')).toBe('你好');
  });

  it('does not send to destroyed web contents and still retires the completed run', async () => {
    const proc = childProcess();
    mocks.spawn.mockReturnValue(proc);
    const owner = sender();
    const service = new CliAgentBotService();
    const result = await service.run(validInput, owner);
    if (!result.ok) throw new Error(result.error);
    owner.isDestroyed.mockReturnValue(true);

    proc.stdout.write('ignored');
    proc.stderr.write('ignored');
    proc.emit('close', 0);

    expect(owner.send).not.toHaveBeenCalled();
    expect(service.cancel(result.runId, owner.id)).toEqual({ ok: false });
  });

  it('cancels only a run owned by the calling sender', async () => {
    const service = new CliAgentBotService();
    const proc = childProcess();
    mocks.spawn.mockReturnValue(proc);
    const result = await service.run(validInput, sender(10));
    if (!result.ok) throw new Error(result.error);

    expect(service.cancel(result.runId, 11)).toEqual({ ok: false });
    expect(service.cancel('missing', 10)).toEqual({ ok: false });
    expect(proc.kill).not.toHaveBeenCalled();
    expect(service.cancel(result.runId, 10)).toEqual({ ok: true });
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it.each([1, null])(
    'emits error for unsuccessful exit %s and removes the run',
    async (exitCode) => {
      const service = new CliAgentBotService();
      const proc = childProcess();
      mocks.spawn.mockReturnValue(proc);
      const owner = sender();
      const result = await service.run(validInput, owner);
      if (!result.ok) throw new Error(result.error);

      proc.emit('close', exitCode, exitCode === null ? 'SIGTERM' : null);

      expect(owner.send).toHaveBeenCalledWith(
        'cli-agent-bot:event',
        expect.objectContaining({
          runId: result.runId,
          type: 'error',
          exitCode,
          error: expect.any(String),
        })
      );
      expect(service.cancel(result.runId, owner.id)).toEqual({ ok: false });
    }
  );

  it('handles an asynchronous spawn error without a duplicate terminal event', async () => {
    const proc = childProcess();
    mocks.spawn.mockReturnValue(proc);
    const owner = sender();
    const service = new CliAgentBotService();
    const result = await service.run(validInput, owner);
    if (!result.ok) throw new Error(result.error);

    proc.emit('error', new Error('spawn ENOENT'));
    proc.emit('close', -2);

    expect(owner.send).toHaveBeenCalledTimes(1);
    expect(owner.send).toHaveBeenCalledWith(
      'cli-agent-bot:event',
      expect.objectContaining({ type: 'error', error: 'spawn ENOENT' })
    );
    expect(service.cancel(result.runId, owner.id)).toEqual({ ok: false });
  });

  it('returns a structured failure for a synchronous spawn exception', async () => {
    mocks.spawn.mockImplementation(() => {
      throw new Error('spawn failed');
    });
    expect(await new CliAgentBotService().run(validInput, sender())).toEqual({
      ok: false,
      error: 'spawn failed',
    });
  });

  it('handles stdin errors without an unhandled error or orphaned process', async () => {
    const proc = childProcess();
    mocks.spawn.mockReturnValue(proc);
    const owner = sender();
    const service = new CliAgentBotService();
    const result = await service.run(validInput, owner);
    if (!result.ok) throw new Error(result.error);

    proc.stdin.emit('error', new Error('write EPIPE'));
    proc.emit('close', 1);

    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
    expect(owner.send).toHaveBeenCalledTimes(1);
    expect(owner.send).toHaveBeenCalledWith(
      'cli-agent-bot:event',
      expect.objectContaining({ type: 'error', error: 'write EPIPE' })
    );
    expect(service.cancel(result.runId, owner.id)).toEqual({ ok: false });
  });
});

describe('CLI agent input validation', () => {
  it('enforces directory boundaries with real filesystem symlinks', async () => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const { tmpdir } = await vi.importActual<typeof import('node:os')>('node:os');
    const root = await fs.mkdtemp(`${tmpdir()}/cli-agent-bot-`);
    const home = `${root}/home`;
    try {
      await fs.mkdir(`${home}/project`, { recursive: true });
      await fs.mkdir(`${home}/.ssh`);
      await fs.mkdir(`${root}/outside`);
      await fs.symlink(`${home}/project`, `${home}/project-link`, 'dir');
      await fs.symlink(`${home}/.ssh`, `${home}/sensitive-link`, 'dir');
      await fs.symlink(`${root}/outside`, `${home}/escape-link`, 'dir');
      mocks.homedir.mockReturnValue(home);
      mocks.realpath.mockImplementation(fs.realpath);
      mocks.stat.mockImplementation(fs.stat);
      const service = new CliAgentBotService();
      const owner = sender();
      for (const link of ['escape-link', 'sensitive-link']) {
        expect(
          await service.run(
            {
              ...validInput,
              cwd: `${home}/${link}`,
              permissionMode: 'workspace-write',
            },
            owner
          )
        ).toMatchObject({ ok: false });
      }
      expect(mocks.spawn).not.toHaveBeenCalled();
      expect(
        await service.run(
          {
            ...validInput,
            cwd: `${home}/project-link`,
            permissionMode: 'workspace-write',
          },
          owner
        )
      ).toMatchObject({ ok: true });
      expect(mocks.spawn.mock.calls[0][2].cwd).toBe(await fs.realpath(`${home}/project`));
      mocks.spawn.mock.results[0].value.emit('close', 0);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it.each(['/etc', '/home/tester-other/project', '/home/tester/../other'])(
    'rejects cwd outside the home boundary: %s',
    async (cwd) => {
      expect(await new CliAgentBotService().run({ ...validInput, cwd }, sender())).toMatchObject({
        ok: false,
        error: expect.any(String),
      });
      expect(mocks.spawn).not.toHaveBeenCalled();
    }
  );

  it.each(['.ssh', '.gnupg', '.aws', '.config', '.local', 'Library', 'library'])(
    'rejects workspace writes inside sensitive home directory %s',
    async (directory) => {
      expect(
        await new CliAgentBotService().run(
          {
            ...validInput,
            cwd: `/home/tester/${directory}/nested`,
            permissionMode: 'workspace-write',
          },
          sender()
        )
      ).toMatchObject({ ok: false, error: expect.any(String) });
      expect(mocks.spawn).not.toHaveBeenCalled();
    }
  );

  it('rejects explicit workspace writes to the bare home directory', async () => {
    expect(
      await new CliAgentBotService().run(
        {
          ...validInput,
          cwd: '/home/tester',
          permissionMode: 'workspace-write',
        },
        sender()
      )
    ).toMatchObject({ ok: false });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it.each(['codex-cli', 'claude-code'] as const)(
    'forces omitted cwd to read-only for %s even when write access was requested',
    async (engine) => {
      expect(
        await new CliAgentBotService().run(
          {
            ...validInput,
            engine,
            permissionMode: 'workspace-write',
          },
          sender()
        )
      ).toMatchObject({ ok: true });
      expect(mocks.spawn.mock.calls[0][1]).toEqual(
        engine === 'codex-cli'
          ? ['exec', '-s', 'read-only', '-c', 'approval_policy="never"', '-C', '/home/tester', '-']
          : [
              '-p',
              '--permission-mode',
              'dontAsk',
              '--settings',
              '{"permissions":{"denyInsteadOfPrompting":true}}',
              '--tools',
              'Read,Glob,Grep',
            ]
      );
    }
  );

  it.each(['/etc', '/home/tester/.ssh', '/home/tester/Library'])(
    'rejects a project symlink targeting %s for workspace writes',
    async (target) => {
      mocks.realpath.mockImplementation(async (path: string) =>
        path === '/home/tester/project-link' ? target : path
      );
      expect(
        await new CliAgentBotService().run(
          {
            ...validInput,
            cwd: '/home/tester/project-link',
            permissionMode: 'workspace-write',
          },
          sender()
        )
      ).toMatchObject({ ok: false });
      expect(mocks.spawn).not.toHaveBeenCalled();
    }
  );

  it('rejects a sensitive home alias even when its canonical directory looks safe', async () => {
    mocks.realpath.mockImplementation(async (path: string) =>
      path === '/home/tester/.ssh' ? '/home/tester/project' : path
    );
    expect(
      await new CliAgentBotService().run(
        {
          ...validInput,
          cwd: '/home/tester/.ssh',
          permissionMode: 'workspace-write',
        },
        sender()
      )
    ).toMatchObject({ ok: false });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('spawns in the canonical project directory and resolves a symlinked home', async () => {
    mocks.realpath.mockImplementation(async (path: string) => {
      if (path === '/home/tester') return '/real/home/tester';
      if (path === '/home/tester/project-link') return '/real/home/tester/project';
      return path;
    });
    expect(
      await new CliAgentBotService().run(
        {
          ...validInput,
          cwd: '/home/tester/project-link',
          permissionMode: 'workspace-write',
        },
        sender()
      )
    ).toMatchObject({ ok: true });
    expect(mocks.spawn.mock.calls[0][2].cwd).toBe('/real/home/tester/project');
  });

  it('rejects realpath failures without probing a binary', async () => {
    mocks.realpath.mockRejectedValue(new Error('EACCES'));
    expect(await new CliAgentBotService().run(validInput, sender())).toMatchObject({ ok: false });
    expect(mocks.execFile).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    { ...validInput, engine: 'bash' },
    { ...validInput, prompt: '   ' },
    { ...validInput, prompt: 10 },
    { ...validInput, sessionKey: '' },
    { ...validInput, sessionKey: '  ' },
    { ...validInput, sessionKey: 10 },
    { ...validInput, sessionKey: 'cli-bot:profile:../outside' },
    { ...validInput, sessionKey: 'cli-bot:profile:alpha', profile: 'beta' },
    { ...validInput, sessionKey: 'cli-bot:profile:alpha', profile: null },
    { ...validInput, sessionKey: 'cli-bot:default', profile: 'beta' },
    { ...validInput, permissionMode: 'danger-full-access' },
    { ...validInput, cwd: '' },
    { ...validInput, cwd: 10 },
    { ...validInput, cwd: 'bad\0path' },
  ])('rejects malformed input %# before probing or spawning', async (input) => {
    expect(await new CliAgentBotService().run(input, sender())).toMatchObject({
      ok: false,
      error: expect.any(String),
    });
    expect(mocks.execFile).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('rejects a missing cwd before spawning', async () => {
    mocks.stat.mockRejectedValue(new Error('ENOENT'));
    expect(
      await new CliAgentBotService().run({ ...validInput, cwd: '/missing' }, sender())
    ).toMatchObject({ ok: false, error: expect.stringMatching(/cwd|directory/i) });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('rejects a cwd that is a file', async () => {
    mocks.stat.mockResolvedValue({ isDirectory: () => false });
    expect(
      await new CliAgentBotService().run({ ...validInput, cwd: '/file' }, sender())
    ).toMatchObject({ ok: false, error: expect.stringMatching(/cwd|directory/i) });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('rejects a sender destroyed during binary detection', async () => {
    const owner = sender();
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      owner.isDestroyed.mockReturnValue(true);
      callback(null, '1.0', '');
    });
    expect(await new CliAgentBotService().run(validInput, owner)).toMatchObject({ ok: false });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});

describe('CLI agent resource and lifetime limits', () => {
  it.skipIf(process.platform === 'win32')(
    'terminates a real child that ignores SIGTERM with SIGKILL',
    async () => {
      const { spawn } =
        await vi.importActual<typeof import('node:child_process')>('node:child_process');
      const proc = spawn(
        process.execPath,
        [
          '-e',
          `
      process.on('SIGTERM', () => {});
      process.stdout.write('ready');
      setInterval(() => {}, 1000);
    `,
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolve, reject) => {
          proc.once('error', reject);
          proc.once('close', (code, signal) => resolve({ code, signal }));
        }
      );
      const ready = new Promise<void>((resolve) => proc.stdout.once('data', () => resolve()));
      mocks.spawn.mockReturnValue(proc);
      const service = new CliAgentBotService();
      const owner = sender();
      try {
        const result = await service.run(validInput, owner);
        if (!result.ok) throw new Error(result.error);
        await ready;
        expect(service.cancel(result.runId, owner.id)).toEqual({ ok: true });
        await vi.advanceTimersByTimeAsync(3000);
        expect(await closed).toEqual({ code: null, signal: 'SIGKILL' });
        expect(owner.send).toHaveBeenCalledWith(
          'cli-agent-bot:event',
          expect.objectContaining({
            type: 'error',
            error: expect.stringContaining('SIGKILL'),
          })
        );
      } finally {
        proc.kill('SIGKILL');
        await closed;
      }
    }
  );

  it('keeps option-shaped Claude prompts entirely out of argv', async () => {
    const proc = childProcess();
    mocks.spawn.mockReturnValue(proc);
    const prompt = '--dangerously-skip-permissions';
    expect(
      await new CliAgentBotService().run(
        {
          ...validInput,
          engine: 'claude-code',
          prompt,
        },
        sender()
      )
    ).toMatchObject({ ok: true });
    expect(mocks.spawn.mock.calls[0][1]).not.toContain(prompt);
    expect(proc.stdin.end).toHaveBeenCalledWith(prompt);
  });

  it('reserves three slots per sender across asynchronous validation and frees exited runs', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    const runs = await Promise.all(Array.from({ length: 5 }, () => service.run(validInput, owner)));
    expect(runs.filter((result) => result.ok)).toHaveLength(3);
    expect(runs.filter((result) => !result.ok)).toHaveLength(2);
    expect(mocks.spawn).toHaveBeenCalledTimes(3);
    expect(await service.run(validInput, sender(2))).toMatchObject({ ok: true });
    mocks.spawn.mock.results[0].value.emit('close', 0);
    expect(await service.run(validInput, owner)).toMatchObject({ ok: true });
  });

  it('releases reserved slots after validation fails', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    mocks.stat.mockRejectedValue(new Error('ENOENT'));
    await Promise.all(Array.from({ length: 3 }, () => service.run(validInput, owner)));
    mocks.stat.mockResolvedValue({ isDirectory: () => true });
    expect(await service.run(validInput, owner)).toMatchObject({ ok: true });
  });

  it('observes owner destruction once and terminates all its runs without affecting others', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    await service.run(validInput, owner);
    await service.run(validInput, owner);
    await service.run(validInput, sender(2));
    expect(owner.listenerCount('destroyed')).toBe(1);
    owner.emit('destroyed');
    expect(mocks.spawn.mock.results[0].value.kill).toHaveBeenCalledWith('SIGTERM');
    expect(mocks.spawn.mock.results[1].value.kill).toHaveBeenCalledWith('SIGTERM');
    expect(mocks.spawn.mock.results[2].value.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.spawn.mock.results[0].value.kill).toHaveBeenCalledWith('SIGKILL');
    expect(await service.run(validInput, owner)).toMatchObject({ ok: false });
  });

  it('blocks a pending run if its owner is destroyed before validation finishes', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    const pending = service.run(validInput, owner);
    owner.emit('destroyed');
    expect(await pending).toMatchObject({ ok: false });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('escalates cancellation after three seconds even when kill reports the signal was sent', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    const result = await service.run(validInput, owner);
    if (!result.ok) throw new Error(result.error);
    const proc = mocks.spawn.mock.results[0].value;
    expect(service.cancel(result.runId, owner.id)).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(2999);
    expect(proc.kill.mock.calls).toEqual([['SIGTERM']]);
    service.cancel(result.runId, owner.id);
    await vi.advanceTimersByTimeAsync(1);
    expect(proc.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
  });

  it('does not send SIGKILL after exit even when stdio remains open', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    const result = await service.run(validInput, owner);
    if (!result.ok) throw new Error(result.error);
    const proc = mocks.spawn.mock.results[0].value;
    service.cancel(result.runId, owner.id);
    proc.emit('exit', 0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(proc.kill.mock.calls).toEqual([['SIGTERM']]);
    proc.emit('close', 0);
    expect(owner.send).toHaveBeenCalledTimes(1);
  });

  it('finishes exited children with inherited pipes after a bounded output drain', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    await service.run(validInput, owner);
    const proc = mocks.spawn.mock.results[0].value;
    proc.emit('exit', 0, null);
    proc.stdout.write('trailing output');
    await vi.advanceTimersByTimeAsync(1000);
    expect(owner.send.mock.calls.map(([, event]) => event.type)).toEqual(['delta', 'done']);
    expect(proc.stdout.destroyed).toBe(true);
    expect(proc.stderr.destroyed).toBe(true);
    expect(proc.kill).not.toHaveBeenCalled();
    proc.emit('close', 0, null);
    expect(owner.send).toHaveBeenCalledTimes(2);
  });

  it('shutdown closes inherited pipes immediately when their owning CLI already exited', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    await service.run(validInput, owner);
    const proc = mocks.spawn.mock.results[0].value;
    proc.emit('exit', 0, null);
    await service.shutdown();
    expect(proc.stdout.destroyed).toBe(true);
    expect(proc.stderr.destroyed).toBe(true);
    expect(proc.kill).not.toHaveBeenCalled();
    expect(owner.send).toHaveBeenCalledWith(
      'cli-agent-bot:event',
      expect.objectContaining({ type: 'done' })
    );
  });

  it('retains a failed stdin process for SIGKILL escalation and sends one terminal event', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    await service.run(validInput, owner);
    const proc = mocks.spawn.mock.results[0].value;
    proc.stdin.emit('error', new Error('EPIPE'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(proc.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    proc.emit('close', 1);
    expect(owner.send).toHaveBeenCalledTimes(1);
  });

  it('kills a run after thirty minutes with a single timeout error', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    await service.run(validInput, owner);
    const proc = mocks.spawn.mock.results[0].value;
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000 - 1);
    expect(proc.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
    expect(owner.send).toHaveBeenCalledWith(
      'cli-agent-bot:event',
      expect.objectContaining({
        type: 'error',
        error: expect.stringMatching(/duration|time.*limit|timed out/i),
      })
    );
    await vi.advanceTimersByTimeAsync(3000);
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
    proc.stdout.write('late output');
    proc.emit('close', null, 'SIGKILL');
    expect(owner.send).toHaveBeenCalledTimes(1);
  });

  it('shares a four MiB byte budget across stdout/stderr, drops excess, and emits one notice', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    await service.run(validInput, owner);
    const proc = mocks.spawn.mock.results[0].value;
    const stdout = 'a'.repeat(2 * 1024 * 1024);
    const stderr = 'é'.repeat(1024 * 1024);
    proc.stdout.write(stdout);
    proc.stderr.write(stderr);
    proc.stdout.write('excess stdout');
    proc.stderr.write('excess stderr');
    proc.emit('close', 0);
    const events = owner.send.mock.calls.map(([, event]) => event);
    expect(events[0]).toMatchObject({ type: 'delta', text: stdout });
    expect(events[1]).toMatchObject({ type: 'stderr', text: stderr });
    expect(events[2]).toMatchObject({
      type: 'stderr',
      text: expect.stringMatching(/output.*limit|truncat/i),
    });
    expect(events[3]).toMatchObject({ type: 'done' });
    expect(events).toHaveLength(4);
  });

  it('bounds a chunk crossing the output budget without splitting UTF-8', async () => {
    const owner = sender();
    await new CliAgentBotService().run(validInput, owner);
    const proc = mocks.spawn.mock.results[0].value;
    proc.stdout.write('a'.repeat(4 * 1024 * 1024 - 1));
    proc.stdout.write('你好');
    const events = owner.send.mock.calls.map(([, event]) => event);
    const deltas = events.filter((event) => event.type === 'delta');
    expect(
      deltas.reduce((total, event) => total + Buffer.byteLength(event.text), 0)
    ).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(deltas.some((event) => event.text.includes('\ufffd'))).toBe(false);
    expect(events.filter((event) => event.type === 'stderr')).toHaveLength(1);
  });

  it('shutdown waits for termination, escalates stubborn children, and rejects new runs', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    await service.run(validInput, owner);
    await service.run(validInput, sender(2));
    const first = mocks.spawn.mock.results[0].value;
    const second = mocks.spawn.mock.results[1].value;
    let stopped = false;
    const shutdown = service.shutdown().then(() => {
      stopped = true;
    });
    expect(first.kill).toHaveBeenCalledWith('SIGTERM');
    expect(second.kill).toHaveBeenCalledWith('SIGTERM');
    expect(await service.run(validInput, owner)).toMatchObject({ ok: false });
    first.emit('exit', 0);
    await vi.advanceTimersByTimeAsync(2999);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await shutdown;
    expect(first.kill).not.toHaveBeenCalledWith('SIGKILL');
    expect(second.kill).toHaveBeenCalledWith('SIGKILL');
    await service.shutdown();
  });

  it('shutdown prevents a run already waiting for cwd validation from spawning', async () => {
    const service = new CliAgentBotService();
    const pending = service.run(validInput, sender());
    await service.shutdown();
    expect(await pending).toMatchObject({ ok: false });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('supplies only approved environment variables to probes and spawned CLIs', async () => {
    const allowed = {
      PATH: '/bin',
      HOME: '/home/tester',
      USER: 'tester',
      LOGNAME: 'tester',
      SHELL: '/bin/sh',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'C',
      LC_MESSAGES: 'C',
      TERM: 'xterm',
      TMPDIR: '/tmp',
      CODEX_HOME: '/home/tester/.codex',
      OPENAI_TEST_SETTING: 'test-openai',
      ANTHROPIC_TEST_SETTING: 'test-anthropic',
      CLAUDE_TEST_SETTING: 'test-claude',
      HTTPS_PROXY: 'https://proxy.invalid',
      HTTP_PROXY: 'http://proxy.invalid',
      NO_PROXY: 'localhost',
      https_proxy: 'https://proxy.invalid',
      http_proxy: 'http://proxy.invalid',
      no_proxy: 'localhost',
    };
    for (const [key, value] of Object.entries(allowed)) vi.stubEnv(key, value);
    for (const key of [
      'AWS_SECRET_ACCESS_KEY',
      'GITHUB_TOKEN',
      'NODE_OPTIONS',
      'ELECTRON_RUN_AS_NODE',
      'NEW_CC_INTERNAL_SETTING',
    ]) {
      vi.stubEnv(key, 'test-only-not-real');
    }
    const service = new CliAgentBotService();
    await service.detect();
    await service.run(validInput, sender());
    const envs = [
      ...mocks.execFile.mock.calls.map((call) => call[2].env),
      mocks.spawn.mock.calls[0][2].env,
    ];
    for (const env of envs) {
      for (const [key, value] of Object.entries(allowed)) {
        expect(env?.[key]).toBe(key === 'PATH' ? '/home/tester/.local/bin:/bin' : value);
      }
      for (const key of Object.keys(env)) {
        expect(key).toMatch(
          /^(PATH|PATHEXT|HOME|USER|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|LOGNAME|SHELL|LANG|LC_.*|TERM|TMP|TEMP|TMPDIR|XDG_.*|CODEX_HOME|CODEX_API_KEY|OPENAI_.*|ANTHROPIC_.*|CLAUDE_.*|AGY_.*|GEMINI_.*|GOOGLE_.*|GROK_.*|XAI_.*|HTTPS_PROXY|HTTP_PROXY|NO_PROXY|https_proxy|http_proxy|no_proxy)$/
        );
      }
    }
  });

  it('normalizes Windows environment key casing without forwarding unrelated variables', async () => {
    vi.stubGlobal('process', {
      ...process,
      platform: 'win32',
      env: {
        Path: 'C:\\tools',
        HOME: 'C:\\Users\\dev',
        Anthropic_TEST_SETTING: 'test-only',
        Node_Options: 'test-only-disallowed',
      },
    });
    const service = new CliAgentBotService();
    await service.detect();
    await service.run(validInput, sender());
    const envs = [
      ...mocks.execFile.mock.calls.map((call) => call[2].env),
      mocks.spawn.mock.calls[0][2].env,
    ];
    for (const env of envs) {
      expect(env?.PATH).toBe('C:\\tools');
      expect(env?.ANTHROPIC_TEST_SETTING).toBe('test-only');
      expect(Object.keys(env).sort()).toEqual(['ANTHROPIC_TEST_SETTING', 'HOME', 'PATH']);
    }
  });
});
