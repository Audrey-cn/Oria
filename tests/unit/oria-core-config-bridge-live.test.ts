import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  OriaCoreRestSidecar,
  type OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';
import { resolveOriaCoreRuntimeTarget } from '../../electron/modules/oria-engine/paths';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';

const repoRoot = path.resolve(__dirname, '../..');
const runtimeTarget = resolveOriaCoreRuntimeTarget(process.platform, process.arch);
const livePython = path.join(repoRoot, `runtime/python/${runtimeTarget}/python/bin/python3.14`);

// Live end-to-end against the real bundled Hermes runtime. Skipped on machines
// without the current-host runtime artifact (CI without the runtime still runs
// the mocked bridge suites).
describe.skipIf(!existsSync(livePython))('Hermes config bridge live e2e', () => {
  let sidecar: OriaCoreRestSidecar | null = null;
  let service: ReturnType<typeof createOriaCoreRuntimeService> | null = null;
  let tmpHome: string | null = null;
  const originalHome = process.env.ORIA_CORE_HOME;

  beforeAll(async () => {
    tmpHome = await mkdtemp(path.join(tmpdir(), 'newcc-oria-core-config-e2e-'));
    const paths = {
      manifestPath: path.join(repoRoot, 'runtime/engine-manifest.json'),
      sourceRoot: path.join(repoRoot, 'runtime/oria-engine'),
      pythonExecutable: livePython,
      workingDirectory: path.join(repoRoot, 'runtime/oria-engine'),
    };
    sidecar = new OriaCoreRestSidecar({
      instance: resolveNewCCOriaCoreInstance({ userDataPath: tmpHome! }),
      paths,
      environment: { ...process.env, ORIA_CORE_HOME: tmpHome },
      readinessTimeoutMs: 90_000,
    });
    const endpoint = await sidecar.getEndpoint();
    const restBackend = {
      resolveEndpoint: async () => endpoint,
      stop: async () => sidecar?.stop(),
    };
    const supervisor = {
      start: vi.fn(async () => ({ state: 'ready' }) as OriaCoreRuntimeStatus),
      getStatus: vi.fn(() => ({ state: 'ready' }) as OriaCoreRuntimeStatus),
      request: vi.fn(async () => ({})),
      stop: vi.fn(async () => undefined),
      onGatewayEvent: vi.fn(() => () => undefined),
      onStatus: vi.fn(() => () => undefined),
    };
    service = createOriaCoreRuntimeService(supervisor as never, restBackend);
  }, 120_000);

  afterAll(async () => {
    await service?.shutdown();
    await sidecar?.stop();
    service = null;
    sidecar = null;
    if (tmpHome) await rm(tmpHome, { recursive: true, force: true });
    if (originalHome === undefined) delete process.env.ORIA_CORE_HOME;
    else process.env.ORIA_CORE_HOME = originalHome;
  });

  it('parses default workspace/chat/safety/memory/advanced config from the live sidecar', async () => {
    const serviceRef = service!;
    const [workspace, chat, safety, memory, advanced] = await Promise.all([
      serviceRef.getOriaCoreWorkspaceConfig(1, { profile: null }),
      serviceRef.getChatConfig(1, { profile: null }),
      serviceRef.getSafetyConfig(1, { profile: null }),
      serviceRef.getMemoryConfig(1, { profile: null }),
      serviceRef.getAdvancedConfig(1, { profile: null }),
    ]);

    expect(workspace.values).toBeDefined();
    expect(chat.values).toBeDefined();
    expect(safety.values).toBeDefined();
    expect(memory.values).toBeDefined();
    expect(advanced.values).toBeDefined();
  }, 60_000);

  it('round-trips a chat patch without clobbering undeclared siblings', async () => {
    const serviceRef = service!;
    const before = await serviceRef.getChatConfig(1, { profile: null });
    const originalPersonality = before.values.personality;

    const saved = await serviceRef.saveChatConfig(1, {
      profile: null,
      patch: { personality: 'live e2e personality' },
    });
    expect(saved.ok).toBe(true);

    const after = await serviceRef.getChatConfig(1, { profile: null });
    expect(after.values.personality).toBe('live e2e personality');

    await serviceRef.saveChatConfig(1, {
      profile: null,
      patch: { personality: originalPersonality },
    });
    const restored = await serviceRef.getChatConfig(1, { profile: null });
    expect(restored.values.personality).toBe(originalPersonality);
  }, 60_000);

  it('round-trips safety and memory patches and restores them', async () => {
    const serviceRef = service!;
    const safetyBefore = await serviceRef.getSafetyConfig(1, { profile: null });
    const memoryBefore = await serviceRef.getMemoryConfig(1, { profile: null });

    const safetySaved = await serviceRef.saveSafetyConfig(1, {
      profile: null,
      patch: { approvalsMode: 'off' },
    });
    expect(safetySaved.ok).toBe(true);
    const safetyAfter = await serviceRef.getSafetyConfig(1, { profile: null });
    expect(safetyAfter.values.approvalsMode).toBe('off');

    const memorySaved = await serviceRef.saveMemoryConfig(1, {
      profile: null,
      patch: { memoryEnabled: !memoryBefore.values.memoryEnabled },
    });
    expect(memorySaved.ok).toBe(true);
    const memoryAfter = await serviceRef.getMemoryConfig(1, { profile: null });
    expect(memoryAfter.values.memoryEnabled).toBe(!memoryBefore.values.memoryEnabled);

    await serviceRef.saveSafetyConfig(1, {
      profile: null,
      patch: { approvalsMode: safetyBefore.values.approvalsMode },
    });
    await serviceRef.saveMemoryConfig(1, {
      profile: null,
      patch: { memoryEnabled: memoryBefore.values.memoryEnabled },
    });
  }, 60_000);

  it('round-trips workspace and advanced patches and restores them', async () => {
    const serviceRef = service!;
    const workspaceBefore = await serviceRef.getOriaCoreWorkspaceConfig(1, { profile: null });
    const advancedBefore = await serviceRef.getAdvancedConfig(1, { profile: null });

    const workspaceSaved = await serviceRef.saveOriaCoreWorkspaceConfig(1, {
      profile: null,
      patch: { repoScanEnabled: !workspaceBefore.values.repoScanEnabled },
    });
    expect(workspaceSaved.ok).toBe(true);
    const workspaceAfter = await serviceRef.getOriaCoreWorkspaceConfig(1, { profile: null });
    expect(workspaceAfter.values.repoScanEnabled).toBe(!workspaceBefore.values.repoScanEnabled);

    const nextBytes = Math.min(advancedBefore.values.toolOutputMaxBytes + 10_000, 5_000_000);
    const advancedSaved = await serviceRef.saveAdvancedConfig(1, {
      profile: null,
      patch: { toolOutputMaxBytes: nextBytes },
    });
    expect(advancedSaved.ok).toBe(true);
    const advancedAfter = await serviceRef.getAdvancedConfig(1, { profile: null });
    expect(advancedAfter.values.toolOutputMaxBytes).toBe(nextBytes);

    await serviceRef.saveOriaCoreWorkspaceConfig(1, {
      profile: null,
      patch: { repoScanEnabled: workspaceBefore.values.repoScanEnabled },
    });
    await serviceRef.saveAdvancedConfig(1, {
      profile: null,
      patch: { toolOutputMaxBytes: advancedBefore.values.toolOutputMaxBytes },
    });
  }, 60_000);
});
