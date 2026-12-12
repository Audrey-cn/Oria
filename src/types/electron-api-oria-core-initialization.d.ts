import type { OriaCoreInitializationPreloadApi } from '../../electron/shared/oria-initialization';
declare global {
  interface ElectronAPI {
    oriaCoreInitialization: OriaCoreInitializationPreloadApi;
  }
}
export {};
