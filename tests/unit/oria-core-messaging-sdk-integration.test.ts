import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createOriaCoreProfileService } from '../../electron/modules/oria-engine/service-profiles';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';
import { createOriaCoreRuntimeApi } from '../../electron/preload-api/oria-engine';
import { messagingUpdateSchema } from '../../electron/modules/oria-engine/ipc-schemas';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { sanitizeOriaCorePythonEnvironment } from '../../electron/modules/oria-engine/python-env';
import { OriaCoreMessagingSdkManager } from '../../electron/modules/oria-engine/messaging-sdk';

const missing = { ready: false, missingPackages: ['lark-oapi'], extraName: 'feishu' };
const ready = { ready: true, missingPackages: [], extraName: 'feishu' };
const generation = '0123456789abcdef';
const input = {
  profile: 'work',
  platformId: 'feishu',
  enabled: null,
  fields: { app_id: 'app-id', app_secret: 'private-credential' },
  clearFields: [],
};
function runtimeCatalog(profile = 'work') {
  return {
    profile,
    pending_pairing_count: 0,
    platforms: [
      {
        id: 'feishu',
        name: 'Feishu / Lark',
        enabled: true,
        configured: true,
        state: 'startup_failed',
        gateway_running: true,
        error_message: null,
        restart_generation: null,
        fields: [],
      },
    ],
  };
}
function harness() {
  const events: string[] = [];
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    events.push(method);
    if (method === 'messaging.platforms.list') return runtimeCatalog(params.profile as string);
    return { ok: true, profile: params.profile, platform: params.platform_id, generation };
  });
  const installMessagingDependencies = vi.fn(async () => {
    events.push('install');
    return ready;
  });
  const getMessagingDependencies = vi.fn(async () => ({ feishu: missing }));
  const service = createOriaCoreProfileService({
    supervisor: {
      request,
      installMessagingDependencies,
      getMessagingDependencies,
    } as unknown as OriaCoreSupervisorPort,
    requestVoid: async () => undefined,
    parseProfileListResponse: () => [],
  });
  return { events, request, installMessagingDependencies, getMessagingDependencies, service };
}
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('messaging SDK catalog and explicit connect contract', () => {
  it('attaches managed-Python readiness to the catalog and retains it through preload', async () => {
    const h = harness();
    const catalog = await h.service.listMessagingPlatforms(7, { profile: 'work' });
    expect(h.getMessagingDependencies).toHaveBeenCalledTimes(1);
    expect(h.getMessagingDependencies.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining(['feishu'])
    );
    expect(catalog.platforms[0].dependencies).toEqual(missing);
    const api = createOriaCoreRuntimeApi({ invoke: vi.fn(async () => catalog) } as never);
    await expect(api.listMessagingPlatforms({ profile: 'work' })).resolves.toEqual(catalog);
  });

  it('installs first, saves unsaved credentials enabled, and restarts the exact returned generation', async () => {
    const h = harness();
    await expect(
      h.service.updateMessagingPlatform(7, { ...input, installDependencies: true })
    ).resolves.toEqual({
      ok: true,
      profile: 'work',
      platformId: 'feishu',
      generation,
    });
    expect(h.events).toEqual([
      'messaging.platforms.list',
      'install',
      'messaging.platforms.update',
      'messaging.gateway.restart',
    ]);
    expect(h.installMessagingDependencies).toHaveBeenCalledWith('feishu');
    expect(h.request).toHaveBeenCalledWith('messaging.platforms.update', {
      profile: 'work',
      platform_id: 'feishu',
      enabled: true,
      fields: input.fields,
      clear_fields: [],
    });
    expect(h.request).toHaveBeenLastCalledWith('messaging.gateway.restart', {
      profile: 'work',
      platform_id: 'feishu',
      generation,
    });
  });

  it('does not install or restart for a normal save', async () => {
    const h = harness();
    await h.service.updateMessagingPlatform(7, input);
    expect(h.events).toEqual(['messaging.platforms.update']);
  });

  it('keeps Default profile identity and rejects unregistered platforms before installation', async () => {
    const h = harness();
    await h.service.updateMessagingPlatform(7, {
      ...input,
      profile: null,
      installDependencies: true,
    });
    expect(h.request).toHaveBeenLastCalledWith('messaging.gateway.restart', {
      profile: 'default',
      platform_id: 'feishu',
      generation,
    });
    h.installMessagingDependencies.mockClear();
    await expect(
      h.service.updateMessagingPlatform(7, {
        ...input,
        platformId: 'unknown',
        installDependencies: true,
      })
    ).rejects.toThrow('Could not install SDK');
    expect(h.installMessagingDependencies).not.toHaveBeenCalled();
  });

  it('does not save credentials or restart after a failed install and hides subprocess details', async () => {
    const h = harness();
    h.installMessagingDependencies.mockRejectedValueOnce(
      new Error('/private/path token=private-credential')
    );
    await expect(
      h.service.updateMessagingPlatform(7, { ...input, installDependencies: true })
    ).rejects.toThrow(/^Could not install SDK and connect Agent channel$/);
    expect(h.events).toEqual(['messaging.platforms.list']);
  });

  it('rejects a mismatched restart receipt rather than reporting connected', async () => {
    const h = harness();
    const impl = h.request.getMockImplementation()!;
    h.request.mockImplementation(async (method, params) => {
      const receipt = await impl(method, params);
      return method === 'messaging.gateway.restart'
        ? { ...receipt, generation: '1111111111111111' }
        : receipt;
    });
    await expect(
      h.service.updateMessagingPlatform(7, { ...input, installDependencies: true })
    ).rejects.toThrow(/mismatched messaging restart/i);
  });

  it('serializes install, save and restart across repeated connect requests', async () => {
    const h = harness();
    await Promise.all([
      h.service.updateMessagingPlatform(7, { ...input, installDependencies: true }),
      h.service.updateMessagingPlatform(7, { ...input, installDependencies: true }),
    ]);
    expect(h.events).toEqual(
      Array(2)
        .fill([
          'messaging.platforms.list',
          'install',
          'messaging.platforms.update',
          'messaging.gateway.restart',
        ])
        .flat()
    );
  });

  it('accepts only a boolean install flag, with no renderer-supplied package or target overrides', async () => {
    const invoke = vi.fn(async () => ({
      ok: true,
      profile: 'work',
      platformId: 'feishu',
      generation,
    }));
    const api = createOriaCoreRuntimeApi({ invoke } as never);
    const install = { ...input, installDependencies: true };
    expect(messagingUpdateSchema.parse(install)).toEqual(install);
    await api.updateMessagingPlatform(install);
    expect(invoke).toHaveBeenCalledWith('oria-engine:update-messaging-platform', install);
    for (const bad of [
      { ...input, installDependencies: 'true' },
      { ...install, target: '/bundle/python' },
      { ...install, packages: ['unlocked-sdk'] },
    ]) {
      expect(messagingUpdateSchema.safeParse(bad).success).toBe(false);
      await expect(api.updateMessagingPlatform(bad as never)).rejects.toThrow(/invalid messaging/i);
    }
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...missing, ready: true },
    { ...missing, missingPackages: ['/local/path'] },
    { ...missing, extraName: 'arbitrary-package' },
    { ...missing, pipOutput: 'token=private-credential' },
  ])('rejects malformed or value-bearing dependency status %#', async (dependencies) => {
    const h = harness();
    const catalog = await h.service.listMessagingPlatforms(7, { profile: 'work' });
    catalog.platforms[0].dependencies = dependencies;
    const api = createOriaCoreRuntimeApi({ invoke: vi.fn(async () => catalog) } as never);
    await expect(api.listMessagingPlatforms({ profile: 'work' })).rejects.toThrow(
      /invalid messaging/i
    );
  });
});

const managedPython = path.resolve(
  `runtime/python/${process.platform}-${process.arch}/python/${process.platform === 'win32' ? 'python.exe' : 'bin/python3.14'}`
);
it.skipIf(!existsSync(managedPython))(
  'passes actual managed SDK probe statuses through the catalog preload contract',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-messaging-catalog-'));
    roots.push(root);
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: root });
    const ids = [
      'telegram',
      'discord',
      'slack',
      'feishu',
      'dingtalk',
      'wecom',
      'wecom_callback',
      'weixin',
    ];
    const manager = new OriaCoreMessagingSdkManager({
      instance,
      paths: {
        pythonExecutable: managedPython,
        sourceRoot: path.resolve('runtime/oria-engine'),
        workingDirectory: root,
        manifestPath: '',
      },
    });
    const statuses = await manager.detect(ids);
    const catalog = {
      profile: null,
      pendingPairingCount: 0,
      platforms: ids.map((id) => ({
        id,
        name: id,
        enabled: false,
        configured: false,
        state: null,
        gatewayRunning: false,
        errorMessage: null,
        restartGeneration: null,
        fields: [],
        dependencies: statuses[id],
      })),
    };
    const api = createOriaCoreRuntimeApi({ invoke: vi.fn(async () => catalog) } as never);
    await expect(api.listMessagingPlatforms({ profile: null })).resolves.toEqual(catalog);
  }
);
it.skipIf(!existsSync(managedPython))(
  'loads installed SDKs in isolated restart children without processing writable .pth files',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-messaging-boot-'));
    roots.push(root);
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: root, environment: {} });
    const host = path.join(root, 'host');
    const extras = path.join(instance.home, 'runtime-extras');
    await mkdir(extras, { recursive: true });
    await writeFile(path.join(extras, 'newcc_sdk_fixture.py'), 'value = 42\n');
    await writeFile(
      path.join(extras, 'untrusted.pth'),
      'import pathlib; pathlib.Path("unwanted-write").touch()\n'
    );
    const env = sanitizeOriaCorePythonEnvironment(
      {
        ...process.env,
        HOME: host,
        USERPROFILE: host,
        LOCALAPPDATA: host,
        PYTHONPATH: '/foreign',
        NEW_CC_ORIA_CORE_RUNTIME_EXTRAS: '/foreign',
      },
      instance
    );
    expect(env.PYTHONPATH).toBeUndefined();
    expect(env.NEW_CC_ORIA_CORE_RUNTIME_EXTRAS).toBe(extras);
    const code = [
      'import json, pathlib, subprocess, sys',
      'root = pathlib.Path(sys.argv[1])',
      'sys.path.insert(0, str(root))',
      // A separate CLI install may have recorded this same checkout. Its PM
      // store must never select the interpreter used by a desktop restart.
      'from pm.environments import install_key',
      'native = pathlib.Path.cwd() / "host" / ("oria-core" if sys.platform == "win32" else ".oria-core")',
      'record = native / "installs" / install_key(root) / "facts.json"',
      'record.parent.mkdir(parents=True)',
      'record.write_text("{}")',
      'foreign = native / "tools" / "foreign" / ("python.exe" if sys.platform == "win32" else "bin/python3")',
      'foreign.parent.mkdir(parents=True)',
      'foreign.touch()',
      '(native / "tools" / "facts.json").write_text(json.dumps({"packages": {"python": {"entry": "foreign"}}}))',
      'import oria_core_bootstrap',
      'from oria_core_cli._launchers import runtime_command',
      'cmd = runtime_command(root, code="import json, newcc_sdk_fixture, sys; print(json.dumps([newcc_sdk_fixture.value, sys.flags.isolated]))")',
      'assert cmd[0] == sys.executable, cmd[0]',
      'child = subprocess.run(cmd, capture_output=True, text=True, timeout=20)',
      'assert child.returncode == 0, child.stderr',
      'assert json.loads(child.stdout.strip().splitlines()[-1]) == [42, 1]',
      'from tools.environments.local import build_subprocess_env',
      'tool_env = build_subprocess_env()',
      'assert "PYTHONPATH" not in tool_env',
      'tool = subprocess.run([sys.executable, "-B", "-c", "import importlib.util; assert importlib.util.find_spec(\'newcc_sdk_fixture\') is None"], env=tool_env, capture_output=True, text=True, timeout=20)',
      'assert tool.returncode == 0, tool.stderr',
      'assert not pathlib.Path("unwanted-write").exists()',
      'print("SDK_RESTART_IMPORT_OK")',
    ].join('\n');
    const result = spawnSync(
      managedPython,
      ['-I', '-B', '-c', code, path.resolve('runtime/oria-engine')],
      { env, cwd: root, encoding: 'utf8', timeout: 30_000 }
    );
    expect(result.stderr).not.toContain('Traceback');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('SDK_RESTART_IMPORT_OK');
  },
  35_000
);

it.skipIf(!existsSync(managedPython))(
  'runs the real managed pip against an offline hashed wheel into the writable staging directory',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-messaging-pip-'));
    roots.push(root);
    const code = [
      'import hashlib, pathlib, runpy, sys, zipfile',
      'sdk = runpy.run_path(sys.argv[1])',
      'root = pathlib.Path(sys.argv[2])',
      'target = root / "engine" / ".runtime-extras-stage-test"',
      'target.mkdir(parents=True)',
      'wheel = root / "newcc_sdk_fixture-1.0-py3-none-any.whl"',
      'with zipfile.ZipFile(wheel, "w") as archive:',
      ' archive.writestr("newcc_sdk_fixture.py", "value = 42\\n")',
      ' archive.writestr("newcc_sdk_fixture-1.0.dist-info/METADATA", "Metadata-Version: 2.1\\nName: newcc-sdk-fixture\\nVersion: 1.0\\n")',
      ' archive.writestr("newcc_sdk_fixture-1.0.dist-info/WHEEL", "Wheel-Version: 1.0\\nGenerator: newcc-offline-test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n")',
      ' archive.writestr("newcc_sdk_fixture-1.0.dist-info/RECORD", "")',
      'requirements = root / "requirements.txt"',
      'requirements.write_text("newcc-sdk-fixture @ " + wheel.as_uri() + " --hash=sha256:" + hashlib.sha256(wheel.read_bytes()).hexdigest() + "\\n")',
      'sdk["run_pip"](target, requirements)',
      'assert (target / "newcc_sdk_fixture.py").read_text() == "value = 42\\n"',
      'assert not (pathlib.Path(sys.prefix) / "lib" / "python3.14" / "site-packages" / "newcc_sdk_fixture.py").exists()',
      'print("SDK_WRITABLE_PIP_TARGET_OK")',
    ].join('\n');
    const result = spawnSync(
      managedPython,
      ['-I', '-B', '-c', code, path.resolve('runtime/oria-engine/oria_messaging_sdk.py'), root],
      { encoding: 'utf8', timeout: 30_000 }
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('SDK_WRITABLE_PIP_TARGET_OK');
  },
  35_000
);
