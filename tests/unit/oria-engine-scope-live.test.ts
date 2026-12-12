import { usesStandardOriaCoreGateway } from '../../electron/modules/oria-engine/supervisor';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createSecretVaultService } from '../../electron/modules/secret-vault/service';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import { OriaCoreRuntimeSupervisor } from '../../electron/modules/oria-engine/supervisor';
import { resolveOriaCoreRuntimeTarget } from '../../electron/modules/oria-engine/paths';
import runtimeManifest from '../../runtime/engine-manifest.json';
import { isOriaCoreGeneratedPath } from '../../tools/oria-core-generated-paths.mjs';
import { compileOriaCoreBytecode, hashRuntimeTree } from '../../tools/prepare-oria-core-python.mjs';

import { startSemanticArchiveProvider } from '../fixtures/oria-core/semantic-archive-provider';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(__dirname, '../..');
const vendoredSourceRoot = path.join(repoRoot, 'runtime/oria-engine');
const preparedTarget = resolveOriaCoreRuntimeTarget(process.platform, process.arch);
const preparedPythonRoot = path.join(repoRoot, 'runtime/python', preparedTarget, 'python');
const preparedPythonExecutable = path.join(preparedPythonRoot, 'bin/python3.14');
const preparedPythonAvailable = existsSync(preparedPythonExecutable);
const canonical = usesStandardOriaCoreGateway(process.env);
const describeWithPreparedOriaCore = describe.skipIf(!preparedPythonAvailable);

function excludesGeneratedOriaCoreSource(source: string): boolean {
  const relative = path.relative(vendoredSourceRoot, source).split(path.sep).join('/');
  return relative === '' || !isOriaCoreGeneratedPath(relative);
}

function excludesPythonBytecode(source: string): boolean {
  const relative = path.relative(preparedPythonRoot, source);
  if (!relative) return true;
  const segments = relative.split(path.sep);
  return !segments.includes('__pycache__') && !/\.py[co]$/.test(path.basename(relative));
}

async function listPythonBytecodeEvidence(root: string, current = root): Promise<string[]> {
  const evidence: string[] = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolute = path.join(current, entry.name);
    const relative = path.relative(root, absolute).split(path.sep).join('/');
    if (entry.isDirectory() && entry.name === '__pycache__') {
      evidence.push(relative);
    } else if (entry.isDirectory()) {
      evidence.push(...(await listPythonBytecodeEvidence(root, absolute)));
    } else if (/\.py[co]$/.test(entry.name)) {
      evidence.push(relative);
    }
  }
  return evidence.sort();
}

describeWithPreparedOriaCore('Hermes workspace scope live Gateway to Electron e2e', () => {
  let fixtureRoot = '';
  let isolatedRuntimeRoot = '';
  let sourceRoot = '';
  let livePython = '';
  let initialRuntimeTreeDigest = '';
  let initialSourceTreeDigest = '';
  let preparedBytecode: string[] = [];
  let runtimeHome = '';
  let projectPath = '';
  let guardedFixture = '';
  let archiveProvider: Awaited<ReturnType<typeof startSemanticArchiveProvider>> | null = null;
  let supervisor: OriaCoreRuntimeSupervisor | null = null;
  let service: ReturnType<typeof createOriaCoreRuntimeService> | null = null;

  beforeAll(async () => {
    fixtureRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-engine-scope-e2e-')));
    isolatedRuntimeRoot = path.join(fixtureRoot, 'runtime');
    sourceRoot = path.join(isolatedRuntimeRoot, 'oria-engine');
    const isolatedPythonRoot = path.join(isolatedRuntimeRoot, 'python');
    await Promise.all([
      cp(vendoredSourceRoot, sourceRoot, {
        recursive: true,
        verbatimSymlinks: true,
        filter: excludesGeneratedOriaCoreSource,
      }),
      cp(preparedPythonRoot, isolatedPythonRoot, {
        recursive: true,
        verbatimSymlinks: true,
        filter: excludesPythonBytecode,
      }),
    ]);
    livePython = path.join(isolatedPythonRoot, 'bin/python3.14');
    expect(await listPythonBytecodeEvidence(isolatedRuntimeRoot)).toEqual([]);
    await compileOriaCoreBytecode({
      target: preparedTarget,
      runtimeRoot: isolatedRuntimeRoot,
      sourceRoot,
      pythonVersion: runtimeManifest.python.version,
    });
    preparedBytecode = await listPythonBytecodeEvidence(isolatedRuntimeRoot);
    expect(preparedBytecode.length).toBeGreaterThan(0);
    initialRuntimeTreeDigest = await hashRuntimeTree(isolatedRuntimeRoot);
    // hashRuntimeTree excludes the sibling hermes-agent tree from the runtime digest.
    initialSourceTreeDigest = await hashRuntimeTree(sourceRoot);

    runtimeHome = path.join(fixtureRoot, 'oria-core');
    await mkdir(runtimeHome, { recursive: true });
    if (canonical) {
      archiveProvider = await startSemanticArchiveProvider(() => `rm -rf "${guardedFixture}"`);
      const { provider } = archiveProvider;
      await writeFile(
        path.join(runtimeHome, 'config.yaml'),
        JSON.stringify({
          model: { ...provider, default: provider.model },
          auxiliary: { compression: provider, title_generation: { enabled: false } },
          approvals: { mode: 'manual' },
          gateway: { multiplex_profiles: true },
        })
      );
      await writeFile(path.join(runtimeHome, '.env'), 'OPENAI_API_KEY=local-archive-fixture\n');
    }
    projectPath = path.join(runtimeHome, 'source-project');
    await mkdir(projectPath, { recursive: true });
    projectPath = await realpath(projectPath);
    const seed = String.raw`
import os
import sys
from pathlib import Path
from oria_core_state import SessionDB

root = Path(sys.argv[1])
project = Path(sys.argv[2]).resolve()
target = root / "profiles" / "compliance"
target.mkdir(parents=True, exist_ok=True)
qa = root / "profiles" / "qa"
qa.mkdir(parents=True, exist_ok=True)
source_private = root / "seed-projectless"
source_work = source_private / "work"
source_outputs = source_private / "outputs"
source_work.mkdir(parents=True, exist_ok=True)
source_outputs.mkdir(parents=True, exist_ok=True)

def seed_archive(db, session_id, kind, commit=True):
    db.create_session(
        session_id,
        source="desktop",
        cwd=str(project if kind == "project" else source_work),
        workspace_kind=kind,
        project_id="p_source_raw" if kind == "project" else None,
        projectless_output_directory=str(source_outputs) if kind == "projectless" else None,
    )
    db.set_session_title(session_id, f"Archive {session_id}")
    db.append_message(session_id, "user", f"archive {kind}")
    db.end_session(session_id, "completed")
    db.set_session_archived(session_id, True)
    snapshot = db.snapshot_semantic_archive_source(session_id)
    token = f"preview-{session_id}"
    db.save_semantic_archive_preview(
        snapshot=snapshot,
        content={"schema_version": 1, "overview": f"{kind} result"},
        searchable_text=f"{kind} result",
        memory_sync_state="disabled",
        preview_token=token,
    )
    if commit:
        db.commit_semantic_archive_preview(token)

db = SessionDB(root / "state.db")
seed_archive(db, "archive-project", "project")
seed_archive(db, "archive-projectless", "projectless")
assert db.purge_semantic_archive_source("archive-projectless", bypass_due=True)["purged"]
seed_archive(db, "archive-stale", "projectless")
seed_archive(db, "archive-publish", "project", commit=False)
seed_archive(db, "archive-cancel", "project", commit=False)
seed_archive(db, "archive-clean", "project")
seed_archive(db, "archive-change-during-generation", "project", commit=False)
assert db.cancel_semantic_archive_preview("preview-archive-change-during-generation")
seed_archive(db, "archive-due", "project")
db._execute_write(lambda conn: conn.execute("UPDATE session_semantic_archives SET purge_after = 1 WHERE logical_session_id = ?", ("archive-due",)))
db.set_session_archived("archive-stale", False)
db.reopen_session("archive-stale")

for session_id, kind in (("handoff-project", "project"), ("handoff-projectless", "projectless")):
    db.create_session(
        session_id,
        source="desktop",
        cwd=str(project if kind == "project" else source_work),
        workspace_kind=kind,
        project_id="p_source_raw" if kind == "project" else None,
        projectless_output_directory=str(source_outputs) if kind == "projectless" else None,
    )
    db.set_session_title(session_id, f"Handoff {kind}")
    db.append_message(session_id, "user", f"handoff {kind}")
    db.append_message(session_id, "assistant", "ready")
db.create_session(
    "handoff-rollback",
    source="desktop",
    cwd=str(source_work),
    workspace_kind="projectless",
    projectless_output_directory=str(source_outputs),
)
db.set_session_title("handoff-rollback", "Rollback validation source")
db.append_message("handoff-rollback", "user", "validate rollback")
db.append_message("handoff-rollback", "assistant", "ready")
db.close()

for profile_home, project_id in ((target, "p_compliance_shared"), (qa, "p_qa_shared")):
    profile_db = SessionDB(profile_home / "state.db")
    profile_db.create_session(
        "shared-profile-session",
        source="desktop",
        cwd=str(project),
        workspace_kind="project",
        project_id=project_id,
    )
    profile_db.set_session_title("shared-profile-session", f"Shared {project_id}")
    if profile_home == target:
        seed_archive(profile_db, "archive-named", "projectless")
    profile_db.close()
`;
    await execFileAsync(livePython, ['-I', '-B', '-c', seed, runtimeHome, projectPath], {
      cwd: sourceRoot,
      env: {
        ...process.env,
        ORIA_CORE_HOME: runtimeHome,
        NEW_CC_PROJECTLESS_ROOT: path.join(runtimeHome, 'managed-projectless'),
        PYTHONPATH: sourceRoot,
      },
    });

    if (canonical) {
      await writeFile(
        path.join(runtimeHome, 'profiles', 'compliance', 'config.yaml'),
        'model:\n  default: fixture-model\n'
      );
    }

    supervisor = new OriaCoreRuntimeSupervisor({
      instance: resolveNewCCOriaCoreInstance({
        environment: {},
        userDataPath: path.dirname(runtimeHome),
      }),
      paths: {
        manifestPath: path.join(repoRoot, 'runtime/engine-manifest.json'),
        sourceRoot,
        pythonExecutable: livePython,
        workingDirectory: sourceRoot,
      },
      identity: { version: 'live-fixture-version', commit: 'live-fixture-commit' },
      environment: {
        ...process.env,
        ORIA_CORE_HOME: runtimeHome,
        NEW_CC_PROJECTLESS_ROOT: path.join(runtimeHome, 'managed-projectless'),
      },
      readinessTimeoutMs: 90_000,
    });
    await supervisor.start();
    // The Gateway requires host-mediated vault redaction even with no stored credentials.
    // Inject a deterministic test crypto adapter because Vitest runs without Electron safeStorage.
    const vault = createSecretVaultService({
      path: path.join(runtimeHome, 'test-secret-vault.json'),
      crypto: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
      platform: 'darwin',
    });
    service = createOriaCoreRuntimeService(supervisor, undefined, undefined, undefined, vault);
  }, 300_000);

  async function stopFixtureGateway() {
    if (!supervisor) return;
    if (service) await service.shutdown();
    else await supervisor.stop();
    // Disconnecting the desktop bridge leaves the canonical Gateway running.
    if (canonical) {
      await execFileAsync(
        livePython,
        [
          '-I',
          '-B',
          '-c',
          [
            'import sys, psutil',
            'from pathlib import Path',
            'sys.path.insert(0, sys.argv[1])',
            'from gateway.control_socket import pause_gateway_for_update',
            'reply = pause_gateway_for_update(Path(sys.argv[2]), timeout=5)',
            'if reply and reply.get("pid"):',
            '    try:',
            '        psutil.Process(reply["pid"]).wait(timeout=10)',
            '    except psutil.NoSuchProcess:',
            '        pass',
          ].join('\n'),
          sourceRoot,
          runtimeHome,
        ],
        { env: { ...process.env, ORIA_CORE_HOME: runtimeHome }, timeout: 18_000 }
      );
    }
    service = null;
    supervisor = null;
  }

  afterAll(async () => {
    try {
      // Also covers setup or a test failing before the integrity check.
      await stopFixtureGateway();
    } finally {
      await archiveProvider?.close();
    }
    // The fixture owns the interpreter, source, home and sibling control directory.
    if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
  }, 60_000); // Allow the bounded 18s Gateway stop plus removal of the prepared runtime.

  it('preserves project and projectless scope through real archive continuation and handoff RPCs', async () => {
    const runtime = service!;
    const sourceSessions = await runtime.listSessions(101, { archived: 'include' });
    const source = (storedSessionId: string) =>
      sourceSessions.find((session) => session.storedSessionId === storedSessionId)!.sessionId;

    const archiveSession = sourceSessions.find(
      (session) => session.storedSessionId === 'archive-projectless'
    );
    expect(archiveSession?.semanticArchive).toMatchObject({ state: 'semantic_only' });
    const archiveDetail = await runtime.getSemanticArchive(101, {
      sessionId: source('archive-projectless'),
    });
    expect(archiveDetail.state).toBe('semantic_only');
    expect(archiveDetail.archive?.content).toMatchObject({ overview: 'projectless result' });

    const projectContinuation = await runtime.continueFromSemanticArchive(
      101,
      source('archive-project')
    );
    expect(projectContinuation).toMatchObject({
      workspaceKind: 'project',
      projectId: 'p_source_raw',
      cwd: projectPath,
    });
    const projectlessContinuation = await runtime.continueFromSemanticArchive(
      101,
      source('archive-projectless')
    );
    expect(projectlessContinuation).toMatchObject({
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
    });

    const { stdout: archiveEvidence } = await execFileAsync(livePython, [
      '-I',
      '-B',
      '-c',
      'import json, sqlite3, sys; from pathlib import Path; ' +
        'db = sqlite3.connect(Path(sys.argv[1]).as_uri() + "?mode=ro", uri=True); ' +
        'rows = db.execute("SELECT role, display_kind, content FROM messages WHERE session_id=?", ' +
        '(sys.argv[2],)).fetchall(); print(json.dumps(rows))',
      path.join(runtimeHome, 'state.db'),
      projectContinuation.storedSessionId,
    ]);
    expect(JSON.parse(archiveEvidence)).toEqual([
      ['assistant', 'hidden', expect.stringContaining('LOSSY REFERENCE ONLY')],
    ]);

    for (const kind of ['project', 'projectless'] as const) {
      const preview = await runtime.prepareProfileHandoff(101, {
        sourceSessionId: source(`handoff-${kind}`),
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      const committed = await runtime.commitProfileHandoff(101, preview.previewToken);
      const targetSessions = await runtime.listSessions(101, {
        profile: 'compliance',
        archived: 'include',
      });
      const target = targetSessions.find(
        (session) => session.storedSessionId === committed.storedSessionId
      );
      expect(target).toMatchObject({
        workspaceKind: kind,
        projectId: kind === 'project' ? expect.any(String) : null,
        cwd: kind === 'project' ? projectPath : null,
      });
      if (kind === 'project') {
        expect(runtime.getOwnedProjectSessionCwd(101, committed.sessionId)).toBe(projectPath);
      } else {
        expect(runtime.getOwnedSessionCwd(101, committed.sessionId)).not.toBe(projectPath);
      }
    }

    const [complianceShared] = (
      await runtime.listSessions(101, { profile: 'compliance', archived: 'include' })
    ).filter((session) => session.storedSessionId === 'shared-profile-session');
    const [qaShared] = (
      await runtime.listSessions(101, { profile: 'qa', archived: 'include' })
    ).filter((session) => session.storedSessionId === 'shared-profile-session');
    expect(complianceShared).toMatchObject({
      profile: 'compliance',
      projectId: 'p_compliance_shared',
    });
    expect(qaShared).toMatchObject({ profile: 'qa', projectId: 'p_qa_shared' });
    expect(complianceShared!.sessionId).not.toBe(qaShared!.sessionId);

    const gatewayRequest = supervisor!.request.bind(supervisor);
    let corruptNextCommit = true;
    supervisor!.request = (async (method, params) => {
      const response = await gatewayRequest<Record<string, unknown>>(method, params);
      if (method === ('session.handoff.commit' as never) && corruptNextCommit) {
        corruptNextCommit = false;
        return { ...response, cwd: '/malformed-projectless-leak' } as never;
      }
      return response as never;
    }) as typeof supervisor.request;
    const originalOnServerRequest = supervisor!.onServerRequest.bind(supervisor);
    supervisor!.onServerRequest = () => () => {};
    let guardedRuntime: ReturnType<typeof createOriaCoreRuntimeService>;
    try {
      guardedRuntime = createOriaCoreRuntimeService(supervisor!);
    } finally {
      supervisor!.onServerRequest = originalOnServerRequest;
    }
    try {
      const guardedSources = await guardedRuntime.listSessions(202, { archived: 'include' });
      const guardedSource = guardedSources.find(
        (session) => session.storedSessionId === 'handoff-rollback'
      )!;
      const preview = await guardedRuntime.prepareProfileHandoff(202, {
        sourceSessionId: guardedSource.sessionId,
        targetProfile: 'compliance',
        attachmentIds: [],
      });
      await expect(guardedRuntime.commitProfileHandoff(202, preview.previewToken)).rejects.toThrow(
        /invalid projectless workspace/i
      );
      const afterRollback = await gatewayRequest<Record<string, unknown>>(
        'session.handoff.list' as never,
        {}
      );
      const receipt = (afterRollback.handoffs as Array<Record<string, unknown>>).find(
        (item) => item.handoff_id === preview.previewToken
      );
      expect(receipt).toMatchObject({ status: 'prepared', target: null });
      await expect(
        guardedRuntime.commitProfileHandoff(202, preview.previewToken)
      ).resolves.toMatchObject({ profile: 'compliance' });
    } finally {
      supervisor!.request = gatewayRequest;
    }
  }, 300_000);

  it.skipIf(!canonical)(
    'fences and rolls back archive continuations in their owning profile',
    async () => {
      const gateway = supervisor!;
      await expect(
        gateway.request('session.semantic_archive.continue', {
          session_id: 'archive-stale',
          source: 'desktop',
        })
      ).rejects.toThrow(/stale semantic archive/i);

      const archived = await service!.listSessions(101, {
        profile: 'compliance',
        archived: 'include',
      });
      const named = archived.find((row) => row.storedSessionId === 'archive-named')!;
      expect(named).toBeDefined();
      const request = gateway.request.bind(gateway);
      let rejectedId: string | undefined;
      gateway.request = (async (method, params) => {
        const response = await request<Record<string, unknown>>(method, params);
        if (method === 'session.semantic_archive.continue') {
          rejectedId = response.stored_session_id as string;
          expect(response.messages).toEqual([]);
          expect(response).toMatchObject({ lossy: true, restored: false, cwd: null });
          return { ...response, cwd: '/malformed-projectless-leak' } as never;
        }
        return response as never;
      }) as typeof gateway.request;
      try {
        await expect(service!.continueFromSemanticArchive(101, named.sessionId)).rejects.toThrow(
          /invalid projectless workspace/i
        );
      } finally {
        gateway.request = request;
      }
      expect(rejectedId).toBeTruthy();
      const remaining = await service!.listSessions(101, {
        profile: 'compliance',
        archived: 'include',
      });
      expect(remaining.some((row) => row.storedSessionId === 'archive-named')).toBe(true);
      expect(remaining.some((row) => row.storedSessionId === rejectedId)).toBe(false);
      await expect(
        gateway.request('session.semantic_archive.continuation.discard', {
          stored_session_id: 'archive-named',
          profile: 'compliance',
        })
      ).rejects.toThrow();
    },
    300_000
  );

  it.skipIf(!canonical)(
    'manages archive review, retention, search, and export through the owner',
    async () => {
      const gateway = supervisor!;
      await expect(
        gateway.request('session.semantic_archive.commit', {
          preview_token: 'preview-archive-publish',
        })
      ).resolves.toMatchObject({ state: 'committed' });
      await expect(
        gateway.request('session.semantic_archive.retain_source', {
          session_id: 'archive-publish',
          retain: true,
        })
      ).resolves.toMatchObject({ archive: { retain_source: true } });
      await expect(
        gateway.request('session.semantic_archive.search', {
          query: 'project',
          session_ids: ['archive-publish', 'archive-cancel'],
        })
      ).resolves.toMatchObject({ matches: [{ logical_session_id: 'archive-publish' }] });
      await expect(
        gateway.request('session.semantic_archive.export_source', {
          session_id: 'archive-publish',
        })
      ).resolves.toMatchObject({ export: { logical_session_id: 'archive-publish' } });
      await expect(
        gateway.request('session.semantic_archive.export_source', {
          session_id: 'archive-projectless',
        })
      ).rejects.toThrow(/full source is no longer available/i);
      await expect(
        gateway.request('session.semantic_archive.cancel', {
          preview_token: 'preview-archive-cancel',
        })
      ).resolves.toMatchObject({ cancelled: true, logical_session_id: 'archive-cancel' });
      await expect(
        gateway.request('session.semantic_archive.commit', {
          preview_token: 'preview-archive-cancel',
        })
      ).rejects.toThrow(/expired or not found/i);
      await expect(
        gateway.request('session.semantic_archive.cancel', {
          session_id: 'archive-projectless',
        })
      ).rejects.toThrow(/cleanup has started/i);
      await expect(
        gateway.request('session.semantic_archive.cancel', {
          session_id: 'archive-publish',
        })
      ).resolves.toMatchObject({ cancelled: true, logical_session_id: 'archive-publish' });
    },
    300_000
  );

  it.skipIf(!canonical)(
    'requires confirmation and honors retention for owner-managed source cleanup',
    async () => {
      const gateway = supervisor!;
      const source = { session_id: 'archive-clean' };
      await expect(
        gateway.request('session.semantic_archive.purge_source', source)
      ).rejects.toThrow();
      await gateway.request('session.semantic_archive.retain_source', { ...source, retain: true });
      await expect(
        gateway.request('session.semantic_archive.purge_source', {
          ...source,
          confirmed: true,
        })
      ).rejects.toThrow(/retain_source/);
      await gateway.request('session.semantic_archive.retain_source', { ...source, retain: false });
      await expect(
        gateway.request('session.semantic_archive.purge_source', {
          ...source,
          confirmed: true,
        })
      ).resolves.toMatchObject({ result: { status: 'purged', purged: true } });
      await expect(
        gateway.request('session.semantic_archive.purge_source', {
          ...source,
          confirmed: true,
        })
      ).resolves.toMatchObject({ result: { status: 'already_purged' } });
      await expect(
        gateway.request('session.semantic_archive.purge_due', {
          batch_size: 1,
        })
      ).resolves.toMatchObject({ result: { processed: 1, purged: 1 } });
      await expect(
        gateway.request('session.semantic_archive.get', {
          session_id: 'archive-due',
        })
      ).resolves.toMatchObject({ state: 'semantic_only' });
    },
    300_000
  );

  it.skipIf(!canonical)(
    'generates and commits an archive through the configured model provider',
    async () => {
      const gateway = supervisor!;
      const requestsBefore = archiveProvider!.requests;
      await expect(
        gateway.request('session.semantic_archive.create', {
          session_id: 'archive-stale',
          operation_id: 'reject-reopened-source',
        })
      ).rejects.toThrow();
      expect(archiveProvider!.requests).toBe(requestsBefore);
      const progress: string[] = [];
      const unsubscribe = gateway.onGatewayEvent((event) => {
        const payload = event.payload as { operation_id?: string; status?: string };
        if (
          event.type === 'semantic_archive.progress' &&
          payload.operation_id === 'live-archive-generation'
        ) {
          progress.push(payload.status!);
        }
      });
      try {
        const generated = await gateway.request<{ preview: { preview_token: string } }>(
          'session.semantic_archive.create',
          { session_id: 'archive-cancel', operation_id: 'live-archive-generation' }
        );
        expect(generated).toMatchObject({
          state: 'preview',
          operation_id: 'live-archive-generation',
          preview: { content: { overview: 'Generated through the loopback provider' } },
        });
        expect(archiveProvider!.requests).toBe(requestsBefore + 1);
        expect(progress).toEqual(['started', 'generating', 'validating', 'completed']);
        await expect(
          gateway.request('session.semantic_archive.commit', {
            preview_token: generated.preview.preview_token,
          })
        ).resolves.toMatchObject({ state: 'committed' });
      } finally {
        unsubscribe();
      }
    },
    300_000
  );

  it.skipIf(!canonical)(
    'rejects a preview if its source is reopened during generation',
    async () => {
      const gateway = supervisor!;
      const gate = archiveProvider!.holdNextRequest();
      const source = { session_id: 'archive-change-during-generation' };
      const generation = gateway.request('session.semantic_archive.create', {
        ...source,
        operation_id: 'source-changed-during-generation',
      });
      const outcome = generation.then(
        (result) => ({ result }),
        (error: unknown) => ({ error })
      );
      try {
        await Promise.race([
          gate.requested,
          outcome.then((settled) => {
            throw new Error('Archive generation ended before reaching the model', {
              cause: settled,
            });
          }),
        ]);
        await gateway.request('session.archive', { ...source, archived: false });
      } finally {
        gate.release();
      }
      await expect(outcome).resolves.toMatchObject({
        error: expect.objectContaining({
          message: expect.stringMatching(/not_archived|source_changed|session_busy/),
        }),
      });
      await expect(gateway.request('session.semantic_archive.get', source)).rejects.toThrow(
        /archive not found/i
      );
    },
    300_000
  );

  it.skipIf(!canonical)(
    'updates desktop metadata and resolves only the named approval in its session',
    async () => {
      const runtime = service!;
      const gateway = supervisor!;
      const [stored] = (await runtime.listSessions(101, { profile: 'qa' })).filter(
        (row) => row.storedSessionId === 'shared-profile-session'
      );
      await runtime.updateSessionMetadata(101, stored.sessionId, {
        title: 'Pinned from desktop',
        pinned: true,
      });
      const [updated] = (await runtime.listSessions(101, { profile: 'qa' })).filter(
        (row) => row.storedSessionId === 'shared-profile-session'
      );
      expect(updated).toMatchObject({ title: 'Pinned from desktop', pinned: true });
      const [other] = (await runtime.listSessions(101, { profile: 'compliance' })).filter(
        (row) => row.storedSessionId === 'shared-profile-session'
      );
      expect(other.title).not.toBe(updated.title);

      const created = await runtime.createSession(101, {
        workspaceKind: 'projectless',
        title: 'Desktop approval fixture',
      });
      const workdir = runtime.getOwnedSessionCwd(101, created.sessionId);
      expect(workdir).toBeTruthy();
      guardedFixture = path.join(workdir!, 'approval-owned-fixture');
      await mkdir(guardedFixture);
      const selection = { sessionId: created.sessionId };
      await expect(
        runtime.setPermissionMode(101, { ...selection, modeId: 'accept_edits' })
      ).resolves.toMatchObject({ currentModeId: 'accept_edits' });
      await expect(runtime.getPermissionMode(101, selection)).resolves.toMatchObject({
        currentModeId: 'accept_edits',
      });
      await runtime.setPermissionMode(101, { ...selection, modeId: 'default' });
      await runtime.submitPrompt(101, { ...selection, text: 'Run the guarded fixture' });
      let approvalId = '';
      await expect
        .poll(
          async () => {
            const approvals = await runtime.listApprovals(101, created.sessionId);
            approvalId = approvals[0]?.approvalId ?? '';
            return approvals.map((item) => item.command);
          },
          { timeout: 35_000 }
        )
        .toEqual([expect.stringContaining('approval-owned-fixture')])
        .catch(async (error: unknown) => {
          const reply = await gateway.request('session.resume', { session_id: created.sessionId });
          throw new Error(
            `Desktop approval never arrived. Owner snapshot: ${JSON.stringify(reply)}`,
            { cause: error }
          );
        });
      expect(existsSync(guardedFixture)).toBe(true);
      await expect(
        gateway.request('approval.respond', {
          session_id: created.sessionId,
          approval_id: 'irrelevant-approval-id',
          choice: 'deny',
        })
      ).resolves.toMatchObject({ resolved: 0 });
      await expect(
        runtime.respondApproval(101, { ...selection, approvalId, choice: 'deny' })
      ).resolves.toMatchObject({ resolved: 1 });
      await expect(runtime.listApprovals(101, created.sessionId)).resolves.toEqual([]);
      expect(existsSync(guardedFixture)).toBe(true);
      const waitForTurnEnd = () =>
        expect
          .poll(
            async () => {
              const reply = await gateway.request<{ running: boolean }>('session.resume', {
                session_id: created.sessionId,
                omit_messages: true,
              });
              return reply.running;
            },
            { timeout: 35_000 }
          )
          .toBe(false);
      await waitForTurnEnd();
      await runtime.setPermissionMode(101, { ...selection, modeId: 'dont_ask' });
      await runtime.submitPrompt(101, { ...selection, text: 'Run the guarded fixture' });
      await expect
        .poll(() => existsSync(guardedFixture), {
          timeout: 35_000,
        })
        .toBe(false);
      await expect(runtime.listApprovals(101, created.sessionId)).resolves.toEqual([]);
      // The tool can finish before the provider sends the final response.
      await waitForTurnEnd();
      await gateway.request('config.set', {
        session_id: created.sessionId,
        key: 'yolo',
        value: 'off',
      });
      await expect(runtime.getPermissionMode(101, selection)).resolves.toMatchObject({
        currentModeId: 'default',
      });
    },
    300_000
  );

  if (canonical) {
    it('reattaches to the same isolated gateway after losing the desktop socket', async () => {
      const gateway = supervisor!;
      const before = gateway.getStatus();
      const transitions: string[] = [];
      const unsubscribe = gateway.onStatus((status) =>
        transitions.push(status.failure?.code ?? status.state)
      );
      try {
        expect(before.state).toBe('ready');
        expect(before.pid).toBeGreaterThan(0);
        await gateway.request('session.list', {});
        // Drop only the temporary client's socket. Leave the Python process and its data intact.
        const link = (gateway as unknown as { transport: { socket: { terminate(): void } } })
          .transport;
        link.socket.terminate();
        await vi.waitFor(
          () => {
            expect(transitions).toContain('ORIA_CORE_TRANSPORT_CLOSED');
            expect(gateway.getStatus()).toMatchObject({ state: 'ready', pid: before.pid });
          },
          { timeout: 45000 }
        );
        await expect(gateway.request('session.list', {})).resolves.toBeDefined();
        expect(transitions.filter((s) => s === 'ORIA_CORE_TRANSPORT_CLOSED')).toHaveLength(1);
      } finally {
        unsubscribe();
      }
    }, 60000);
  }

  it('keeps the prepared bytecode, source and interpreter unchanged after Gateway use', async () => {
    await stopFixtureGateway();

    expect(await listPythonBytecodeEvidence(isolatedRuntimeRoot)).toEqual(preparedBytecode);
    await expect(hashRuntimeTree(isolatedRuntimeRoot)).resolves.toBe(initialRuntimeTreeDigest);
    await expect(hashRuntimeTree(sourceRoot)).resolves.toBe(initialSourceTreeDigest);
  }, 300_000);
});
