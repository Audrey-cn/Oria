import { ipcMain } from 'electron';
import { usageTrackerService } from './service';

export function registerUsageTrackerIpc(): void {
  ipcMain.handle(
    'usage-tracker:get-records',
    async (_event, sessionId?: string, limit?: number) => {
      return usageTrackerService.getRecords(sessionId, limit);
    }
  );

  ipcMain.handle(
    'usage-tracker:get-summary',
    async (_event, period?: 'today' | 'week' | 'month' | 'all') => {
      return usageTrackerService.getSummary(period);
    }
  );

  ipcMain.handle(
    'usage-tracker:get-total-cost',
    async (_event, period?: 'today' | 'week' | 'month' | 'all') => {
      return usageTrackerService.getTotalCost(period);
    }
  );
}
