import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { isPathWithinRoot, pathsReferToSameLocation } from '../../shared/path-identity';
import { publicProfileSchema } from '../oria-engine/ipc-schemas';
import {
  directoryIdentity,
  scanMarkdown,
  readMarkdownNote,
  createMarkdownNote,
} from './external-markdown';
import { writeAtomic } from './vault';
import type { KnowledgePreview, KnowledgeSource } from '../../../src/types/knowledge-sources';

const mountSchema = z
  .object({
    id: z.string().uuid(),
    root: z
      .string()
      .max(4096)
      .refine((folder) => path.isAbsolute(folder) && folder !== path.parse(folder).root),
    rootId: z.string().min(1),
    owner: z.string().min(1),
    canCreate: z.boolean(),
  })
  .strict();
type Mount = z.infer<typeof mountSchema>;
type Profile = string | null;
type Pending = Omit<Mount, 'canCreate'> & { expires: number };

function asSource({ id, root, canCreate }: Mount): KnowledgeSource {
  return { id, root, canCreate };
}

function overlaps(a: string, b: string) {
  return isPathWithinRoot(a, b) || isPathWithinRoot(b, a);
}

// The native vault can be configured before its directory exists.
async function resolveCandidate(folder: string): Promise<string> {
  try {
    return await realpath(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(folder) === folder)
      throw error;
    return path.join(await resolveCandidate(path.dirname(folder)), path.basename(folder));
  }
}

export class ExternalKnowledge {
  private pending = new Map<number, Pending>();
  private tail = Promise.resolve();
  constructor(
    private userData: string,
    private home: string,
    private getVaultPath: () => Promise<string>
  ) {}

  private update<T>(operation: () => Promise<T>) {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  // A profile recreated with the same name cannot inherit another partner's folders.
  private async owner(profile: Profile) {
    const id = publicProfileSchema.parse(profile);
    const home = await realpath(this.home);
    const folder = id === null ? home : path.join(home, 'profiles', id);
    return (id ?? 'default') + ':' + (await directoryIdentity(folder));
  }

  private async settings() {
    return path.join(await realpath(this.userData), 'knowledge-sources.json');
  }

  private async load(): Promise<Mount[]> {
    const file = await this.settings();
    const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!stat) return [];
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024)
      throw new Error('Unsafe source settings.');
    return z.array(mountSchema).parse(JSON.parse(await readFile(file, 'utf8')));
  }

  private async save(mounts: Mount[]) {
    const raw = JSON.stringify(mounts);
    if (Buffer.byteLength(raw) > 1024 * 1024) throw new Error('Too many sources.');
    await writeAtomic(await this.settings(), raw);
  }

  private async verifyRoot(root: string, rootId: string) {
    const protectedFolders = await Promise.all([
      realpath(this.userData),
      realpath(this.home),
      resolveCandidate(await this.getVaultPath()),
    ]);
    if (protectedFolders.some((folder) => overlaps(root, folder)))
      throw new Error('Knowledge folders must be separate from Oria.');
    if ((await directoryIdentity(root)) !== rootId) throw new Error('Folder changed.');
  }

  // Serialize the reverse transition too, so a pending attachment and "move vault"
  // cannot authorize the same directory in two different windows.
  changeVault<T>(folder: string | null, change: () => Promise<T>) {
    return this.update(async () => {
      if (folder !== null) {
        if (typeof folder !== 'string' || !path.isAbsolute(folder.trim()) || folder.includes('\0'))
          throw new Error('Expected an absolute memory vault path.');
        const destination = await resolveCandidate(path.resolve(folder.trim()));
        if ((await this.load()).some(({ root }) => overlaps(root, destination)))
          throw new Error('Detach the external knowledge folder before using it for Oria memory.');
      }
      return change();
    });
  }

  async list(profile: Profile) {
    const owner = await this.owner(profile);
    return (await this.load()).filter((item) => item.owner === owner).map(asSource);
  }

  async preview(
    sender: number,
    profile: Profile,
    pick: () => Promise<string | null>
  ): Promise<KnowledgePreview | null> {
    const owner = await this.owner(profile);
    const chosen = await pick();
    if (!chosen) return null;
    if (!path.isAbsolute(chosen) || !(await lstat(chosen)).isDirectory())
      throw new Error('Unsafe folder.');
    const root = await realpath(chosen);
    if (root === path.parse(root).root || root.length > 4096) throw new Error('Choose a folder.');
    const rootId = await directoryIdentity(root);
    await this.verifyRoot(root, rootId);
    const { paths, partial } = await scanMarkdown(root);
    const token = randomUUID();
    for (const [id, draft] of this.pending) {
      if (draft.expires < Date.now()) this.pending.delete(id);
    }
    this.pending.set(sender, { id: token, root, rootId, owner, expires: Date.now() + 5 * 60_000 });
    return { token, root, count: paths.length, partial };
  }

  attach(sender: number, profile: Profile, token: string, canCreate: boolean) {
    return this.update(async () => {
      const draft = this.pending.get(sender);
      if (
        !draft ||
        draft.id !== token ||
        typeof canCreate !== 'boolean' ||
        draft.expires <= Date.now() ||
        draft.owner !== (await this.owner(profile))
      )
        throw new Error('Folder selection expired.');
      await this.verifyRoot(draft.root, draft.rootId);
      const mounts = await this.load();
      if (
        mounts.some(
          (item) => item.owner === draft.owner && pathsReferToSameLocation(item.root, draft.root)
        )
      )
        throw new Error('Folder already connected.');
      const mount = mountSchema.parse({
        id: randomUUID(),
        root: draft.root,
        rootId: draft.rootId,
        owner: draft.owner,
        canCreate,
      });
      await this.save([...mounts, mount]);
      if (this.pending.get(sender) === draft) this.pending.delete(sender);
      return asSource(mount);
    });
  }

  discard(sender: number, token: string) {
    if (this.pending.get(sender)?.id === token) this.pending.delete(sender);
  }

  detach(profile: Profile, id: string) {
    return this.update(async () => {
      const owner = await this.owner(profile);
      const mounts = await this.load();
      const keep = mounts.filter((item) => item.owner !== owner || item.id !== id);
      if (keep.length !== mounts.length) await this.save(keep);
    });
  }

  private async source(profile: Profile, id: string) {
    const owner = await this.owner(profile);
    const source = (await this.load()).find((item) => item.owner === owner && item.id === id);
    if (!source) throw new Error('Source unavailable.');
    await this.verifyRoot(source.root, source.rootId);
    return source;
  }

  async search(profile: Profile, id: string, query: string) {
    if (typeof query !== 'string' || query.length > 256) throw new Error('Invalid search.');
    const source = await this.source(profile, id);
    const result = await scanMarkdown(source.root, query);
    await this.source(profile, id);
    return result;
  }

  async read(profile: Profile, id: string, relative: string) {
    const source = await this.source(profile, id);
    const result = await readMarkdownNote(source.root, relative);
    await this.source(profile, id);
    return result;
  }

  create(profile: Profile, id: string, title: string, text: string) {
    return this.update(async () => {
      const source = await this.source(profile, id);
      if (!source.canCreate) throw new Error('Source is read only.');
      return createMarkdownNote(source.root, source.rootId, title, text);
    });
  }
}
