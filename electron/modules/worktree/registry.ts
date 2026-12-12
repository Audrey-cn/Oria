import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type {
  OriaCoreManagedWorktreeOwner,
  OriaCoreManagedWorktreeProjectIdentity,
  ManagedWorktreeBinding,
  ManagedWorktreeRegistryFile,
} from './types';

const EMPTY_REGISTRY: ManagedWorktreeRegistryFile = { version: 1, bindings: [] };
const safeIdentity = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => !/[\0\r\n]/.test(value));
const ownerSchema = z
  .object({
    profile: safeIdentity.nullable(),
    storedSessionId: safeIdentity,
  })
  .strict();
const projectSchema = z
  .object({ profile: safeIdentity.nullable(), projectId: safeIdentity })
  .strict();
const bindingSchema = z
  .object({
    id: z.string().uuid(),
    repoRoot: z.string().min(1),
    gitCommonDir: z.string().min(1),
    worktreeRoot: z.string().min(1),
    branch: z.string().min(1),
    baseRef: z.string().min(1),
    baseHead: z.string().min(1),
    head: z.string().min(1),
    state: z.enum(['ready', 'dirty', 'missing', 'orphaned', 'removing']),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    owner: ownerSchema.optional(),
    project: projectSchema.optional(),
  })
  .strict();
const registrySchema = z
  .object({ version: z.literal(1), bindings: z.array(bindingSchema) })
  .strict();

export function validateOriaCoreManagedWorktreeOwner(
  owner: OriaCoreManagedWorktreeOwner
): OriaCoreManagedWorktreeOwner {
  return ownerSchema.parse(owner);
}

export class ManagedWorktreeRegistry {
  readonly filePath: string;

  constructor(managedRoot: string) {
    this.filePath = path.join(managedRoot, 'registry.json');
  }

  async list(): Promise<ManagedWorktreeBinding[]> {
    return (await this.read()).bindings;
  }

  async add(binding: ManagedWorktreeBinding): Promise<void> {
    const registry = await this.read();
    await this.write({ ...registry, bindings: [...registry.bindings, binding] });
  }

  async remove(bindingId: string): Promise<void> {
    const registry = await this.read();
    await this.write({
      ...registry,
      bindings: registry.bindings.filter((binding) => binding.id !== bindingId),
    });
  }

  async bindOwner(
    bindingId: string,
    owner: OriaCoreManagedWorktreeOwner,
    project: OriaCoreManagedWorktreeProjectIdentity
  ): Promise<void> {
    const validatedOwner = validateOriaCoreManagedWorktreeOwner(owner);
    const validatedProject = projectSchema.parse(project);
    const registry = await this.read();
    let found = false;
    const bindings = registry.bindings.map((binding) => {
      if (binding.id !== bindingId) return binding;
      found = true;
      return { ...binding, owner: validatedOwner, project: validatedProject };
    });
    if (!found) throw new Error('Unmanaged worktree binding.');
    await this.write({ ...registry, bindings });
  }

  async replace(bindings: ManagedWorktreeBinding[]): Promise<void> {
    await this.write({ version: 1, bindings });
  }

  private async read(): Promise<ManagedWorktreeRegistryFile> {
    try {
      return registrySchema.parse(JSON.parse(await readFile(this.filePath, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_REGISTRY;
      throw new Error('Invalid managed worktree registry.', { cause: error });
    }
  }

  private async write(registry: ManagedWorktreeRegistryFile): Promise<void> {
    const validated = registrySchema.parse(registry);
    await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    const handle = await open(temporaryPath, 'wx', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(validated, null, 2)}\n`, 'utf8');
      await handle.sync();
      await handle.close();
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await handle.close().catch(() => undefined);
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
