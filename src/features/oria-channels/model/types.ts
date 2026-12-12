export interface OriaCoreMessagingField {
  key: string;
  label: string;
  description: string;
  required: boolean;
  advanced: boolean;
  isSet: boolean;
}

export interface OriaCoreMessagingPlatform {
  id: string;
  name: string;
  enabled: boolean;
  configured: boolean;
  state: string | null;
  gatewayRunning: boolean;
  errorMessage: string | null;
  restartGeneration: string | null;
  dependencies?: {
    ready: boolean;
    missingPackages: string[];
    extraName: string | null;
  };
  fields: OriaCoreMessagingField[];
}

export interface OriaCoreMessagingCatalog {
  profile: string | null;
  platforms: OriaCoreMessagingPlatform[];
  pendingPairingCount: number;
}

export interface OriaCoreMessagingUpdateInput {
  profile: string | null;
  platformId: string;
  enabled: boolean | null;
  fields: Record<string, string>;
  clearFields: string[];
  installDependencies?: boolean;
}

export interface OriaCoreMessagingSecretSubmission {
  take(): OriaCoreMessagingUpdateInput;
  clear(): void;
}

export interface OriaCorePairingRequest {
  profile: string | null;
  platform: string;
  requestId: string;
  userId: string;
  userName: string | null;
}

export interface OriaCoreMessagingPairingCatalog {
  profile: string | null;
  pending: OriaCorePairingRequest[];
  approved: OriaCorePairingRequest[];
}

export interface OriaCoreMessagingController {
  profile: string | null;
  catalog: OriaCoreMessagingCatalog | null;
  pairings: OriaCoreMessagingPairingCatalog | null;
  loading: boolean;
  mutating: boolean;
  installing: boolean;
  error: string | null;
  mutationError: string | null;
  stale: boolean;
  refresh(): Promise<boolean>;
  updatePlatform(submission: OriaCoreMessagingSecretSubmission): Promise<boolean>;
  installAndConnect(submission: OriaCoreMessagingSecretSubmission): Promise<boolean>;
  restartPlatform(platformId: string, generation: string): Promise<boolean>;
  testPlatform(platformId: string): Promise<boolean>;
  approvePairing(request: OriaCorePairingRequest): Promise<boolean>;
  revokePairing(request: OriaCorePairingRequest): Promise<boolean>;
}

export type OriaCoreChannelStatusTone = 'success' | 'danger' | 'warning' | 'muted';

export function channelStatusTone(platform: OriaCoreMessagingPlatform): OriaCoreChannelStatusTone {
  if (!platform.enabled) return 'muted';
  if (platform.state === 'connected') return 'success';
  if (platform.state === 'fatal' || platform.state === 'startup_failed') return 'danger';
  return 'warning';
}
