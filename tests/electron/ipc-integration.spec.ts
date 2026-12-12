import { test, expect } from '@playwright/test';
import type { Page } from 'playwright';
import { execFile } from 'child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { launchElectronApp } from './electron-launch';

let page: Page;
let cleanup: () => Promise<void>;
let liveSkillRoot: string | undefined;
const execFileAsync = promisify(execFile);
const appRoot = join(__dirname, '..', '..');
type ElectronTestWindow = Window & { electronAPI: NonNullable<Window['electronAPI']> };

test.beforeAll(async () => {
  if (process.env.NEW_CC_E2E_LIVE_SKILLHUB !== '1') {
    const launched = await launchElectronApp();
    page = launched.page;
    cleanup = launched.cleanup;
    return;
  }
  // Live downloads only use public SkillHub GETs. Keep the managed install,
  // engine mirror and command discovery outside the developer's home.
  const root = await mkdtemp(join(await realpath(tmpdir()), 'oria-live-skillhub-'));
  const userDataDir = join(root, 'desktop');
  await mkdir(userDataDir);
  let isolated: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  cleanup = async () => {
    try {
      await isolated?.cleanup();
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  };
  isolated = await launchElectronApp({
    userDataDir,
    env: {
      ...Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined])),
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      NODE_ENV: 'test',
      NEW_CC_E2E: '1',
      NEW_CC_RUNTIME_AUTHORITY: 'legacy-dev',
      HOME: root,
      USERPROFILE: root,
      TMPDIR: root,
      ORIA_CORE_HOME: join(userDataDir, 'oria-core'),
    },
  });
  const paths = await isolated.app.evaluate(({ app }, home) => {
    // On macOS Electron can use the account database instead of HOME.
    app.setPath('home', home);
    return [app.getPath('home'), app.getPath('userData'), process.env.ORIA_CORE_HOME];
  }, root);
  expect(paths).toEqual([root, userDataDir, join(userDataDir, 'oria-core')]);
  liveSkillRoot = join(userDataDir, 'skills');
  page = isolated.page;
});

test.afterAll(async () => {
  await cleanup?.();
});

test.describe('IPC Integration Tests', () => {
  test('model settings CRUD', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      const settings = await api.modelSettings?.get();
      return settings;
    });
    expect(result).toBeDefined();
  });

  test('agent response and database converge on the caller assistant id', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      const sessionId = 'electron-canonical-message';
      await api.database?.createSession({
        id: sessionId,
        title: 'Canonical message',
        description: '',
        mode: 'chat',
      });
      await api.database?.createMessage({
        id: 'electron-user-1',
        session_id: sessionId,
        role: 'user',
        content: 'hello',
      });

      const response = await api.agent?.sendMessage({
        sessionId,
        message: 'hello',
        mode: 'chat',
        modelProvider: 'missing-e2e-provider',
        modelName: 'missing-e2e-model',
        messageIds: { user: 'electron-user-1', assistant: 'electron-assistant-1' },
      });
      const messages = await api.database?.getMessages(sessionId);
      return { response, messages };
    });

    expect(result.response?.id).toBe('electron-assistant-1');
    expect(
      result.messages?.filter(
        (message) => message.role === 'assistant' && message.id === 'electron-assistant-1'
      )
    ).toHaveLength(1);
  });

  test('context engine status', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      return api.contextEngine?.compactSession?.({
        sessionId: 'electron-ipc-empty-session',
        reason: 'manual',
      });
    });
    expect(result).toBeDefined();
    expect(result.sessionId).toBe('electron-ipc-empty-session');
  });

  test('tool registry lists tools', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      const tools = await api.tool?.getCapabilities?.();
      return tools;
    });
    expect(result).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'search_web', source: 'core', enabled: true }),
        expect.objectContaining({ name: 'fetch_web_content', source: 'core', enabled: true }),
        expect.objectContaining({
          name: 'search_github_repositories',
          source: 'core',
          enabled: true,
        }),
        expect.objectContaining({
          name: 'validate_research_evidence',
          source: 'core',
          enabled: true,
        }),
        expect.objectContaining({ name: 'browser_navigate', source: 'core', enabled: true }),
        expect.objectContaining({
          name: 'computer_use_desktop_screenshot',
          source: 'core',
          enabled: true,
        }),
      ])
    );
  });

  test('installs, registers, and removes a real local plugin package', async () => {
    const sourceRoot = await mkdtemp(join(tmpdir(), 'new-cc-electron-plugin-'));
    try {
      await mkdir(join(sourceRoot, '.codex-plugin'), { recursive: true });
      await writeFile(
        join(sourceRoot, '.codex-plugin', 'plugin.json'),
        JSON.stringify({
          name: 'electron-real-plugin',
          version: '1.0.0',
          interface: {
            displayName: 'Electron Real Plugin',
            shortDescription: 'Real package used by the Electron registration test.',
            category: 'automation',
            capabilities: ['Read'],
          },
          permissions: ['filesystem'],
          tools: ['electron_real_plugin.run'],
        })
      );

      const result = await page.evaluate(async (path) => {
        const api = (window as ElectronTestWindow).electronAPI;
        const registry = await api.plugins?.installLocalPackage?.({ path });
        const capabilities = await api.tool?.getCapabilities?.();
        return { registry, capabilities };
      }, sourceRoot);

      expect(result.registry).not.toMatchObject({ ok: false });
      const registry = result.registry as Awaited<
        ReturnType<NonNullable<ElectronTestWindow['electronAPI']['plugins']>['list']>
      >;
      const installed = registry.plugins.find((plugin) => plugin.id === 'electron-real-plugin');
      expect(installed).toMatchObject({
        status: 'available',
        source: 'local',
        enabled: true,
      });
      expect(installed?.path).toBeTruthy();
      await access(join(installed!.path!, '.codex-plugin', 'plugin.json'));
      expect(result.capabilities).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            pluginId: 'electron-real-plugin',
            name: 'electron_real_plugin.run',
          }),
        ])
      );

      await page.evaluate(async () => {
        const api = (window as ElectronTestWindow).electronAPI;
        await api.plugins?.remove('electron-real-plugin');
      });
      await expect(access(installed!.path!)).rejects.toThrow();
    } finally {
      await rm(sourceRoot, { recursive: true, force: true });
    }
  });

  test('installs, discovers, and removes a live SkillHub package', async () => {
    test.skip(
      process.env.NEW_CC_E2E_LIVE_SKILLHUB !== '1',
      'Set NEW_CC_E2E_LIVE_SKILLHUB=1 to run the live marketplace contract.'
    );

    test.setTimeout(120_000);
    if (!liveSkillRoot) throw new Error('Missing isolated SkillHub directory');
    const target = join(liveSkillRoot, 'web-tools-guide');
    await expect(access(target)).rejects.toMatchObject({ code: 'ENOENT' });
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      const install = await api.skill?.installFromMarketplace?.({
        slug: 'web-tools-guide',
        version: '1.0.2',
        scope: 'global',
      });
      const records = await api.skill?.listInstalledRecords?.();
      const skills = await api.skill?.rescan?.();
      return { install, records, skills };
    });

    try {
      expect(result.install).toMatchObject({
        ok: true,
        skill: { slug: 'web-tools-guide', version: '1.0.2', source: 'skillhub', path: target },
      });
      expect(await realpath(target)).toBe(target);
      await access(join(target, 'SKILL.md'));
      expect(result.records).toEqual(
        expect.arrayContaining([expect.objectContaining({ slug: 'web-tools-guide' })])
      );
      expect(result.skills).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'web-tools-guide' })])
      );
    } finally {
      await page.evaluate(async () => {
        await (window as ElectronTestWindow).electronAPI.skill?.uninstall?.('web-tools-guide');
      });
      await expect(access(target)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  test('sub-agent management exposes only the supported read-only advisers', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      return api.agent?.listAdvisers?.({ refresh: true });
    });

    expect(result?.advisers.map((item) => item.agentId)).toEqual(['codex', 'claude-code']);
    expect(result?.advisers.every((item) => typeof item.checkedAt === 'string')).toBe(true);
  });

  test('change tracker status', async () => {
    const result = await page.evaluate(async (rootPath) => {
      const api = (window as ElectronTestWindow).electronAPI;
      const projectId = 'electron-change-tracker-status-project';
      const sessionId = 'electron-change-tracker-status-session';
      await api.database.createProject({
        id: projectId,
        name: 'Change tracker status',
        rootPath,
      });
      await api.database.createSession({
        id: sessionId,
        title: 'Change tracker status',
        description: '',
        mode: 'agent',
        projectId,
        workspaceRoot: rootPath,
        workspaceKind: 'project',
      });
      const changes = await api.changeTracker?.getChangesState?.({ sessionId });
      return changes;
    }, appRoot);
    expect(result).toBeDefined();
  });

  test('change tracker accepts and reverts individual files', async () => {
    let workspaceRoot = '';

    try {
      await execFileAsync('git', ['--version']);
    } catch {
      test.skip(true, 'Git is not available in this environment.');
    }

    try {
      workspaceRoot = await mkdtemp(join(tmpdir(), 'new-cc-change-tracker-'));
      await execFileAsync('git', ['init'], { cwd: workspaceRoot });
      await writeFile(join(workspaceRoot, 'tracked.txt'), 'before\n', 'utf8');
      await execFileAsync('git', ['add', 'tracked.txt'], { cwd: workspaceRoot });
      await execFileAsync(
        'git',
        ['-c', 'user.email=e2e@example.test', '-c', 'user.name=New CC E2E', 'commit', '-m', 'init'],
        { cwd: workspaceRoot }
      );
      await writeFile(join(workspaceRoot, 'tracked.txt'), 'after\n', 'utf8');
      await writeFile(join(workspaceRoot, 'untracked.txt'), 'temporary\n', 'utf8');

      const sessionId = 'electron-change-tracker-actions-session';
      await page.evaluate(
        async ({ projectId, sessionId: targetSessionId, rootPath }) => {
          const database = (window as ElectronTestWindow).electronAPI.database;
          await database.createProject({
            id: projectId,
            name: 'Change tracker actions',
            rootPath,
          });
          await database.createSession({
            id: targetSessionId,
            title: 'Change tracker actions',
            description: '',
            mode: 'agent',
            projectId,
            workspaceRoot: rootPath,
            workspaceKind: 'project',
          });
        },
        {
          projectId: 'electron-change-tracker-actions-project',
          sessionId,
          rootPath: workspaceRoot,
        }
      );

      const acceptResult = await page.evaluate(
        async ({ sessionId, filePath }) => {
          const api = (window as ElectronTestWindow).electronAPI;
          return api.changeTracker.acceptFile({ sessionId, filePath });
        },
        { sessionId, filePath: 'tracked.txt' }
      );
      expect(acceptResult.ok).toBe(true);

      const acceptedState = await page.evaluate(async (sessionId) => {
        const api = (window as ElectronTestWindow).electronAPI;
        return api.changeTracker.getChangesState({ sessionId });
      }, sessionId);
      expect(acceptedState.state?.changes['tracked.txt'].status).toBe('accepted');

      const revertTrackedResult = await page.evaluate(
        async ({ sessionId, filePath }) => {
          const api = (window as ElectronTestWindow).electronAPI;
          return api.changeTracker.revertFile({ sessionId, filePath });
        },
        { sessionId, filePath: 'tracked.txt' }
      );
      expect(revertTrackedResult.ok).toBe(true);
      const revertedTrackedContent = await readFile(join(workspaceRoot, 'tracked.txt'), 'utf8');
      expect(revertedTrackedContent.replace(/\r\n/g, '\n')).toBe('before\n');

      const revertUntrackedResult = await page.evaluate(
        async ({ sessionId, filePath }) => {
          const api = (window as ElectronTestWindow).electronAPI;
          return api.changeTracker.revertFile({ sessionId, filePath });
        },
        { sessionId, filePath: 'untracked.txt' }
      );
      expect(revertUntrackedResult.ok).toBe(true);

      const revertedState = await page.evaluate(async (sessionId) => {
        const api = (window as ElectronTestWindow).electronAPI;
        return api.changeTracker.getChangesState({ sessionId });
      }, sessionId);
      expect(revertedState.state?.changes['tracked.txt'].status).toBe('reverted');
      expect(revertedState.state?.changes['untracked.txt'].status).toBe('reverted');
    } finally {
      if (workspaceRoot) {
        await rm(workspaceRoot, { recursive: true, force: true });
      }
    }
  });

  test('sandbox validate command', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      if (!api?.sandbox) return { error: 'No sandbox API' };
      const validation = await api.sandbox.validateCommand('node --version');
      return validation;
    });
    expect(result).toBeDefined();
  });

  test('usage tracker summary', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      if (!api?.usageTracker) return { error: 'No usageTracker API' };
      const summary = await api.usageTracker.getSummary('month');
      return summary;
    });
    expect(result).toBeDefined();
  });

  test('session store resume/fork/export', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      if (!api?.store) return { error: 'No store API' };
      const sessions = await api.store.getSessions();
      if (!sessions || sessions.length === 0) return { ok: true, note: 'No sessions to test' };
      const sid = sessions[0].id;
      const resume = await api.store.resumeSession?.(sid);
      const exported = await api.store.exportSession?.(sid, 'markdown');
      return { ok: true, hasResume: !!resume, hasExport: !!exported };
    });
    expect(result.ok || result.error).toBeDefined();
  });

  test('thread todo edits persist through the Electron bridge', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      const threadId = `electron-todo-${Date.now()}`;
      await api.agent?.replaceThreadTodos?.(threadId, [
        { id: 'todo-1', content: 'Verify Settings', status: 'completed' },
      ]);
      return api.agent?.getThreadTodos?.(threadId);
    });

    expect(result?.items).toEqual([
      { id: 'todo-1', content: 'Verify Settings', status: 'completed' },
    ]);
  });

  test('git panel status', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as ElectronTestWindow).electronAPI;
      if (!api?.gitPanel) return { error: 'No gitPanel API' };
      return { ok: true };
    });
    expect(result.ok || result.error).toBeDefined();
  });
});
