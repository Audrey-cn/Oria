import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { RpeBuild, RpeComponentAction, RpeComponentState } from '../../shared/rpe-workflow';
import { idleRpeEpoch, retainRpeRuntime } from './component-activity';
import {
  BUNDLED,
  LEGACY_BUNDLE,
  CHANNEL_URL,
  ComponentFailure,
  MAX_WHEEL,
  RELEASE_URL,
  channel,
  downloadComponent,
  envelope,
  offers,
  readCatalog,
  releaseURL,
  sha,
  verifyWheel,
  version,
  type Release,
} from './component-catalog';
import {
  prepareRpeComponent,
  snapshotRpeDatabase,
  prepareLedger,
  checkGeneration,
} from './component-sandbox';

// The previous Oria bundle was built locally and has no signed cache entry.
const bundled232 = '90abb4bd58ae626da34706a9ce5f0288bf8ff9bbf6c0509bdc87fb175f332a52';

import { ledgerRef, migrateBundle } from './bundle-ledger';
// Beta.12 rewrites settings.json when it encounters fields it doesn't know.
// Keep an independent record of the last *explicit* switch, including rollback.
const ancestry = z.strictObject({ child: ledgerRef, parent: ledgerRef });
const selection = z.strictObject({ ledger: ledgerRef.nullable() });

const preferences = z.strictObject({
  channel,
  pinned: z.boolean(),
  autoCheck: z.boolean(),
  active: sha,
  ledger: ledgerRef.optional(),
  previous: sha.nullable(),
  dismissed: sha.nullable(),
  attemptedAt: z.number().int().nonnegative().default(0),
  recoveryHold: z.boolean().default(false),
  legacyOperations: z.array(z.string().regex(/^[0-9a-f]{32}$/)).optional(),
  checkedAt: z.number().int().nonnegative().nullable(),
  upstream: version.nullable(),
  catalog: envelope.nullable(),
});
type Preferences = z.infer<typeof preferences>;
const defaults: Preferences = {
  channel: 'verified',
  pinned: false,
  autoCheck: true,
  active: BUNDLED.sha256,
  previous: null,
  dismissed: null,
  checkedAt: null,
  attemptedAt: 0,
  recoveryHold: false,
  upstream: null,
  catalog: null,
};
const portable = z.strictObject({
  catalog: envelope,
  sha256: sha,
  wheel: z
    .string()
    .min(1)
    .max(Math.ceil(MAX_WHEEL / 3) * 4),
});
export interface ComponentOptions {
  basePython: string;
  legacyBase?: boolean;
  dbPath: string;
  development: boolean;
  changed: (state: RpeComponentState) => void;
  activate: (python: string, ledger?: string) => void;
  confirm: (target: RpeBuild, change?: 'upgrade' | 'restore' | 'resume') => Promise<boolean>;
  chooseFile: () => Promise<string | null>;
  publicKey?: string;
  download?: typeof downloadComponent;
  prepare?: typeof prepareRpeComponent;
  snapshot?: typeof snapshotRpeDatabase;
}

// Settle each retirement before another manager can enumerate the same tree.
// A locked obsolete runtime is never reused. Startup can retry it later.
async function retireRuntime(directory: string) {
  await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}
function atomicWrite(file: string, data: unknown) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(data), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
function readFile(file: string, limit: number) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > limit) throw new ComponentFailure('untrusted');
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    throw new ComponentFailure('untrusted');
  }
}
function projection(value: RpeBuild): RpeBuild {
  const { version, revision, sha256, track, notes } = value;
  return { version, revision, sha256, track, notes };
}
function problemOf(error: unknown) {
  return error instanceof ComponentFailure
    ? error.problem
    : error instanceof z.ZodError
      ? 'untrusted'
      : 'failed';
}

export class RpeComponentManager {
  private root: string;
  private prefsFile: string;
  private prefs = { ...defaults };
  private readonly bundle: RpeBuild;
  private active: RpeBuild;
  private previous: RpeBuild | null = null;
  private phase: RpeComponentState['phase'] = 'idle';
  private percent: number | null = null;
  private problem: RpeComponentState['problem'] = null;
  private download: typeof downloadComponent;
  private generation: string | null = null;
  private ready: Promise<void>;
  private mutating = false;
  private candidates: Release[] = [];
  constructor(private readonly opts: ComponentOptions) {
    this.bundle = opts.legacyBase ? LEGACY_BUNDLE : BUNDLED;
    this.active = this.bundle;
    this.prefs.active = this.bundle.sha256;
    const previousDb = opts.dbPath;
    if (!opts.legacyBase && !opts.development)
      this.opts = {
        ...opts,
        dbPath: path.join(path.dirname(previousDb), 'desktop-v1', 'host.sqlite'),
      };
    this.root = path.join(path.dirname(this.opts.dbPath), 'components');
    this.prefsFile = path.join(this.root, 'settings.json');
    this.download = opts.download ?? downloadComponent;
    this.ready = opts.development
      ? Promise.resolve()
      : opts.legacyBase
        ? this.initialize()
        : this.initializeDesktop(previousDb);
  }

  async indexReady() {
    await this.ready;
    return !this.unavailable;
  }

  private async initializeDesktop(previousDb: string) {
    try {
      await migrateBundle({
        previousDb,
        dbPath: this.opts.dbPath,
        python: this.opts.basePython,
        parse: (data) => preferences.parse(data),
        validateCache: (id) => {
          const cache = path.join(
            path.dirname(previousDb),
            'components',
            sha.parse(id) + '.oria-rpe'
          );
          const { build } = this.unpack(cache, LEGACY_BUNDLE);
          if (
            build.sha256 !== id ||
            build.database !== 'isolated-v1' ||
            (build.version !== '2.5.0rc1' && build.sha256 !== BUNDLED.sha256)
          )
            throw new ComponentFailure('incompatible');
        },
        savePreferences: (old) => ({
          ...defaults,
          channel: old?.channel ?? defaults.channel,
          pinned: old?.pinned ?? false,
          autoCheck: old?.autoCheck ?? true,
        }),
        confirmResume: () => this.opts.confirm(BUNDLED, 'resume'),
      });
      this.opts.activate(this.opts.basePython, this.opts.dbPath);
      await this.initialize();
    } catch {
      this.unavailable = true;
      this.problem = 'review-required';
    }
  }
  private loadCatalog(signed: unknown) {
    return readCatalog(signed, this.opts.publicKey);
  }
  private save(patch: Partial<Preferences>) {
    const next = preferences.parse({ ...this.prefs, ...patch });
    if (Buffer.byteLength(JSON.stringify(next)) > 512 * 1024) throw new ComponentFailure('failed');
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (next.ledger?.id !== this.prefs.ledger?.id) {
      // A torn pair must require review on startup, never infer a database by timestamp.
      atomicWrite(this.selectionFile, { ledger: next.ledger ?? null });
      try {
        atomicWrite(this.prefsFile, next);
      } catch (error) {
        atomicWrite(this.selectionFile, { ledger: this.prefs.ledger ?? null });
        throw error;
      }
    } else atomicWrite(this.prefsFile, next);
    this.prefs = next;
  }
  private cacheFile(digest: string) {
    return path.join(this.root, sha.parse(digest) + '.oria-rpe');
  }
  private unpack(file: string, base = this.bundle) {
    const data = portable.parse(readFile(file, 24 * 1024 * 1024));
    const index = this.loadCatalog(data.catalog);
    const build = index.entries.find(
      (item) => item.sha256 === data.sha256 && item.base === base.sha256
    );
    if (!build || !offers(index, base, 'preview', base).includes(build))
      throw new ComponentFailure('incompatible');
    const bytes = Buffer.from(data.wheel, 'base64');
    verifyWheel(build, bytes);
    return { data, index, build, bytes };
  }
  private cached(digest: string) {
    const parsed = this.unpack(this.cacheFile(digest));
    if (parsed.build.sha256 !== digest) throw new ComponentFailure('untrusted');
    return parsed;
  }
  private async stage(build: Release, bytes: Buffer) {
    mkdirSync(this.root, { mode: 0o700, recursive: true });
    const directory = path.join(this.root, 'run-' + randomUUID());
    const python = await (this.opts.prepare ?? prepareRpeComponent)({
      basePython: this.opts.basePython,
      directory,
      wheel: bytes,
      isolated: build.database === 'isolated-v1',
      version: build.version,
      sha256: build.sha256,
    });
    return { python, directory };
  }
  private get selectionFile() {
    return path.join(this.root, 'ledger-selection.json');
  }
  private async reconcileSelection(hasGeneration: () => Promise<boolean>) {
    const marker = lstatSync(this.selectionFile, { throwIfNoEntry: false });
    if (!marker) {
      if (!this.prefs.ledger && (await hasGeneration()))
        throw new ComponentFailure('review-required');
      return;
    }
    if (!marker.isFile()) throw new ComponentFailure('review-required');
    const { ledger } = selection.parse(readFile(this.selectionFile, 1024));
    const existing = this.prefs.ledger;
    if (existing || !ledger) {
      if (
        existing?.id !== ledger?.id ||
        existing?.build !== ledger?.build ||
        existing?.basePresent !== ledger?.basePresent
      )
        throw new ComponentFailure('review-required');
      return;
    }
    if (this.prefs.active !== this.bundle.sha256 || this.prefs.pinned)
      throw new ComponentFailure('review-required');
    const { build } = this.cached(ledger.build);
    if (build.database !== 'isolated-v1' || !lstatSync(this.ledgerPath(ledger.id)).isFile())
      throw new ComponentFailure('review-required');
    // Keep the original timeline untouched. No old approvals or operations transfer.
    this.prefs = {
      ...this.prefs,
      active: ledger.build,
      ledger,
      previous: this.bundle.sha256,
      channel: 'preview',
      recoveryHold: false,
      legacyOperations: undefined,
    };
    this.resumeRequired = true;
  }
  private resumeRequired = false;
  private ledgerPath(id: string) {
    return path.join(this.root, 'ledger-' + id + '.sqlite');
  }
  // Keep the existing settings and selection formats readable by older desktops.
  // Each new ledger has exactly one source. Never select a generation by mtime.
  private parentOf(child: z.infer<typeof ledgerRef>, expectedBuild: string) {
    const link = this.ledgerPath(child.id) + '.parent.json';
    try {
      if (!lstatSync(link).isFile()) throw new ComponentFailure('review-required');
      const pair = ancestry.parse(readFile(link, 1024));
      if (
        pair.child.id === child.id &&
        pair.child.build === child.build &&
        pair.child.basePresent === child.basePresent &&
        pair.parent.basePresent === child.basePresent &&
        pair.parent.build === expectedBuild &&
        pair.parent.id !== child.id
      )
        return pair.parent;
    } catch {
      // An interrupted or missing link requires review, never a guessed fallback.
    }
    throw new ComponentFailure('review-required');
  }
  private unavailable = false;
  private adoptBundle() {
    const recoveryHold = existsSync(this.opts.dbPath);
    this.save({
      active: this.bundle.sha256,
      previous: null,
      recoveryHold,
      // Opt in only for a bundle upgrade, never for an untrusted cache fallback.
      legacyOperations: recoveryHold && !this.prefs.recoveryHold ? [] : undefined,
    });
  }
  private async initialize() {
    const hasGeneration = async () => {
      try {
        return (await readdir(this.root)).some((name) => /^ledger-.+\.sqlite$/.test(name));
      } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ENOENT';
      }
    };
    let parsed = false;
    let checkingPair = false;
    try {
      checkingPair = !!lstatSync(this.selectionFile, { throwIfNoEntry: false });
      if (!existsSync(this.prefsFile)) {
        if (checkingPair) throw new ComponentFailure('review-required');
        if (await hasGeneration()) throw new ComponentFailure('review-required');
        // Record the build before first use. A pre-existing ledger has unknown provenance.
        this.adoptBundle();
        return;
      }
      this.prefs = preferences.parse(readFile(this.prefsFile, 512 * 1024));
      checkingPair = true;
      await this.reconcileSelection(hasGeneration);
      checkingPair = false;
      parsed = true;
      if (this.prefs.catalog) this.loadCatalog(this.prefs.catalog);
      if (
        this.prefs.ledger &&
        (this.prefs.ledger.build !== this.prefs.active ||
          [this.bundle.sha256, bundled232].includes(this.prefs.active))
      )
        throw new ComponentFailure('incompatible');
      if (this.prefs.active === bundled232) {
        this.adoptBundle();
        return;
      }
      if (this.prefs.previous) {
        try {
          if (this.prefs.previous === this.bundle.sha256) this.previous = this.bundle;
          else {
            const { build } = this.cached(this.prefs.previous);
            // An older desktop may remember an isolated build after returning to
            // the base. A fresh upgrade is available through install, not rollback.
            if (this.prefs.ledger || build.database !== 'isolated-v1') this.previous = build;
          }
        } catch {
          this.previous = null;
        }
      }
      if (this.prefs.active !== this.bundle.sha256) {
        this.phase = 'testing';
        const { build, bytes } = this.cached(this.prefs.active);
        const next = await this.stage(build, bytes);
        const ledger = this.prefs.ledger;
        if (Boolean(ledger) !== (build.database === 'isolated-v1'))
          throw new ComponentFailure('incompatible');
        if (ledger) {
          const file = this.ledgerPath(ledger.id);
          await checkGeneration(next.python, file);
          if (this.resumeRequired) {
            if (!(await this.opts.confirm(projection(build), 'resume')))
              throw new ComponentFailure('review-required');
            await checkGeneration(next.python, file);
            this.save({});
          } else if (!existsSync(this.selectionFile)) {
            atomicWrite(this.selectionFile, { ledger });
          }
          this.opts.activate(next.python, file);
        } else this.opts.activate(next.python);
        this.active = build;
        this.generation = next.directory;
      }
    } catch {
      if (checkingPair || this.prefs.ledger || (!parsed && (await hasGeneration()))) {
        // Do not silently reopen the older timeline on a cache or ledger fault.
        this.unavailable = true;
        this.problem = 'review-required';
        return;
      }
      this.problem = 'recovered';
      this.previous = null;
      // Never launch a cached interpreter from settings. Recover from signed bytes only.
      if (this.prefs.previous && this.prefs.previous !== this.bundle.sha256) {
        try {
          const { build, bytes } = this.cached(this.prefs.previous);
          if (build.database === 'isolated-v1') throw new ComponentFailure('incompatible');
          const next = await this.stage(build, bytes);
          this.opts.activate(next.python);
          this.active = build;
          this.generation = next.directory;
        } catch {
          /* Original packaged interpreter is still active. */
        }
      }
      let catalog = this.prefs.catalog;
      try {
        if (catalog) this.loadCatalog(catalog);
      } catch {
        catalog = null;
      }
      try {
        this.save({
          active: this.active.sha256,
          previous: null,
          catalog,
          legacyOperations: undefined,
          recoveryHold: existsSync(this.opts.dbPath),
        });
      } catch {
        this.prefs = { ...defaults, autoCheck: false, recoveryHold: true };
      }
    } finally {
      this.phase = 'idle';
      // Only this manager creates run-UUID folders, never reuse their executables on restart.
      const files = await readdir(this.root).catch(() => []);
      for (const name of files)
        if (/^run-[a-f0-9-]{36}$/.test(name) && path.join(this.root, name) !== this.generation)
          await retireRuntime(path.join(this.root, name));
      if (!this.unavailable) {
        this.readUpdateFeed();
        this.refresh();
      }
    }
  }
  // Beta.13 owns settings.catalog and checks its sequence against channel-v2.
  // Keep the shared selection readable, but never write a v3 offer into that slot.
  private feed: Preferences['catalog'] = null;
  private feedDamaged = false;
  private get feedFile() {
    return path.join(this.root, 'catalog-v3.json');
  }
  private readUpdateFeed() {
    try {
      const legacy = this.prefs.catalog && this.loadCatalog(this.prefs.catalog);
      const file = lstatSync(this.feedFile, { throwIfNoEntry: false });
      if (!file) {
        this.feed = legacy?.signed ?? null;
        return;
      }
      if (!file.isFile()) throw new ComponentFailure('untrusted');
      const stored = this.loadCatalog(readFile(this.feedFile, 512 * 1024));
      if (
        legacy &&
        legacy.sequence === stored.sequence &&
        legacy.signed.payload !== stored.signed.payload
      )
        throw new ComponentFailure('untrusted');
      this.feed = legacy && legacy.sequence > stored.sequence ? legacy.signed : stored.signed;
    } catch {
      // A damaged high-water mark cannot authorize replay. The separate signed
      // runtime and its paired database must remain usable, including restore.
      this.feedDamaged = true;
      this.problem = 'untrusted';
    }
  }
  private rememberFeed(signed: NonNullable<Preferences['catalog']>) {
    atomicWrite(this.feedFile, signed);
    this.feed = signed;
    this.refresh();
  }
  private refresh() {
    this.candidates = this.feed
      ? offers(this.loadCatalog(this.feed), this.active, this.prefs.channel, this.bundle)
      : [];
  }
  private verifyingRecovery?: Promise<void>;
  private async verifyRecovery() {
    const backupPath = path.join(this.root, 'recovery-' + randomUUID() + '.sqlite');
    try {
      let pending: string[] | undefined;
      const result = await (this.opts.snapshot ?? snapshotRpeDatabase)({
        basePython: this.opts.basePython,
        dbPath: this.opts.dbPath,
        isolated: !this.opts.legacyBase,
        backupPath,
        onPending: this.prefs.legacyOperations
          ? (ids) => {
              pending = ids;
            }
          : undefined,
      });
      if (result !== 'busy' || pending) {
        // On a later cancellation, never classify proposals from the new build as old.
        const remaining = new Set(pending);
        const legacy = this.prefs.recoveryHold
          ? pending
          : this.prefs.legacyOperations?.filter((id) => remaining.has(id));
        this.save({ recoveryHold: false, legacyOperations: legacy?.length ? legacy : undefined });
        this.emit(this.phase, this.percent);
      }
    } catch {
      // Unknown ledgers stay read-only. Cancellation and reconciliation are still allowed.
    } finally {
      await rm(backupPath, { force: true }).catch(() => {});
    }
  }
  private recheck() {
    this.verifyingRecovery ??= this.verifyRecovery().finally(() => {
      this.verifyingRecovery = undefined;
    });
    return this.verifyingRecovery;
  }
  async use<T>(work: () => Promise<T>, command = 'mcp', operationId?: string) {
    const end = retainRpeRuntime();
    try {
      await this.ready;
      if (
        this.unavailable ||
        (this.prefs.ledger &&
          !lstatSync(this.ledgerPath(this.prefs.ledger.id), { throwIfNoEntry: false })?.isFile())
      )
        throw new ComponentFailure('review-required');
      if (this.prefs.recoveryHold && !['show', 'reconcile', 'cancel'].includes(command)) {
        await this.recheck();
        if (this.prefs.recoveryHold && command !== 'capabilities')
          throw new ComponentFailure('review-required');
      }
      const legacy = this.prefs.legacyOperations;
      if (
        legacy?.length &&
        ['confirm', 'execute', 'handoff'].includes(command) &&
        (!operationId || legacy.includes(operationId))
      )
        throw new ComponentFailure('review-required');
      const result = await work();
      if (
        (this.prefs.recoveryHold || (operationId && legacy?.includes(operationId))) &&
        (command === 'cancel' || command === 'reconcile')
      )
        await this.recheck();
      return result;
    } finally {
      end();
    }
  }
  private view(): RpeComponentState {
    const { pinned, autoCheck, channel, checkedAt, upstream, dismissed } = this.prefs;
    return {
      current: projection(this.active),
      previous: this.previous ? projection(this.previous) : null,
      available: this.candidates.map(projection),
      pinned,
      autoCheck,
      channel,
      checkedAt,
      upstream,
      notice: !pinned && !!this.candidates.length && dismissed !== this.candidates[0].sha256,
      phase: this.phase,
      percent: this.percent,
      problem: this.opts.development
        ? 'development'
        : this.prefs.recoveryHold
          ? 'review-required'
          : this.problem,
    };
  }
  private emit(phase: RpeComponentState['phase'], percent: number | null = null) {
    this.phase = phase;
    this.percent = percent;
    this.opts.changed(this.view());
  }
  private acceptIndex(index: ReturnType<typeof readCatalog>) {
    if (this.feedDamaged) throw new ComponentFailure('untrusted');
    if (!this.feed) return;
    const current = this.loadCatalog(this.feed);
    if (
      index.sequence < current.sequence ||
      (index.sequence === current.sequence && index.signed.payload !== current.signed.payload)
    )
      throw new ComponentFailure('untrusted');
  }
  private async check() {
    this.save({ attemptedAt: Date.now() });
    this.emit('checking');
    const [signed, upstream] = await Promise.allSettled([
      this.download(CHANNEL_URL, 300 * 1024),
      this.download(RELEASE_URL, 512 * 1024),
    ]);
    let latest = this.prefs.upstream;
    if (upstream.status === 'fulfilled') {
      try {
        const raw = JSON.parse(upstream.value.toString());
        if (
          !raw.draft &&
          !raw.prerelease &&
          typeof raw.tag_name === 'string' &&
          raw.tag_name.startsWith('v')
        )
          latest = version.parse(raw.tag_name.slice(1));
      } catch {
        /* Unsigned discovery is informational only. */
      }
    }
    if (signed.status === 'rejected') {
      if (latest !== this.prefs.upstream) this.save({ upstream: latest });
      throw signed.reason;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(signed.value.toString());
    } catch {
      throw new ComponentFailure('untrusted');
    }
    const index = this.loadCatalog(raw);
    this.acceptIndex(index);
    this.rememberFeed(index.signed);
    this.save({ checkedAt: Date.now(), upstream: latest });
  }
  private async switchBuild(action: RpeComponentAction) {
    if (this.prefs.pinned) throw new ComponentFailure('pinned');
    let target: Release | undefined;
    let signed = this.feed;
    let bytes: Buffer | undefined;
    let imported = false;
    if (action.type === 'import') {
      const file = await this.opts.chooseFile();
      if (!file) return;
      const importedFile = this.unpack(file);
      this.acceptIndex(importedFile.index);
      if (
        !offers(importedFile.index, this.active, this.prefs.channel, this.bundle).includes(
          importedFile.build
        )
      )
        throw new ComponentFailure('incompatible');
      target = importedFile.build;
      bytes = importedFile.bytes;
      signed = importedFile.index.signed;
      imported = true;
    } else if (action.type === 'install') {
      target = this.candidates.find((entry) => entry.sha256 === action.sha256);
      if (!target || !signed) throw new ComponentFailure('incompatible');
    } else if (action.type === 'rollback') {
      if (!this.previous) throw new ComponentFailure('incompatible');
      if (this.previous.track !== 'bundled') {
        const prev = this.cached(this.previous.sha256);
        target = prev.build;
        bytes = prev.bytes;
        signed = prev.index.signed;
      }
    } else if (action.type !== 'restore') {
      throw new ComponentFailure('incompatible');
    }
    const build = target ?? this.bundle;
    const isolated = target?.database === 'isolated-v1';
    const currentLedger = this.prefs.ledger;
    const returning = currentLedger && isolated && action.type === 'rollback';
    const change = returning
      ? 'restore'
      : isolated
        ? 'upgrade'
        : currentLedger
          ? 'restore'
          : undefined;
    if (
      build.sha256 === this.active.sha256 ||
      !(await (change
        ? this.opts.confirm(projection(build), change)
        : this.opts.confirm(projection(build))))
    )
      return;
    if (idleRpeEpoch() === null) throw new ComponentFailure('busy');
    let python = this.opts.basePython;
    let staged: string | null = null;
    try {
      if (target) {
        if (!bytes) {
          this.emit('downloading', 0);
          bytes = await this.download(releaseURL(target), target.size, (n) => {
            if (n !== this.percent) this.emit('downloading', n);
          });
        }
        verifyWheel(target, bytes);
        this.emit('testing');
        const next = await this.stage(target, bytes);
        python = next.python;
        staged = next.directory;
        atomicWrite(this.cacheFile(target.sha256), {
          catalog: signed,
          wheel: bytes.toString('base64'),
          sha256: target.sha256,
        });
      }
      this.emit('switching');
      const before = idleRpeEpoch();
      if (before === null) throw new ComponentFailure('busy');
      const backupPath = path.join(this.root, 'backup-' + randomUUID() + '.sqlite');
      const result = await (this.opts.snapshot ?? snapshotRpeDatabase)({
        basePython: this.opts.basePython,
        dbPath: currentLedger ? this.ledgerPath(currentLedger.id) : this.opts.dbPath,
        isolated: !this.opts.legacyBase || Boolean(currentLedger),
        backupPath,
      });
      if ((currentLedger && result === 'empty') || result === 'busy' || idleRpeEpoch() !== before) {
        rmSync(backupPath, { force: true });
        throw new ComponentFailure('busy');
      }
      let ledger: Preferences['ledger'];
      if (returning) {
        ledger = this.parentOf(currentLedger, build.sha256);
        const dbPath = this.ledgerPath(ledger.id);
        await checkGeneration(python, dbPath);
        const parentState = await snapshotRpeDatabase({
          basePython: this.opts.basePython,
          isolated: true,
          dbPath,
          backupPath: path.join(this.root, 'rollback-' + randomUUID() + '.sqlite'),
        });
        if (parentState !== 'ready') throw new ComponentFailure('busy');
      } else if (isolated) {
        // A preview can contain work even if the original bundled database never existed.
        ledger = {
          id: randomUUID(),
          basePresent: currentLedger?.basePresent ?? result === 'ready',
          build: build.sha256,
        };
        const file = this.ledgerPath(ledger.id);
        await prepareLedger(
          python,
          result === 'ready' ? backupPath : null,
          file,
          !this.opts.legacyBase || currentLedger ? 1 : 0
        );
        if (currentLedger)
          atomicWrite(file + '.parent.json', { child: ledger, parent: currentLedger });
      } else if (currentLedger) {
        // Resume the original path. Never restore an older snapshot over later work.
        const base = await snapshotRpeDatabase({
          basePython: this.opts.basePython,
          dbPath: this.opts.dbPath,
          isolated: !this.opts.legacyBase,
          backupPath: path.join(this.root, 'rollback-' + randomUUID() + '.sqlite'),
        });
        if (base !== (currentLedger.basePresent ? 'ready' : 'empty'))
          throw new ComponentFailure('busy');
      }
      if (idleRpeEpoch() !== before) throw new ComponentFailure('busy');
      // No await between the idle check, durable commit and both transports changing.
      const previous = returning ? this.bundle : currentLedger && !isolated ? null : this.active;
      // Advance the replay floor even if runtime activation later fails.
      if (imported && signed) this.rememberFeed(signed);
      const original = this.prefs;
      this.save({
        active: build.sha256,
        ledger,
        recoveryHold: false,
        legacyOperations: undefined,
        previous: previous?.sha256 ?? null,
        dismissed: null,
      });
      try {
        if (ledger) this.opts.activate(python, this.ledgerPath(ledger.id));
        else if (this.opts.legacyBase) this.opts.activate(python);
        else this.opts.activate(python, this.opts.dbPath);
      } catch (error) {
        this.save({ ...original, ledger: original.ledger });
        throw error;
      }
      const old = this.generation;
      this.generation = staged;
      staged = null;
      this.previous = previous;
      this.active = build;
      this.refresh();
      if (old) await retireRuntime(old);
    } finally {
      if (staged) await retireRuntime(staged);
    }
  }
  async dispatch(action: RpeComponentAction): Promise<RpeComponentState> {
    await this.ready;
    if (this.unavailable || action.type === 'state' || this.opts.development || this.mutating)
      return this.view();
    if (action.type === 'daily') {
      const age = Date.now() - this.prefs.attemptedAt;
      if (!this.prefs.autoCheck || (age >= 0 && age < 86_400_000)) return this.view();
    }
    this.mutating = true;
    this.problem = null;
    try {
      switch (action.type) {
        case 'daily':
        case 'check':
          await this.check();
          break;
        case 'pin':
          this.save({ pinned: action.value });
          break;
        case 'autoCheck':
          this.save({ autoCheck: action.value });
          break;
        case 'channel':
          this.save({ channel: action.channel });
          this.refresh();
          break;
        case 'dismiss':
          this.save({ dismissed: this.candidates[0]?.sha256 ?? null });
          break;
        default:
          await this.switchBuild(action);
      }
    } catch (error) {
      this.problem = problemOf(error);
    } finally {
      this.mutating = false;
      this.emit('idle');
    }
    return this.view();
  }
}
