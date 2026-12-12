import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function dailyLogPath(directory: string, date: string, rotation?: number): string {
  return join(directory, `oria-${date}${rotation === undefined ? '' : `.${rotation}`}.log`);
}

export function resolveDailyLogPath(directory: string, date: string): string {
  const primary = dailyLogPath(directory, date);
  if (existsSync(primary)) return primary;

  const legacy = join(directory, `newcc-${date}.log`);
  return existsSync(legacy) ? legacy : primary;
}
