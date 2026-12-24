// @vitest-environment node
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest';
import {
  RpeComponentManager,
  type ComponentOptions,
} from '../../electron/modules/rpe-workflow/component-manager';
import {
  LEGACY_BUNDLE as BUNDLED,
  BUNDLED as shipped,
  CHANNEL_URL,
  RELEASE_URL,
  hash,
  offers,
  readCatalog,
  releaseURL,
  ComponentFailure,
  type Release,
} from '../../electron/modules/rpe-workflow/component-catalog';
import { retainRpeRuntime } from '../../electron/modules/rpe-workflow/component-activity';

const previousBundle = '90abb4bd58ae626da34706a9ce5f0288bf8ff9bbf6c0509bdc87fb175f332a52';
const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const wheel = Buffer.from('signed fixture wheel');
const candidate: Release = {
  version: '2.4.3',
  size: wheel.length,
  sha256: hash(wheel),
  revision: 'a'.repeat(40),
  track: 'verified',
  notes: 'Release notes',
  host: 'rpe.host/v1',
  base: BUNDLED.sha256,
  database: 'bidirectional-v1',
};
function signed(entries: Release[] = [candidate], sequence = 1) {
  const b = Buffer.from(JSON.stringify({ schema: 1, sequence, entries }));
  return {
    payload: b.toString('base64'),
    signature: sign(null, b, keys.privateKey).toString('base64'),
  };
}
function portable() {
  return { catalog: signed(), sha256: candidate.sha256, wheel: wheel.toString('base64') };
}
let root: string, opts: ComponentOptions, manager: RpeComponentManager;
let index: ReturnType<typeof signed>;
const change = vi.fn(),
  activate = vi.fn(),
  confirm = vi.fn(),
  prepare = vi.fn(),
  snapshot = vi.fn(),
  chooseFile = vi.fn();
const download = vi.fn();
const check = () => manager.dispatch({ type: 'check' });
const install = () => manager.dispatch({ type: 'install', sha256: candidate.sha256 });
const state = () => manager.dispatch({ type: 'state' });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oria-update-'));
  index = signed();
  vi.resetAllMocks();
  confirm.mockResolvedValue(true);
  chooseFile.mockResolvedValue(null);
  prepare.mockResolvedValue('/trusted/python');
  snapshot.mockResolvedValue('ready');
  download.mockImplementation(
    async (url: string, limit: number, progress?: (n: number) => void) => {
      if (url === CHANNEL_URL) return Buffer.from(JSON.stringify(index));
      if (url === RELEASE_URL) return Buffer.from('{"tag_name":"v2.4.3"}');
      expect(url).toBe(releaseURL(candidate));
      expect(limit).toBe(wheel.length);
      progress?.(76);
      return wheel;
    }
  );
  opts = {
    legacyBase: true,
    basePython: '/bundled/python',
    dbPath: join(root, 'host.sqlite'),
    development: false,
    changed: change,
    activate,
    publicKey,
    download,
    prepare,
    snapshot,
    confirm,
    chooseFile,
  };
  manager = new RpeComponentManager(opts);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
describe('RPE component identity and update transaction', () => {
  it('does not adopt an unregistered or corrupt selection with valid legacy settings', async () => {
    await manager.dispatch({ type: 'state' });
    const components = join(root, 'components');
    writeFileSync(join(components, 'ledger-unknown.sqlite'), '');
    for (const entry of [undefined, '{', JSON.stringify({ ledger: { id: 'invalid' } })]) {
      if (entry) writeFileSync(join(components, 'ledger-selection.json'), entry);
      const restarted = new RpeComponentManager(opts);
      expect((await restarted.dispatch({ type: 'state' })).problem).toBe('review-required');
      await expect(restarted.use(async () => true, 'capabilities')).rejects.toThrow();
      expect(activate).not.toHaveBeenCalled();
    }
  });
  it('settles retired runtime removal before restart or rollback returns', async () => {
    await state();
    const components = join(root, 'components');
    const orphan = 'run-df3c6515-c237-45ab-b6bd-71affc630d3d';
    function runtime(dir: string) {
      const pkg = join(dir, 'Lib', 'site-packages', 'fixture');
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, '__init__.py'), '');
    }
    runtime(join(components, orphan));
    runtime(join(components, 'run-unrelated'));
    manager = new RpeComponentManager(opts);
    await state();
    expect(readdirSync(components)).not.toContain(orphan);
    prepare.mockImplementationOnce(async ({ directory }) => {
      runtime(directory);
      return '/trusted/python';
    });
    await check();
    expect((await install()).problem).toBeNull();
    expect(readdirSync(components).filter((n) => n.startsWith('run-'))).toHaveLength(2);
    expect((await manager.dispatch({ type: 'rollback' })).problem).toBeNull();
    expect(readdirSync(components).filter((n) => n.startsWith('run-'))).toEqual(['run-unrelated']);
  });
  it('pins the shipped wheel and validates the actual channel key', () => {
    const file = 'rpe_harness-' + shipped.version + '-py3-none-any.whl';
    expect(
      readdirSync('runtime/rpe-wheels').filter((name) => name.startsWith('rpe_harness-'))
    ).toEqual([file]);
    expect(hash(readFileSync(join('runtime/rpe-wheels', file)))).toBe(shipped.sha256);
    expect(
      readFileSync('runtime/rpe-wheels/requirements.txt', 'utf8')
        .split(/\r?\n/)
        .filter((line) => line.startsWith('rpe-harness=='))
    ).toEqual(['rpe-harness==' + shipped.version + ' --hash=sha256:' + shipped.sha256]);
    const official = JSON.parse(readFileSync('runtime/rpe-wheels/channel.json', 'utf8'));
    const legacy = readCatalog(official);
    expect(legacy.schema).toBe(1);
    expect(legacy.entries.every((item) => item.database === 'bidirectional-v1')).toBe(true);
    expect(CHANNEL_URL).toMatch(/\/master\/runtime\/rpe-wheels\/channel-v3\.json$/);
    const previous = readCatalog(
      JSON.parse(readFileSync('runtime/rpe-wheels/channel-v2.json', 'utf8'))
    );
    expect(previous.sequence).toBeGreaterThan(legacy.sequence);
    for (const track of ['verified', 'upstream'] as const) {
      expect(offers(previous, BUNDLED, track, BUNDLED)).toEqual([]);
    }
    expect(offers(previous, BUNDLED, 'preview', BUNDLED)).toMatchObject([
      { version: '2.5.0rc1', track: 'preview', database: 'isolated-v1', base: BUNDLED.sha256 },
    ]);
    const current = readCatalog(
      JSON.parse(readFileSync('runtime/rpe-wheels/channel-v3.json', 'utf8'))
    );
    expect(current.sequence).toBeGreaterThanOrEqual(previous.sequence);
    if (current.sequence === previous.sequence) expect(current.signed).toEqual(previous.signed);
    for (const track of ['verified', 'upstream', 'preview'] as const)
      expect(offers(current, shipped, track).every((e) => e.base === shipped.sha256)).toBe(true);
    expect(current.entries).toEqual(expect.arrayContaining(previous.entries));
    expect(
      offers(current, BUNDLED, 'verified', BUNDLED).every((e) => !e.version.includes('rc'))
    ).toBe(true);
    expect(() => readCatalog(signed())).toThrow();
  });
  it.each([BUNDLED.version, '2.3.2'])(
    'rejects a same or older build %s and ignores unsigned discovery',
    async (version) => {
      index = signed([{ ...candidate, version }]);
      expect(await check()).toMatchObject({
        upstream: '2.4.3',
        current: BUNDLED,
        available: [],
        notice: false,
      });
      expect((await install()).problem).toBe('incompatible');
      expect(download).toHaveBeenCalledTimes(2);
      expect(activate).not.toHaveBeenCalled();
    }
  );
  it('sorts numerically, isolates experimental channels and rejects mismatched base builds', async () => {
    const variant = (version: string, track: Release['track'], base = BUNDLED.sha256) => ({
      ...candidate,
      version,
      track,
      base,
      sha256: hash(Buffer.from(version)),
    });
    index = signed([
      candidate,
      variant('2.10.0', 'verified'),
      variant('3.0.0rc2', 'preview'),
      variant('2.11.0', 'upstream'),
      variant('9.1.0', 'verified', '0'.repeat(64)),
    ]);
    expect((await check()).available.map((x) => x.version)).toEqual(['2.10.0', '2.4.3']);
    expect(
      (await manager.dispatch({ type: 'channel', channel: 'upstream' })).available[0].version
    ).toBe('2.11.0');
    expect(
      (await manager.dispatch({ type: 'channel', channel: 'preview' })).available[0].version
    ).toBe('3.0.0rc2');
    expect((await manager.dispatch({ type: 'dismiss' })).notice).toBe(false);
    manager = new RpeComponentManager(opts);
    expect(await state()).toMatchObject({ notice: false, channel: 'preview' });
  });
  it('pin survives restart, never downloads automatically and cancellation preserves state', async () => {
    await check();
    await manager.dispatch({ type: 'pin', value: true });
    await manager.dispatch({ type: 'autoCheck', value: false });
    manager = new RpeComponentManager(opts);
    expect(await install()).toMatchObject({
      pinned: true,
      problem: 'pinned',
      notice: false,
      autoCheck: false,
    });
    expect(confirm).not.toHaveBeenCalled();
    await manager.dispatch({ type: 'pin', value: false });
    confirm.mockResolvedValue(false);
    expect((await install()).current).toEqual(BUNDLED);
    expect(download).toHaveBeenCalledTimes(2);
    expect(prepare).not.toHaveBeenCalled();
  });
  it('retains the old desktop feed and enforces the new sequence across restarts', async () => {
    await state();
    const path = join(root, 'components', 'settings.json');
    const legacy = signed([], 2);
    const prefs = () => JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...prefs(), catalog: legacy }));
    manager = new RpeComponentManager(opts);
    index = signed([candidate], 1);
    expect((await check()).problem).toBe('untrusted');
    index = signed([candidate], 3);
    expect((await check()).available).toHaveLength(1);
    expect(prefs().catalog).toEqual(legacy);
    await manager.dispatch({ type: 'pin', value: true });
    manager = new RpeComponentManager(opts);
    expect(await state()).toMatchObject({ pinned: true, available: [{ version: '2.4.3' }] });
    expect((await install()).problem).toBe('pinned');
    index = legacy;
    expect((await check()).problem).toBe('untrusted');
    expect(prefs().catalog).toEqual(legacy);
    expect(activate).not.toHaveBeenCalled();
  });
  it('keeps an offline import out of legacy settings and rejects stale imports', async () => {
    await state();
    const file = join(root, 'upgrade.oria-rpe');
    chooseFile.mockResolvedValue(file);
    writeFileSync(file, JSON.stringify({ ...portable(), catalog: signed([candidate], 4) }));
    expect((await manager.dispatch({ type: 'import' })).current.version).toBe('2.4.3');
    const prefs = JSON.parse(readFileSync(join(root, 'components', 'settings.json'), 'utf8'));
    expect(prefs.catalog).toBeNull();
    await manager.dispatch({ type: 'restore' });
    manager = new RpeComponentManager(opts);
    writeFileSync(file, JSON.stringify(portable()));
    expect((await manager.dispatch({ type: 'import' })).problem).toBe('untrusted');
    expect((await state()).current).toEqual(BUNDLED);
  });
  it('blocks catalog replay on cache damage without changing a verified active runtime', async () => {
    await check();
    await install();
    writeFileSync(join(root, 'components', 'catalog-v3.json'), '{}');
    manager = new RpeComponentManager(opts);
    expect(await state()).toMatchObject({
      current: { version: '2.4.3' },
      available: [],
      problem: 'untrusted',
    });
    expect((await check()).problem).toBe('untrusted');
    expect((await manager.dispatch({ type: 'restore' })).current).toEqual(BUNDLED);
  });
  it('rejects a changed catalog, replays and a changed wheel before execution', async () => {
    index = signed([candidate], 2);
    await check();
    index = signed([], 1);
    expect((await check()).problem).toBe('untrusted');
    index = signed([], 2);
    expect((await check()).problem).toBe('untrusted');
    index = { ...signed([candidate], 3), signature: signed().signature };
    expect((await check()).problem).toBe('untrusted');
    download.mockResolvedValue(Buffer.from('tampered'));
    expect((await install()).problem).toBe('untrusted');
    expect(prepare).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
  });
  it('keeps a verified list and the current build offline', async () => {
    await check();
    download.mockRejectedValue(new ComponentFailure('offline'));
    expect(await check()).toMatchObject({
      available: [{ version: '2.4.3' }],
      current: BUNDLED,
      problem: 'offline',
    });
    expect((await install()).problem).toBe('offline');
  });
  it('activates and restores atomically, rechecks cached bytes on restart and offline rollback', async () => {
    await check();
    const result = await install();
    expect(result).toMatchObject({
      current: { version: '2.4.3' },
      previous: BUNDLED,
      notice: false,
      phase: 'idle',
      problem: null,
    });
    expect(change).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'downloading', percent: 76 })
    );
    expect(activate).toHaveBeenCalledWith('/trusted/python');
    expect(snapshot).toHaveBeenCalledOnce();
    manager = new RpeComponentManager(opts);
    await manager.use(async () => expect(activate).toHaveBeenCalledTimes(2));
    await manager.dispatch({ type: 'restore' });
    expect((await state()).current).toEqual(BUNDLED);
    expect(activate).toHaveBeenLastCalledWith('/bundled/python');
    expect((await manager.dispatch({ type: 'rollback' })).current.version).toBe('2.4.3');
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(download).toHaveBeenCalledTimes(3);
  });
  it('skips a corrupted installation on next start without ever running its interpreter', async () => {
    await check();
    await install();
    activate.mockClear();
    prepare.mockClear();
    writeFileSync(join(root, 'components', candidate.sha256 + '.oria-rpe'), '{}');
    manager = new RpeComponentManager(opts);
    expect(await state()).toMatchObject({ current: BUNDLED, problem: 'recovered' });
    expect(activate).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it('rejects failed preflight and activation without persisting the candidate', async () => {
    await check();
    prepare.mockRejectedValueOnce(new Error('import'));
    expect((await install()).problem).toBe('failed');
    activate.mockImplementationOnce(() => {
      throw new Error('launch');
    });
    expect((await install()).problem).toBe('failed');
    manager = new RpeComponentManager(opts);
    expect((await state()).current).toEqual(BUNDLED);
  });
  it('vetoes active turns, pending approvals, and work arriving during the SQLite snapshot', async () => {
    await check();
    const release = retainRpeRuntime();
    try {
      expect((await install()).problem).toBe('busy');
    } finally {
      release();
    }
    expect(prepare).not.toHaveBeenCalled();
    snapshot.mockResolvedValueOnce('busy');
    expect((await install()).problem).toBe('busy');
    snapshot.mockImplementationOnce(async () => {
      await manager.use(async () => true);
      return 'ready';
    });
    expect((await install()).problem).toBe('busy');
    expect(activate).not.toHaveBeenCalled();
  });
  it('allows only a signed portable update via native picker and tolerates cancellation', async () => {
    expect((await manager.dispatch({ type: 'import' })).current).toEqual(BUNDLED);
    const file = join(root, 'offline.oria-rpe');
    chooseFile.mockResolvedValue(file);
    writeFileSync(file, JSON.stringify({ ...portable(), url: 'bad' }));
    expect((await manager.dispatch({ type: 'import' })).problem).toBe('untrusted');
    writeFileSync(file, JSON.stringify(portable()));
    expect((await manager.dispatch({ type: 'import' })).current.version).toBe('2.4.3');
    expect(download).not.toHaveBeenCalled();
  });
  it('cannot overlap installation and another window changing settings', async () => {
    await check();
    await Promise.all([install(), install(), manager.dispatch({ type: 'pin', value: true })]);
    expect(activate).toHaveBeenCalledOnce();
    expect((await state()).pinned).toBe(false);
  });
  it('keeps local development overrides untouched and offline', async () => {
    manager = new RpeComponentManager({ ...opts, development: true });
    expect((await check()).problem).toBe('development');
    expect(download).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
  });

  it('limits background checks even across offline restarts and respects the user switch', async () => {
    download.mockRejectedValue(new ComponentFailure('offline'));
    await manager.dispatch({ type: 'daily' });
    manager = new RpeComponentManager(opts);
    await manager.dispatch({ type: 'daily' });
    expect(download).toHaveBeenCalledTimes(2);
    await check();
    expect(download).toHaveBeenCalledTimes(4);
    await manager.dispatch({ type: 'autoCheck', value: false });
    manager = new RpeComponentManager(opts);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2 * 86400000);
    try {
      await manager.dispatch({ type: 'daily' });
      expect(download).toHaveBeenCalledTimes(4);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('records the bundled build before first use so same-build restarts keep approvals', async () => {
    await state();
    writeFileSync(opts.dbPath, 'pending fixture');
    manager = new RpeComponentManager(opts);
    snapshot.mockResolvedValue('busy');
    await expect(manager.use(async () => 'ok', 'confirm')).resolves.toBe('ok');
    expect(snapshot).not.toHaveBeenCalled();
    const prefs = JSON.parse(readFileSync(join(root, 'components', 'settings.json'), 'utf8'));
    expect(prefs.active).toBe(BUNDLED.sha256);
  });
  it.each(['missing', '2.3.2'])(
    'guards existing approvals when upgrading from %s settings',
    async (source) => {
      await manager.dispatch({ type: 'pin', value: true });
      await manager.dispatch({ type: 'autoCheck', value: false });
      await manager.dispatch({ type: 'channel', channel: 'preview' });
      const file = join(root, 'components', 'settings.json');
      const prefs = JSON.parse(readFileSync(file, 'utf8'));
      if (source === 'missing') rmSync(file);
      else writeFileSync(file, JSON.stringify({ ...prefs, active: previousBundle }));
      writeFileSync(opts.dbPath, 'pending fixture');
      snapshot.mockResolvedValue('busy');
      manager = new RpeComponentManager(opts);
      expect(await state()).toMatchObject({
        current: BUNDLED,
        problem: 'review-required',
        previous: null,
      });
      expect(prepare).not.toHaveBeenCalled();
      const run = vi.fn().mockResolvedValue('ok');
      for (const command of ['start', 'confirm', 'execute', 'handoff', 'mcp'])
        await expect(manager.use(run, command)).rejects.toThrow('review-required');
      expect(run).not.toHaveBeenCalled();
      manager = new RpeComponentManager(opts);
      await expect(manager.use(run, 'execute')).rejects.toThrow('review-required');
      await expect(manager.use(run, 'show')).resolves.toBe('ok');
      snapshot.mockResolvedValue('ready');
      await expect(manager.use(run, 'cancel')).resolves.toBe('ok');
      await expect(manager.use(run, 'start')).resolves.toBe('ok');
      expect((await state()).problem).toBeNull();
      if (source !== 'missing')
        expect(await state()).toMatchObject({ pinned: true, autoCheck: false, channel: 'preview' });
    }
  );
  it('recognizes a replaced built-in wheel without reporting corrupt cache', async () => {
    await manager.dispatch({ type: 'pin', value: true });
    const file = join(root, 'components', 'settings.json');
    const prefs = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...prefs, active: previousBundle }));
    manager = new RpeComponentManager(opts);
    expect(await state()).toMatchObject({ current: BUNDLED, problem: null, pinned: true });
  });

  it('keeps old approvals blocked across fallback and restart until the ledger settles', async () => {
    await check();
    await install();
    writeFileSync(opts.dbPath, 'pending fixture');
    writeFileSync(join(root, 'components', candidate.sha256 + '.oria-rpe'), '{}');
    snapshot.mockResolvedValue('busy');
    manager = new RpeComponentManager(opts);
    expect((await state()).problem).toBe('review-required');
    const command = vi.fn().mockResolvedValue('done');
    await expect(manager.use(command, 'execute')).rejects.toThrow('review-required');
    manager = new RpeComponentManager(opts);
    await expect(manager.use(command, 'confirm')).rejects.toThrow('review-required');
    await expect(manager.use(command)).rejects.toThrow('review-required');
    expect(command).not.toHaveBeenCalled();
    snapshot.mockResolvedValue('ready');
    await expect(manager.use(command, 'cancel')).resolves.toBe('done');
    await expect(manager.use(command, 'start')).resolves.toBe('done');
    expect((await state()).problem).toBeNull();
  });
});
