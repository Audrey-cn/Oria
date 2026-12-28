import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { buildElectronLaunchArgs, launchElectronApp } from '../electron/electron-launch';

it('removes only launcher-owned profiles when Electron cannot start', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oria-startup-failure-'));
  try {
    vi.stubEnv(process.platform === 'win32' ? 'TEMP' : 'TMPDIR', root);
    const userDataDir = join(root, 'caller');
    mkdirSync(join(userDataDir, 'marker'), { recursive: true });
    const executablePath = join(root, 'missing-electron');
    for (const options of [{ userDataDir }, {}]) {
      await expect(launchElectronApp({ executablePath, ...options })).rejects.toThrow(
        /missing-electron|ENOENT/
      );
      expect(readdirSync(userDataDir)).toEqual(['marker']);
    }
    expect(readdirSync(root).filter((name) => name.startsWith('new-cc-electron-'))).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

describe('buildElectronLaunchArgs', () => {
  it('darwin 启动参数必须带 --use-mock-keychain（测试不得访问真实登录钥匙串）', () => {
    const args = buildElectronLaunchArgs({
      appPath: '/workspace/app',
      userDataDir: '/tmp/user-data',
      platform: 'darwin',
    });
    expect(args).toContain('--use-mock-keychain');
    expect(args).toContain('--user-data-dir=/tmp/user-data');
  });

  it('uses software rendering only for noninteractive Windows launches, including installed builds', () => {
    for (const executablePath of [undefined, 'C:/Oria/Oria.exe']) {
      const options = { appPath: 'C:/app', userDataDir: 'C:/isolated', executablePath };
      expect(
        buildElectronLaunchArgs({ ...options, platform: 'win32', windowsSessionZero: true })
      ).toContain('--disable-gpu');
      expect(
        buildElectronLaunchArgs({ ...options, platform: 'win32', windowsSessionZero: false })
      ).not.toContain('--disable-gpu');
      expect(
        buildElectronLaunchArgs({ ...options, platform: 'linux', windowsSessionZero: true })
      ).not.toContain('--disable-gpu');
    }
  });

  it('非 darwin 不加 mock keychain，Linux 也不加 --password-store（oauth-vault 强存储检查依赖真实 backend）', () => {
    const linuxArgs = buildElectronLaunchArgs({
      appPath: '/workspace/app',
      userDataDir: '/tmp/user-data',
      platform: 'linux',
    });
    expect(linuxArgs).not.toContain('--use-mock-keychain');
    expect(linuxArgs.some((arg) => arg.startsWith('--password-store'))).toBe(false);
    // 打包运行时 appPath 不应出现在真实命令行上
    const packagedArgs = buildElectronLaunchArgs({
      appPath: '/workspace/app',
      userDataDir: '/tmp/user-data',
      executablePath: '/workspace/release/linux-unpacked/new-cc',
      platform: 'linux',
    });
    expect(packagedArgs).not.toContain('/workspace/app');
  });
});

const python = resolve(
  'runtime/python',
  process.platform + '-' + process.arch,
  process.platform === 'win32' ? 'python/oria-engine.exe' : 'python/bin/oria-engine'
);

it.skipIf(process.platform !== 'darwin' || !existsSync(python))(
  'recognizes only owned short-path macOS archive and handoff homes before checking gateway identity',
  () => {
    const roots: string[] = [];
    try {
      const homes = ['nc-archive-', 'nc-handoff-', 'not-an-app-'].map((prefix) => {
        const root = mkdtempSync(join('/private/tmp', prefix));
        roots.push(root);
        const home = join(root, 'oria-core');
        mkdirSync(home);
        return home;
      });
      symlinkSync(homes[2], join(roots[0], 'redirect'));
      const verdict = execFileSync(
        python,
        [
          '-I',
          '-B',
          '-c',
          [
            'import json, runpy, sys',
            'from pathlib import Path',
            'check = runpy.run_path(sys.argv[2])["is_disposable_home"]',
            'print(json.dumps([check(Path(name).resolve()) for name in sys.argv[3:]]))',
          ].join('\n'),
          resolve('runtime/oria-engine'),
          resolve('tests/electron/fixtures/stop-oria-core-gateway.py'),
          ...homes,
          join(roots[0], 'redirect'),
          join(roots[1], 'other'),
        ],
        { env: { ...process.env, ORIA_CORE_HOME: homes[0] }, encoding: 'utf8', timeout: 10000 }
      );
      expect(JSON.parse(verdict)).toEqual([true, true, false, false, false]);
    } finally {
      for (const root of roots) rmSync(root, { recursive: true, force: true });
    }
  }
);

it.skipIf(!existsSync(python))(
  'waits for a starting test gateway and never uses the launch log as permission to stop it',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'oria-identity-'));
    const home = join(root, 'oria-core');
    mkdirSync(home);
    try {
      const result = execFileSync(
        python,
        [
          '-I',
          '-B',
          '-c',
          [
            'import runpy, sys',
            'from pathlib import Path',
            'from unittest.mock import Mock, patch',
            'home = Path(sys.argv[3])',
            'stop = runpy.run_path(sys.argv[2])["stop"]',
            'scope = stop.__globals__',
            'wait = scope["wait_for_identity"]',
            'identify = Mock(return_value=None)',
            'pause = Mock()',
            'active = Mock(return_value=False)',
            'scope.update(identify_gateway=identify, is_gateway_runtime_lock_active=active, pause_gateway_for_update=pause)',
            'assert wait(home) is None',
            '(home / "logs").mkdir()',
            '(home / "logs/gateway-stdio.log").touch()',
            '(home / "gateway-starts.log").touch()',
            'identify.side_effect = [None, None, {"pid": 123}]',
            'active.side_effect = [False, True]',
            'with patch("time.sleep"): assert wait(home) == {"pid": 123}',
            'identify.side_effect = None',
            'active.side_effect = None',
            'active.return_value = True',
            'try: wait(home, timeout=0)',
            'except RuntimeError as exc: assert "confirm its identity" in str(exc)',
            'else: raise AssertionError("silently ignored a locked gateway")',
            'identify.return_value = {"pid": 123, "oria_core_home": str(home.parent)}',
            'try: stop(home.resolve())',
            'except RuntimeError as exc: assert "home does not match" in str(exc)',
            'else: raise AssertionError("accepted an unrelated owner")',
            'pause.assert_not_called()',
            'print("ok")',
          ].join('\n'),
          resolve('runtime/oria-engine'),
          resolve('tests/electron/fixtures/stop-oria-core-gateway.py'),
          home,
        ],
        { env: { ...process.env, ORIA_CORE_HOME: home }, encoding: 'utf8', timeout: 10000 }
      );
      expect(result.trim()).toBe('ok');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);
