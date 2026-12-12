import { copyFile, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type UploadWipeReason = 'cross_origin_navigation' | 'turn_exit' | 'dispose';

export interface SandboxWipeEvent {
  reason: UploadWipeReason;
  removedFiles: number;
  at: string;
}

const SINGLE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

/**
 * Strictly enforce single-segment filenames inside browser_sandbox directories
 * to eliminate path traversal (`..`, `/`, `\`, null bytes).
 */
export function assertSingleSegmentFilename(filename: string): string {
  const trimmed = filename.trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    !SINGLE_SEGMENT_RE.test(trimmed)
  ) {
    throw new Error(
      `Invalid sandbox filename "${filename}": must be a single safe filename segment without path separators.`
    );
  }
  return trimmed;
}

async function assertContainedPath(rootDir: string, candidatePath: string): Promise<string> {
  const realRoot = await realpath(rootDir);
  const realCandidate = await realpath(candidatePath);
  const relative = path.relative(realRoot, realCandidate);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Sandbox escape blocked: "${candidatePath}" is outside "${rootDir}".`);
  }
  return realCandidate;
}

/**
 * Per-session browser_sandbox isolation manager:
 * - `references/<filename>`: caller-staged read-only reference files for visual/text inspection
 * - `uploads/<filename>`: caller-staged web upload files; unreadable via reference reader
 *   and wiped automatically on cross-origin navigation or subagent turn exit.
 */
export class BrowserSandboxManager {
  readonly sessionRoot: string;
  readonly referencesDir: string;
  readonly uploadsDir: string;
  private readonly wipeHistory: SandboxWipeEvent[] = [];

  constructor(sandboxRoot: string, browserSessionId: string) {
    const safeSessionId = assertSingleSegmentFilename(browserSessionId);
    this.sessionRoot = path.join(sandboxRoot, safeSessionId);
    this.referencesDir = path.join(this.sessionRoot, 'references');
    this.uploadsDir = path.join(this.sessionRoot, 'uploads');
  }

  async ensureDirs(): Promise<void> {
    await mkdir(this.referencesDir, { recursive: true });
    await mkdir(this.uploadsDir, { recursive: true });
  }

  async stageReferenceFromPath(sourcePath: string, filename?: string): Promise<string> {
    await this.ensureDirs();
    const safeName = assertSingleSegmentFilename(filename ?? path.basename(sourcePath));
    const dest = path.join(this.referencesDir, safeName);
    await copyFile(sourcePath, dest);
    return dest;
  }

  async stageReferenceBuffer(filename: string, content: Buffer | string): Promise<string> {
    await this.ensureDirs();
    const safeName = assertSingleSegmentFilename(filename);
    const dest = path.join(this.referencesDir, safeName);
    await writeFile(dest, content);
    return dest;
  }

  async readReference(filename: string): Promise<{ path: string; buffer: Buffer }> {
    await this.ensureDirs();
    const safeName = assertSingleSegmentFilename(filename);
    const candidate = path.join(this.referencesDir, safeName);
    const contained = await assertContainedPath(this.referencesDir, candidate);
    const buffer = await readFile(contained);
    return { path: contained, buffer };
  }

  async listReferences(): Promise<string[]> {
    await this.ensureDirs();
    const entries = await readdir(this.referencesDir);
    return entries.sort();
  }

  async stageUploadFromPath(sourcePath: string, filename?: string): Promise<string> {
    await this.ensureDirs();
    const safeName = assertSingleSegmentFilename(filename ?? path.basename(sourcePath));
    const dest = path.join(this.uploadsDir, safeName);
    await copyFile(sourcePath, dest);
    return dest;
  }

  async stageUploadBuffer(filename: string, content: Buffer | string): Promise<string> {
    await this.ensureDirs();
    const safeName = assertSingleSegmentFilename(filename);
    const dest = path.join(this.uploadsDir, safeName);
    await writeFile(dest, content);
    return dest;
  }

  async resolveUploadPath(filename: string): Promise<string> {
    await this.ensureDirs();
    const safeName = assertSingleSegmentFilename(filename);
    const candidate = path.join(this.uploadsDir, safeName);
    return assertContainedPath(this.uploadsDir, candidate);
  }

  async wipeUploads(reason: UploadWipeReason): Promise<SandboxWipeEvent> {
    let removedFiles = 0;
    try {
      const entries = await readdir(this.uploadsDir);
      removedFiles = entries.length;
      await Promise.all(
        entries.map((entry) =>
          rm(path.join(this.uploadsDir, entry), { recursive: true, force: true })
        )
      );
    } catch {
      removedFiles = 0;
    }
    const event: SandboxWipeEvent = {
      reason,
      removedFiles,
      at: new Date().toISOString(),
    };
    this.wipeHistory.push(event);
    return event;
  }

  getWipeHistory(): SandboxWipeEvent[] {
    return this.wipeHistory.map((e) => ({ ...e }));
  }

  async dispose(): Promise<void> {
    await this.wipeUploads('dispose');
    await rm(this.sessionRoot, { recursive: true, force: true });
  }
}
