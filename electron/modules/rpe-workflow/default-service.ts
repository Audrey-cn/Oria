import { desktopComponents } from './component-desktop';
import { app, webContents } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRpeHostCliRunner } from './runner';
import { resolveOriaCoreRuntimePaths } from '../oria-engine/paths';
import { createRpeWorkflowService, type RpeWorkflowService } from './service';
import { rpeToolCategorySchema } from '../../shared/rsi';
import { getVaultConfig } from '../memory/vault';
import { recordRsiRpeSignal } from '../rsi/rpe-evolve';
import { botRpeOwner } from './bot-owner';
import { windowRegistryService } from '../window-registry';
import { buildRpeMcpServerConfig } from './mcp-connector';
import { createProductionProposalLedgerService } from '../proposal-ledger/production';
import { ch } from '../../shared/ipc-channels';
import { rpeLearningEnabled } from './learning-policy';

async function experienceVault(profile?: string) {
  if (!profile || !(await rpeLearningEnabled(profile))) return null;
  return (await getVaultConfig()).vaultPath;
}

let service: RpeWorkflowService | undefined;
let components: ReturnType<typeof desktopComponents> | undefined;
export function getRpeComponents() {
  getRpeWorkflowService();
  if (!components) throw new Error('RPE component service unavailable');
  return components;
}

function bundledVersion(): string {
  const manifestPath = app.isPackaged
    ? path.join(process.resourcesPath, 'oria-engine', 'engine-manifest.json')
    : path.join(app.getAppPath(), 'runtime', 'engine-manifest.json');
  try {
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (manifest && typeof manifest === 'object' && 'oriaCore' in manifest) {
      const oriaCore = manifest.oriaCore;
      if (
        oriaCore &&
        typeof oriaCore === 'object' &&
        'version' in oriaCore &&
        typeof oriaCore.version === 'string'
      )
        return oriaCore.version;
    }
  } catch {
    // A missing manifest is displayed as unknown; never guess a runtime version.
  }
  return 'unknown';
}

export function getRpeWorkflowService(): RpeWorkflowService {
  if (!service) {
    const dbPath = path.join(app.getPath('userData'), 'rpe-workflow', 'host.sqlite');
    // Packaged apps never execute a sibling checkout or a PATH-provided interpreter.
    // In development, an explicit override wins, then a provisioned sibling venv.
    const siblingRoot = path.resolve(app.getAppPath(), '..', 'rpe-harness');
    const siblingSourceRoot = path.join(siblingRoot, 'src');
    const developmentOverride =
      !app.isPackaged &&
      (process.env.NEW_CC_RPE_SOURCE_ROOT !== undefined ||
        process.env.NEW_CC_RPE_PYTHON !== undefined);
    const useSibling =
      !app.isPackaged &&
      !developmentOverride &&
      existsSync(path.join(siblingSourceRoot, 'rpe_harness', '__main__.py')) &&
      existsSync(
        path.join(
          siblingRoot,
          '.venv',
          process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
        )
      );
    const runtime = developmentOverride
      ? {}
      : useSibling
        ? { sourceRoot: siblingSourceRoot }
        : {
            pythonPath: resolveOriaCoreRuntimePaths({
              appPath: app.getAppPath(),
              isPackaged: app.isPackaged,
              resourcesPath: process.resourcesPath,
              platform: process.platform,
              arch: process.arch,
            }).pythonExecutable,
            sourceRoot: null,
          };
    let active = runtime;
    let ledger = dbPath;
    let runner = createRpeHostCliRunner({ managedDbPath: dbPath, ...active });
    const manager = desktopComponents(
      dbPath,
      runtime.pythonPath ?? '',
      (pythonPath, nextLedger = dbPath) => {
        const next = { pythonPath, sourceRoot: null };
        const replacement = createRpeHostCliRunner({ managedDbPath: nextLedger, ...next });
        ledger = nextLedger;
        active = next;
        runner = replacement;
        service?.invalidateRuntime();
      }
    );
    components = manager;
    service = createRpeWorkflowService({
      runner: {
        runHostCommand: (args, options) =>
          manager.use(
            () => {
              const bound = [...args];
              const index = bound.indexOf('--db');
              if (index >= 0 && bound[index + 1] === dbPath) bound[index + 1] = ledger;
              return runner.runHostCommand(bound, options);
            },
            args[0],
            args[1]
          ),
      },
      bundledOriaCoreVersion: bundledVersion(),
      get dbPath() {
        return ledger;
      },
      experienceVault,
      buildMcpConfig: (options) =>
        manager.use(() => buildRpeMcpServerConfig({ ...options, ...active, dbPath: ledger })),
      reviewLedger: createProductionProposalLedgerService(),
      onReviewsChanged(ownerId, sessionId) {
        const sender = webContents.fromId(ownerId);
        if (sender && !sender.isDestroyed())
          sender.send(ch('rpe-workflow:reviews-changed'), sessionId);
      },
      async onVerification(signal, profile) {
        // Successes are recorded only from the complete verified Host response.
        if (signal.succeeded || !signal.scope) return;
        const vault = await experienceVault(profile);
        if (!vault) return;
        const category = rpeToolCategorySchema.safeParse(
          {
            spreadsheet: 'spreadsheet',
            tabular: 'spreadsheet',
            json: 'file',
            env: 'file',
            sqlite: 'file',
            contract: 'other',
          }[signal.toolCategory]
        );
        await recordRsiRpeSignal(vault, {
          ...signal,
          toolCategory: category.success ? category.data : 'other',
        });
      },
      statePath: path.join(path.dirname(dbPath), app.isPackaged ? 'state-v1.json' : 'state.json'),
      previousStatePath:
        app.isPackaged && !existsSync(path.join(path.dirname(dbPath), 'desktop-v1'))
          ? path.join(path.dirname(dbPath), 'state.json')
          : undefined,
      resolveOwnerIdentity(ownerId) {
        if (ownerId < 0) {
          const registration = botRpeOwner(ownerId);
          if (!registration) throw new Error('RPE background task is no longer registered');
          return registration.identity;
        }
        const entry = windowRegistryService.getByWebContentsId(ownerId);
        if (!entry || (entry.type !== 'main' && entry.type !== 'thread')) {
          throw new Error('RPE window access denied: no trusted window identity');
        }
        return entry.id;
      },
      isOwnerAlive: (ownerId) =>
        ownerId < 0 ? !!botRpeOwner(ownerId) : webContents.fromId(ownerId)?.isDestroyed() === false,
    });
  }
  return service;
}
