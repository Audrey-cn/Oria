// Global ElectronAPI merge for workspace-migration feature.
// Merges with other electron-api-*.d.ts files via TypeScript interface merging.
import type { WorkspaceMigrationApi } from './electron-api-features';

declare global {
  interface ElectronAPI {
    workspaceMigration?: WorkspaceMigrationApi;
  }
}

export {};
