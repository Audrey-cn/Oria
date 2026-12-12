import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { launchElectronApp, stopIsolatedStandardGateway } from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';
import { packagedSkipReason, resolvePackagedExecutable } from './packaged-test-gate';

const run = promisify(execFile);
const fixtureSource = `
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
public class VoiceFixture {
  public static int Main(string[] args) {
    if (Array.IndexOf(args, "--newcc-voice-fixture-check") >= 0) {
      Console.WriteLine("newcc-voice-fixture");
      return 0;
    }
    if (!String.Join(" ", args).Contains("System.Speech")) return 2;
    File.WriteAllText(Environment.GetEnvironmentVariable("NEW_CC_VOICE_FIXTURE_PID"),
      Process.GetCurrentProcess().Id.ToString());
    Console.WriteLine("{\\"kind\\":\\"preview\\",\\"text\\":\\"Fixture dictation preview\\"}");
    Thread.Sleep(60000);
    Console.WriteLine("late voice fixture");
    return 0;
  }
}
`;

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

test('cancels the native dictation child from installed Windows chat', async () => {
  test.skip(process.platform !== 'win32' || process.arch !== 'arm64', 'Requires Windows ARM64');
  const executablePath = resolvePackagedExecutable();
  const skipReason = packagedSkipReason({ executablePath });
  test.skip(Boolean(skipReason), skipReason ?? 'Packaged Electron E2E is enabled.');
  test.setTimeout(180_000);
  const isolated = await mkdtemp(path.join(tmpdir(), 'newcc-native-voice-'));
  const userDataDir = path.join(isolated, 'desktop');
  const pidFile = path.join(isolated, 'voice.pid');
  let desktop: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  let fixturePid: number | undefined;
  try {
    const powershell = path.join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    );
    const fixture = path.join(isolated, 'powershell.exe');
    const compile = [
      `$source = @'\n${fixtureSource}\n'@`,
      `Add-Type -ErrorAction Stop -TypeDefinition $source -OutputType ConsoleApplication -OutputAssembly '${fixture.replaceAll("'", "''")}'`,
    ].join('\n');
    await run(powershell, [
      '-NoProfile',
      '-EncodedCommand',
      Buffer.from(compile, 'utf16le').toString('base64'),
    ]);
    const fixtureEnvironment = {
      ...process.env,
      PATH: isolated + path.delimiter + process.env.PATH,
      NEW_CC_VOICE_FIXTURE_PID: pidFile,
    };
    const probe = await run('powershell.exe', ['--newcc-voice-fixture-check'], {
      env: fixtureEnvironment,
      timeout: 10_000,
    });
    expect(probe.stdout.trim()).toBe('newcc-voice-fixture');
    desktop = await launchElectronApp({
      executablePath,
      userDataDir,
      env: { ...fixtureEnvironment, NEW_CC_E2E: '0', NEW_CC_ORIA_CORE_REQUIRE_REAL: '1' },
    });
    const { page } = desktop;
    await completeOriaCoreFirstRun(page, { waitReady: true });
    const voice = page.locator('button[data-composer-action="voice"]');
    await voice.click();
    await expect(voice).toHaveAttribute('data-voice-listening', 'true');
    const readPid = async () => {
      try {
        return Number(await readFile(pidFile, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
        throw error;
      }
    };
    await expect.poll(readPid, { timeout: 8_000 }).toBeGreaterThan(0);
    fixturePid = await readPid();
    expect(processExists(fixturePid)).toBe(true);
    const preview = page.locator('[aria-label="Dictation preview"], [aria-label="听写预览"]');
    await expect(preview).toHaveText('Fixture dictation preview');
    await expect(page.locator('[data-composer-input]')).toHaveValue('');
    await voice.click();
    await expect(voice).toHaveAttribute('data-voice-listening', 'false');
    await expect(preview).toHaveCount(0);
    await expect.poll(() => processExists(fixturePid!), { timeout: 8_000 }).toBe(false);
    fixturePid = undefined;
    await expect(page.locator('[data-composer-input]')).toHaveValue('');
  } finally {
    try {
      await desktop?.cleanup();
      if (desktop)
        await stopIsolatedStandardGateway(path.join(userDataDir, 'oria-core'), executablePath);
    } finally {
      if (fixturePid && processExists(fixturePid)) process.kill(fixturePid);
      await rm(isolated, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }
});
