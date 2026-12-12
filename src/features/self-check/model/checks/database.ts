import type { SelfCheckItem } from '../types';
import { passItem, failItem, skipItem, getElectronApi, elapsed } from '../check-utils';

export async function checkDatabase(): Promise<SelfCheckItem> {
  const start = performance.now();
  const db = getElectronApi()?.database as Record<string, unknown> | undefined;
  if (!db || typeof db.getAllSessions !== 'function') {
    return skipItem(
      'database-sessions',
      'database',
      'Database sessions',
      'Checks session query API',
      'Database API is unavailable.'
    );
  }

  try {
    const sessions = await (db.getAllSessions as () => Promise<unknown[]>)();
    return passItem(
      'database-sessions',
      'database',
      'Database sessions',
      'Checks session query API',
      `Queried ${sessions.length} sessions`,
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'database-sessions',
      'database',
      'Database sessions',
      'Checks session query API',
      error instanceof Error ? error.message : String(error),
      'Check database service initialization.',
      elapsed(start)
    );
  }
}

export async function checkDatabaseProjects(): Promise<SelfCheckItem> {
  const start = performance.now();
  const db = getElectronApi()?.database as Record<string, unknown> | undefined;
  if (!db || typeof db.getProjects !== 'function') {
    return skipItem(
      'database-projects',
      'database',
      'Database projects',
      'Checks project query API',
      'Database project API is unavailable.'
    );
  }

  try {
    const projects = await (db.getProjects as () => Promise<unknown[]>)();
    return passItem(
      'database-projects',
      'database',
      'Database projects',
      'Checks project query API',
      `Queried ${projects.length} projects`,
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'database-projects',
      'database',
      'Database projects',
      'Checks project query API',
      error instanceof Error ? error.message : String(error),
      'Check project table/service.',
      elapsed(start)
    );
  }
}
