import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { app } from 'electron';
import { z } from 'zod';
import { getSecretVaultService, type SecretVaultDependencies } from '../secret-vault';
import { readVaultFile, secureVaultStorage, writeVaultFile } from '../secret-vault/storage';

const keyName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const diskFormat = z.object({
  version: z.literal(1),
  entries: z.array(
    z.object({
      home: z.string(),
      profile: z.string(),
      key: z.string().regex(keyName),
      ciphertext: z.string().min(1),
    })
  ),
});
type Entry = z.infer<typeof diskFormat>['entries'][number];

function profileId(profile?: string | null): string {
  const name = profile ?? 'default';
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) throw new Error('Invalid profile name.');
  return name;
}

export function profileEnvPath(home: string, profile?: string | null): string {
  const name = profileId(profile);
  return name === 'default' ? join(home, '.env') : join(home, 'profiles', name, '.env');
}

export function isProfileSecretKey(key: string): boolean {
  return /(?:^|_)(?:API_KEY|APIKEY|TOKEN|PASSWORD|SECRET|PRIVATE_KEY|ACCESS_KEY|ACCESS_KEY_ID)(?:_\d+)?$/i.test(
    key
  );
}

export class ProfileSecretVault {
  constructor(
    private readonly options: SecretVaultDependencies & {
      registerRedaction?: (key: string, ciphertext: string) => void;
    } = {}
  ) {}

  isAvailable(): boolean {
    try {
      secureVaultStorage(this.options);
      return true;
    } catch {
      return false;
    }
  }

  private get path() {
    return this.options.path ?? join(app.getPath('userData'), 'oria-profile-secrets.json');
  }

  private read(): Entry[] {
    const text = readVaultFile(this.path);
    if (text === undefined) return [];
    try {
      return diskFormat.parse(JSON.parse(text)).entries;
    } catch {
      throw new Error('Unable to read the profile credential vault.');
    }
  }

  private register({ key, ciphertext }: Entry) {
    if (this.options.registerRedaction) this.options.registerRedaction(key, ciphertext);
    else getSecretVaultService().registerProfileRedaction(key, ciphertext);
  }

  private seal(home: string, profile: string, key: string, value: string): Entry {
    if (!keyName.test(key)) throw new Error('Invalid credential name.');
    const ciphertext = secureVaultStorage(this.options).encryptString(value).toString('base64');
    if (!ciphertext) throw new Error('Encryption failed.');
    return { home: resolve(home), profile, key, ciphertext };
  }

  private commit(entries: Entry[]) {
    writeVaultFile(this.path, JSON.stringify({ version: 1, entries }));
  }

  getProfileSecrets(home: string, profile?: string | null): Record<string, string> {
    const crypto = secureVaultStorage(this.options);
    const id = profileId(profile);
    return Object.fromEntries(
      this.read()
        .filter((entry) => entry.home === resolve(home) && entry.profile === id)
        .map((entry) => {
          this.register(entry);
          return [entry.key, crypto.decryptString(Buffer.from(entry.ciphertext, 'base64'))];
        })
    );
  }

  setProfileSecret(home: string, profile: string | null, key: string, value: string) {
    const next = this.seal(home, profileId(profile), key, value);
    const entries = this.read().filter(
      (e) => e.home !== next.home || e.profile !== next.profile || e.key !== key
    );
    this.commit([...entries, next]);
    this.register(next);
  }

  deleteProfileSecret(home: string, profile: string | null, key: string): boolean {
    secureVaultStorage(this.options);
    const id = profileId(profile);
    const entries = this.read();
    const kept = entries.filter(
      (e) => e.home !== resolve(home) || e.profile !== id || e.key !== key
    );
    if (kept.length === entries.length) return false;
    this.commit(kept);
    return true;
  }

  // Gateway startup holds the Python profile mutation and .env writer locks around this call.
  migrateFromEnvFile(
    home: string,
    profile: string | null,
    path: string,
    allowed?: readonly string[]
  ): string[] {
    if (!this.isAvailable()) return [];
    const id = profileId(profile);
    if (resolve(path) !== resolve(profileEnvPath(home, id)))
      throw new Error('Invalid profile env path.');
    let raw: Buffer;
    try {
      const stat = lstatSync(path);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > 1024 * 1024 ||
        dirname(realpathSync(path)) !== dirname(profileEnvPath(realpathSync(home), id))
      )
        return [];
      raw = readFileSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const source = raw.toString('utf8');
    if (!Buffer.from(source).equals(raw)) return [];
    const lines = source.replace(/^\uFEFF/, '').match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const values = new Map<string, string>();
    const names = lines.map((line) => {
      const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim());
      if (!match) return;
      const [, key, rhs] = match;
      // Skip the whole document on ambiguous quoting (including multiline values).
      let value: string;
      if (rhs.startsWith('"') || rhs.startsWith("'")) {
        const quoted = rhs.startsWith('"')
          ? /^"((?:\\.|[^"\\])*)"\s*(?:#.*)?$/.exec(rhs)
          : /^'([^']*)'\s*(?:#.*)?$/.exec(rhs);
        if (!quoted) throw new Error('Unsupported profile env quoting.');
        value = rhs.startsWith('"') ? quoted[1].replace(/\\(["\\])/g, '$1') : quoted[1];
      } else {
        value = rhs.replace(/\s+#.*$/, '').trim();
      }
      if (!isProfileSecretKey(key) || (allowed && !allowed.includes(key))) return;
      values.set(key, value);
      return key;
    });
    for (const [key, value] of values)
      if (!value || value.startsWith('$') || value.includes('://')) values.delete(key);
    if (!values.size) return [];
    const entries = this.read();
    const additions: Entry[] = [];
    for (const [key, value] of values) {
      const existing = entries.find(
        (e) => e.home === resolve(home) && e.profile === id && e.key === key
      );
      if (existing) {
        // Verify the durable winner before dropping a duplicate or stale plaintext.
        secureVaultStorage(this.options).decryptString(Buffer.from(existing.ciphertext, 'base64'));
        this.register(existing);
      } else additions.push(this.seal(home, id, key, value));
    }
    if (additions.length) this.commit([...entries, ...additions]);
    for (const entry of additions) this.register(entry);
    if (!readFileSync(path).equals(raw))
      throw new Error('Profile env file changed during migration.');
    const retained = lines.filter((_, i) => !values.has(names[i] ?? '')).join('');
    writeVaultFile(path, (source.startsWith('\uFEFF') ? '\uFEFF' : '') + retained);
    return [...values.keys()];
  }
}

export const profileSecretVault = new ProfileSecretVault();
