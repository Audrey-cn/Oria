import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type {
  WorktreeTaskCoordinatorJournal,
  WorktreeTaskCoordinatorJournalStore,
} from './task-coordinator';

const safeIdentity = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => !/[\0\r\n]/.test(value));
const ownerSchema = z
  .object({ profile: safeIdentity.nullable(), storedSessionId: safeIdentity })
  .strict();

const creationSchema = z.object({
  id: z.string().uuid(),
  bindingId: z.string().uuid(),
  projectId: z.string().min(1),
  worktreeRoot: z.string().min(1),
  createdAt: z.string().datetime(),
  owner: ownerSchema.optional(),
  cleanupFailed: z.boolean().optional(),
});
const removalSchema = z.object({
  sessionId: z.string().min(1),
  bindingId: z.string().uuid(),
  worktreeRoot: z.string().min(1),
  stage: z
    .enum(['fenced', 'remove-authorized', 'worktree-removed', 'removing'])
    .transform((stage) => (stage === 'removing' ? 'fenced' : stage)),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  owner: ownerSchema.optional(),
});
const journalSchema = z.object({
  version: z.literal(1),
  creations: z.array(creationSchema),
  removals: z.array(removalSchema),
});

const EMPTY_JOURNAL: WorktreeTaskCoordinatorJournal = {
  version: 1,
  creations: [],
  removals: [],
};

async function assertRegularFileOrMissing(filePath: string): Promise<'file' | 'missing'> {
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink())
      throw new Error('Worktree task journal must not be a symbolic link.');
    if (!info.isFile()) throw new Error('Worktree task journal must be a regular file.');
    return 'file';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
}

export class FileWorktreeTaskCoordinatorJournalStore implements WorktreeTaskCoordinatorJournalStore {
  readonly filePath: string;

  constructor(rootPath: string) {
    this.filePath = path.join(rootPath, 'task-coordinator.json');
  }

  async load(): Promise<WorktreeTaskCoordinatorJournal> {
    if ((await assertRegularFileOrMissing(this.filePath)) === 'missing') {
      return structuredClone(EMPTY_JOURNAL);
    }
    try {
      return journalSchema.parse(JSON.parse(await readFile(this.filePath, 'utf8')));
    } catch (error) {
      if (error instanceof Error && error.message.includes('must not be a symbolic link')) {
        throw error;
      }
      throw new Error('Invalid worktree task journal.', { cause: error });
    }
  }

  async save(journal: WorktreeTaskCoordinatorJournal): Promise<void> {
    const validated = journalSchema.parse(journal);
    const rootPath = path.dirname(this.filePath);
    await mkdir(rootPath, { recursive: true, mode: 0o700 });
    const rootInfo = await lstat(rootPath);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      throw new Error('Worktree task journal root must be a real directory.');
    }
    await assertRegularFileOrMissing(this.filePath);

    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    const handle = await open(temporaryPath, 'wx', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(validated, null, 2)}\n`, 'utf8');
      await handle.sync();
      await handle.close();
      await rename(temporaryPath, this.filePath);
      await chmod(this.filePath, 0o600);
    } catch (error) {
      await handle.close().catch(() => undefined);
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
