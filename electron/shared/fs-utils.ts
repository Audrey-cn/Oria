import { existsSync, mkdirSync } from 'fs';
import { dirname } from 'path';

/** Ensure the parent directory of `filePath` exists (recursive). */
export function ensureParentDir(filePath: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}
