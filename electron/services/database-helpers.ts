import type { SQLiteDatabase } from './database-types';
import type { FileBackend } from './database-file-backend';

/**
 * Context interface passed to extracted database helper modules so they can
 * access private state (backend type, SQLite handle, file backend) without
 * exposing it publicly.
 */
export interface DatabaseHelperContext {
  backend: 'sqlite' | 'file';
  sqlite(): SQLiteDatabase;
  ensureReady(): Promise<void>;
  persistFileBackend(): void;
  warnReviewUnavailable(method: string): void;
  fileBackend: FileBackend;
}
