export interface AutomationProjectContext {
  projectId: string;
  projectName: string;
  workspaceRoot: string;
}

export type AutomationAuthorizationScopeQuery = AutomationProjectContext;

export interface AutomationAuthorizationCapability {
  id: string;
  label: string;
  description: string;
  automationId: string;
  capability: 'shell' | 'agent-prompt';
  inactiveReason?: string;
}

export interface AutomationAuthorizationGrant {
  grantId: string;
  capabilityIds: readonly string[];
  grantedAt: string;
  expiresAt: string;
  surfaces?: readonly string[];
  targets?: readonly string[];
  origins?: readonly string[];
  createdBy?: string;
  policyVersion?: string;
  policyFingerprint?: string;
  revokedAt?: string;
  inactiveReason?: string;
}

export interface AutomationAuthorizationPreview {
  previewId: string;
  capabilityId: string;
  automationId: string;
  projectId: string;
  workspaceRoot: string;
  capability: 'shell' | 'agent-prompt';
  surfaces: readonly string[];
  ruleKey: string;
  targets: readonly string[];
  origins: readonly string[];
  policyVersion: string;
  policyFingerprint: string;
  definitionFingerprint: string;
  previewFingerprint: string;
  expiresAt: string;
  previewExpiresAt: string;
}

export interface AutomationAuthorizationRevocationTarget {
  id: string;
  label: string;
  grantIds: readonly string[];
}

export interface AutomationAuthorizationSnapshot {
  state: 'unavailable' | 'disabled' | 'active' | 'expired' | 'error';
  projectId?: string;
  projectName?: string;
  workspaceRoot?: string;
  availableCapabilities: readonly AutomationAuthorizationCapability[];
  grantedCapabilityIds: readonly string[];
  grants: readonly AutomationAuthorizationGrant[];
  revocationTargets: readonly AutomationAuthorizationRevocationTarget[];
  error?: string;
}

export interface AutomationAuthorizationGrantRequest {
  previewIds: readonly string[];
  expiresAt: string;
}

export interface AutomationAuthorizationPreviewRequest {
  capabilityIds: readonly string[];
  expiresAt: string;
}

export interface AutomationAuthorizationPort {
  read(scope: AutomationAuthorizationScopeQuery): Promise<AutomationAuthorizationSnapshot>;
  preview(
    request: AutomationAuthorizationPreviewRequest
  ): Promise<AutomationAuthorizationPreview[]>;
  grant(request: AutomationAuthorizationGrantRequest): Promise<AutomationAuthorizationSnapshot>;
  revoke(targetId: string): Promise<AutomationAuthorizationSnapshot>;
}

interface ElectronAutomationUnattendedGrant {
  id: string;
  automationId: string;
  sessionId: string;
  projectId: string;
  workspaceRoot: string;
  capability: 'shell' | 'agent-prompt';
  grantedAt: string;
  expiresAt: string;
  revokedAt?: string;
  surfaces?: string[];
  targetKeys?: string[];
  networkOrigins?: string[];
  createdBy?: string;
  policyVersion?: string;
  policyFingerprint?: string;
  inactiveReason?: string;
  active: boolean;
}

interface ElectronAutomationUnattendedPreview {
  previewId: string;
  automationId: string;
  sessionId: string;
  projectId: string;
  workspaceRoot: string;
  capability: 'shell' | 'agent-prompt';
  surfaces: string[];
  ruleKey: string;
  targetKeys: string[];
  networkOrigins: string[];
  policyVersion: string;
  policyFingerprint: string;
  definitionFingerprint: string;
  previewFingerprint: string;
  expiresAt: string;
  previewExpiresAt: string;
}

interface ElectronAutomationAuthorizationApi {
  listUnattendedGrants(
    sessionId: string,
    automationId?: string
  ): Promise<ElectronAutomationUnattendedGrant[]>;
  previewUnattended(request: {
    automationId: string;
    sessionId: string;
    capability: 'shell' | 'agent-prompt';
    expiresAt: string;
  }): Promise<ElectronAutomationUnattendedPreview>;
  grantUnattended(request: {
    previewId: string;
    expiresAt: string;
  }): Promise<ElectronAutomationUnattendedGrant>;
  revokeUnattended(grantId: string, sessionId: string): Promise<ElectronAutomationUnattendedGrant>;
}

export class AutomationAuthorizationMutationError extends Error {
  constructor(
    message: string,
    readonly snapshot: AutomationAuthorizationSnapshot
  ) {
    super(message);
    this.name = 'AutomationAuthorizationMutationError';
  }
}

export type AutomationAuthorizationBusyState = 'load' | 'preview' | 'grant' | 'revoke' | null;

export interface AutomationAuthorizationUiState {
  snapshot: AutomationAuthorizationSnapshot;
  selectedCapabilityIds: readonly string[];
  previews: readonly AutomationAuthorizationPreview[];
  expiryHours: number;
  confirmationOpen: boolean;
  busy: AutomationAuthorizationBusyState;
  error: string;
}

export type AutomationAuthorizationUiEvent =
  | { type: 'load-started' }
  | { type: 'load-succeeded'; snapshot: AutomationAuthorizationSnapshot }
  | { type: 'load-failed'; error: string }
  | { type: 'capability-toggled'; capabilityId: string }
  | { type: 'expiry-changed'; expiryHours: number }
  | { type: 'preview-started' }
  | { type: 'preview-succeeded'; previews: AutomationAuthorizationPreview[] }
  | { type: 'preview-failed'; error: string }
  | { type: 'confirmation-closed' }
  | { type: 'grant-started' }
  | { type: 'grant-succeeded'; snapshot: AutomationAuthorizationSnapshot }
  | { type: 'grant-failed'; error: string }
  | { type: 'revoke-started' }
  | { type: 'revoke-succeeded'; snapshot: AutomationAuthorizationSnapshot }
  | { type: 'revoke-failed'; error: string };

const unavailableSnapshot: AutomationAuthorizationSnapshot = {
  state: 'unavailable',
  availableCapabilities: [],
  grantedCapabilityIds: [],
  grants: [],
  revocationTargets: [],
};

export function createInitialAutomationAuthorizationUiState(): AutomationAuthorizationUiState {
  return {
    snapshot: unavailableSnapshot,
    selectedCapabilityIds: [],
    previews: [],
    expiryHours: 24,
    confirmationOpen: false,
    busy: null,
    error: '',
  };
}

function applySnapshot(
  state: AutomationAuthorizationUiState,
  snapshot: AutomationAuthorizationSnapshot
): AutomationAuthorizationUiState {
  return {
    ...state,
    snapshot,
    selectedCapabilityIds: [],
    previews: [],
    confirmationOpen: false,
    busy: null,
    error: snapshot.state === 'error' ? snapshot.error || '' : '',
  };
}

export function reduceAutomationAuthorizationUiState(
  state: AutomationAuthorizationUiState,
  event: AutomationAuthorizationUiEvent
): AutomationAuthorizationUiState {
  switch (event.type) {
    case 'load-started':
      return state.busy ? state : { ...state, busy: 'load', error: '' };
    case 'load-succeeded':
    case 'grant-succeeded':
    case 'revoke-succeeded':
      return applySnapshot(state, event.snapshot);
    case 'load-failed':
      return {
        ...state,
        snapshot: { ...state.snapshot, state: 'error', error: event.error },
        busy: null,
        error: event.error,
      };
    case 'grant-failed':
    case 'revoke-failed':
      return { ...state, busy: null, error: event.error };
    case 'capability-toggled': {
      if (state.busy) return state;
      const selected = state.selectedCapabilityIds.includes(event.capabilityId)
        ? state.selectedCapabilityIds.filter((id) => id !== event.capabilityId)
        : [...state.selectedCapabilityIds, event.capabilityId];
      return {
        ...state,
        selectedCapabilityIds: selected,
        previews: [],
        confirmationOpen: false,
        error: '',
      };
    }
    case 'expiry-changed':
      return state.busy
        ? state
        : {
            ...state,
            expiryHours: event.expiryHours,
            previews: [],
            confirmationOpen: false,
            error: '',
          };
    case 'preview-started':
      return state.busy ? state : { ...state, busy: 'preview', error: '' };
    case 'preview-succeeded':
      return { ...state, previews: event.previews, confirmationOpen: true, busy: null, error: '' };
    case 'preview-failed':
      return { ...state, previews: [], confirmationOpen: false, busy: null, error: event.error };
    case 'confirmation-closed':
      return state.busy ? state : { ...state, confirmationOpen: false, previews: [] };
    case 'grant-started':
      return state.busy ? state : { ...state, busy: 'grant', error: '' };
    case 'revoke-started':
      return state.busy ? state : { ...state, busy: 'revoke', error: '' };
  }
}

export function buildAutomationAuthorizationGrantRequest(input: {
  capabilityIds: readonly string[];
  expiryHours: number;
  nowMs: number;
}): AutomationAuthorizationPreviewRequest {
  if (!Number.isFinite(input.expiryHours) || input.expiryHours < 1 || input.expiryHours > 720) {
    throw new Error('Authorization expiry must be between 1 and 720 hours.');
  }
  return {
    capabilityIds: input.capabilityIds,
    expiresAt: new Date(input.nowMs + input.expiryHours * 60 * 60 * 1000).toISOString(),
  };
}

export function resolveAutomationAuthorizationPort(
  candidate: unknown
): AutomationAuthorizationPort | null {
  if (!candidate || typeof candidate !== 'object') return null;

  const port = candidate as Partial<AutomationAuthorizationPort>;
  return typeof port.read === 'function' &&
    typeof port.preview === 'function' &&
    typeof port.grant === 'function' &&
    typeof port.revoke === 'function'
    ? (candidate as AutomationAuthorizationPort)
    : null;
}

function resolveElectronAutomationAuthorizationApi(
  candidate: unknown
): ElectronAutomationAuthorizationApi | null {
  if (!candidate || typeof candidate !== 'object') return null;
  const api = candidate as Partial<ElectronAutomationAuthorizationApi>;
  return typeof api.listUnattendedGrants === 'function' &&
    typeof api.previewUnattended === 'function' &&
    typeof api.grantUnattended === 'function' &&
    typeof api.revokeUnattended === 'function'
    ? (candidate as ElectronAutomationAuthorizationApi)
    : null;
}

export function createElectronAutomationAuthorizationPort(
  candidate: unknown,
  context: {
    sessionId: string;
    project: AutomationProjectContext;
    capabilities: readonly AutomationAuthorizationCapability[];
    now?: () => number;
  }
): AutomationAuthorizationPort | null {
  const api = resolveElectronAutomationAuthorizationApi(candidate);
  if (!api || !context.sessionId.trim()) return null;

  const read = async (): Promise<AutomationAuthorizationSnapshot> => {
    const records = await api.listUnattendedGrants(context.sessionId);
    const availableByGrantKey = new Map(
      context.capabilities.map((capability) => [
        `${capability.automationId}:${capability.capability}`,
        capability,
      ])
    );
    const unrevoked = records.filter((record) => !record.revokedAt);
    const grants: AutomationAuthorizationGrant[] = records.map((record) => ({
      grantId: record.id,
      capabilityIds: [
        availableByGrantKey.get(`${record.automationId}:${record.capability}`)?.id ??
          `${record.automationId}:${record.capability}`,
      ],
      grantedAt: record.grantedAt,
      expiresAt: record.expiresAt,
      surfaces: record.surfaces ?? [],
      targets: record.targetKeys ?? [],
      origins: record.networkOrigins ?? [],
      createdBy: record.createdBy ?? 'unknown',
      policyVersion: record.policyVersion ?? 'legacy-unversioned',
      policyFingerprint: record.policyFingerprint ?? 'legacy-unversioned',
      ...(record.revokedAt ? { revokedAt: record.revokedAt } : {}),
      ...(record.inactiveReason ? { inactiveReason: record.inactiveReason } : {}),
    }));
    const activeRecords = records.filter((record) => record.active === true);
    const state = activeRecords.length > 0 ? 'active' : grants.length > 0 ? 'expired' : 'disabled';

    return {
      state,
      projectId: context.project.projectId,
      projectName: context.project.projectName,
      workspaceRoot: context.project.workspaceRoot,
      availableCapabilities: context.capabilities,
      grantedCapabilityIds: activeRecords.map(
        (record) =>
          availableByGrantKey.get(`${record.automationId}:${record.capability}`)?.id ??
          `${record.automationId}:${record.capability}`
      ),
      grants,
      revocationTargets: unrevoked.map((record) => ({
        id: record.id,
        label:
          availableByGrantKey.get(`${record.automationId}:${record.capability}`)?.label ??
          record.capability,
        grantIds: [record.id],
      })),
    };
  };

  return {
    read,
    preview: async (request) => {
      const previews: AutomationAuthorizationPreview[] = [];
      for (const capabilityId of request.capabilityIds) {
        const target = context.capabilities.find((capability) => capability.id === capabilityId);
        if (!target)
          throw new Error(`Unknown automation authorization capability: ${capabilityId}`);
        const preview = await api.previewUnattended({
          automationId: target.automationId,
          sessionId: context.sessionId,
          capability: target.capability,
          expiresAt: request.expiresAt,
        });
        previews.push({
          previewId: preview.previewId,
          capabilityId: target.id,
          automationId: preview.automationId,
          projectId: preview.projectId,
          workspaceRoot: preview.workspaceRoot,
          capability: preview.capability,
          surfaces: preview.surfaces,
          ruleKey: preview.ruleKey,
          targets: preview.targetKeys,
          origins: preview.networkOrigins,
          policyVersion: preview.policyVersion,
          policyFingerprint: preview.policyFingerprint,
          definitionFingerprint: preview.definitionFingerprint,
          previewFingerprint: preview.previewFingerprint,
          expiresAt: preview.expiresAt,
          previewExpiresAt: preview.previewExpiresAt,
        });
      }
      return previews;
    },
    grant: async (request) => {
      try {
        for (const previewId of request.previewIds) {
          await api.grantUnattended({
            previewId,
            expiresAt: request.expiresAt,
          });
        }
        return await read();
      } catch (error) {
        const snapshot = await read();
        throw new AutomationAuthorizationMutationError(
          error instanceof Error ? error.message : 'Unable to grant unattended authorization.',
          snapshot
        );
      }
    },
    revoke: async (grantId) => {
      await api.revokeUnattended(grantId, context.sessionId);
      return read();
    },
  };
}
