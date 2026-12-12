export const configuredProviderCases = Object.freeze([
  Object.freeze({ name: 'short-ok', kind: 'exact-text' }),
  Object.freeze({ name: 'normal-sentence', kind: 'normal-text' }),
  Object.freeze({ name: 'synthetic-pdf', kind: 'attachment' }),
  Object.freeze({ name: 'bounded-continuation', kind: 'continuation' }),
  Object.freeze({ name: 'workspace-edit-verify', kind: 'workspace-tool' }),
]);

const CONFIGURED_PROVIDER_READINESS_FIELDS = Object.freeze([
  'modelSettingsGet',
  'settingsReadable',
  'agentConfigure',
  'agentSendMessage',
  'databaseSessions',
  'databaseProjects',
  'toolApprovals',
  'filesystemAttachments',
]);

export function configuredProviderVerifierReadiness(snapshot) {
  const missing = CONFIGURED_PROVIDER_READINESS_FIELDS.filter(
    (field) => snapshot?.[field] !== true
  );
  return { ready: missing.length === 0, missing };
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function comparableTargets(targets) {
  if (!Array.isArray(targets)) return [];
  return targets.map((target) => ({
    kind: target?.kind,
    normalizedValue: target?.normalizedValue,
    access: target?.access,
  }));
}

export async function canonicalizeTemporaryDirectory(createdPath, realpathDirectory) {
  if (typeof createdPath !== 'string' || !createdPath) {
    throw new Error('Temporary directory path is required.');
  }
  const canonical = await realpathDirectory(createdPath);
  if (typeof canonical !== 'string' || !canonical) {
    throw new Error('Temporary directory canonicalization failed.');
  }
  return canonical;
}

export async function removeOwnedDirectoryAndAcknowledge(
  directory,
  { remove, access }
) {
  try {
    await remove(directory, { recursive: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') return false;
  }
  try {
    await access(directory);
    return false;
  } catch (error) {
    return error?.code === 'ENOENT';
  }
}

export async function cleanupOwnedRunResources(directory, { close, remove, access }) {
  let closeAcknowledged = true;
  try {
    await close();
  } catch {
    closeAcknowledged = false;
  }
  const removalAcknowledged = await removeOwnedDirectoryAndAcknowledge(directory, {
    remove,
    access,
  });
  return closeAcknowledged && removalAcknowledged;
}

export function buildWorkspaceToolContract({ sessionId, workspaceRoot, patch }) {
  const markerPath = `${workspaceRoot}/configured-provider-marker.txt`;
  return Object.freeze({
    sessionId,
    workspaceRoot,
    maxApprovals: 2,
    approvals: Object.freeze([
      Object.freeze({
        toolName: 'apply_patch',
        action: 'write',
        cwd: null,
        input: Object.freeze({ input: patch }),
        targets: Object.freeze([
          Object.freeze({ kind: 'tool', normalizedValue: 'apply_patch', access: 'write' }),
          Object.freeze({ kind: 'path', normalizedValue: markerPath, access: 'write' }),
        ]),
      }),
      Object.freeze({
        toolName: 'run_commands',
        action: 'execute',
        cwd: null,
        input: Object.freeze({ commands: Object.freeze(['node verify.mjs']) }),
        targets: Object.freeze([
          Object.freeze({ kind: 'tool', normalizedValue: 'run_commands', access: 'execute' }),
          Object.freeze({
            kind: 'command',
            normalizedValue: 'node verify.mjs',
            access: 'execute',
          }),
        ]),
      }),
    ]),
  });
}

export function evaluateWorkspaceToolApproval(request, contract, approvedToolCallIds) {
  const prior = Array.isArray(approvedToolCallIds) ? approvedToolCallIds : [];
  const expected = contract?.approvals?.[prior.length];
  const allowed = Boolean(
    expected &&
      prior.length < contract.maxApprovals &&
      typeof request?.toolCallId === 'string' &&
      !prior.includes(request.toolCallId) &&
      request.sessionId === contract.sessionId &&
      request.workspaceRoot === contract.workspaceRoot &&
      request.toolName === expected.toolName &&
      request.action === expected.action &&
      (request.cwd ?? null) === expected.cwd &&
      stableJson(request.input) === stableJson(expected.input) &&
      stableJson(comparableTargets(request.targets)) === stableJson(expected.targets)
  );
  return {
    allowed,
    action: allowed ? 'allow-once' : 'deny-stop',
    caseViolation: !allowed,
    ...(allowed ? { toolName: expected.toolName } : { errorCategory: 'approval-contract' }),
  };
}

export async function handleWorkspaceToolApprovalRequest(
  request,
  contract,
  approvedToolCallIds
) {
  return evaluateWorkspaceToolApproval(request, contract, approvedToolCallIds);
}

export function validateWorkspaceToolExecution({ approved, completed }) {
  if (!Array.isArray(approved) || !Array.isArray(completed)) return false;
  if (approved.length !== 2 || completed.length !== 2) return false;
  const expectedNames = ['apply_patch', 'run_commands'];
  return expectedNames.every((toolName, index) => {
    const approval = approved[index];
    const completion = completed[index];
    return (
      approval?.toolName === toolName &&
      completion?.toolName === toolName &&
      completion?.id === approval?.toolCallId &&
      (toolName !== 'run_commands' || completion.commandExitedZero === true)
    );
  });
}

export function isSuccessfulProviderText(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  return (
    !value.startsWith('Agent execution failed:') &&
    !/no assistant text was returned/i.test(value)
  );
}

export function projectNativeRunEvidenceEvent(event) {
  if (event?.kind === 'model-call') {
    return [
      {
        kind: 'model-call',
        status: event.status,
        input: {
          modelCallId: event.input?.modelCallId,
          phase: event.input?.phase,
          outcome: event.input?.outcome,
        },
      },
    ];
  }
  if (event?.eventType === 'run:complete') {
    return [
      {
        eventType: 'run:complete',
        kind: event.kind,
        status: event.status,
        runId: event.runId,
        input: { stopReason: event.input?.stopReason },
      },
    ];
  }
  if (event?.kind === 'error' || event?.status === 'error') {
    return [{ kind: 'error', status: 'error' }];
  }
  return [];
}

export function validateNativeRunEvidence(events, options = {}) {
  const records = Array.isArray(events) ? events : [];
  const starts = records.filter(
    (event) => event?.kind === 'model-call' && event?.input?.phase === 'start'
  );
  const completions = records.filter(
    (event) => event?.kind === 'model-call' && event?.input?.phase === 'complete'
  );
  const startIds = starts.map((event) => event?.input?.modelCallId).filter(Boolean);
  const uniqueStartIds = new Set(startIds);
  const completionById = new Map(
    completions.map((event) => [event?.input?.modelCallId, event])
  );
  const modelCalls = uniqueStartIds.size;
  const minCalls = options.expectedCalls ?? options.minCalls ?? 1;
  const maxCalls = options.expectedCalls ?? options.maxCalls ?? Number.POSITIVE_INFINITY;
  const callsOk =
    startIds.length === modelCalls &&
    completions.length === modelCalls &&
    modelCalls >= minCalls &&
    modelCalls <= maxCalls &&
    [...uniqueStartIds].every((id) => {
      const completed = completionById.get(id);
      return completed?.status === 'complete' && completed?.input?.outcome === 'success';
    });
  const terminalRecords = records.filter(
    (event) => event?.eventType === 'run:complete' && typeof event?.input?.stopReason === 'string'
  );
  const terminals = terminalRecords.filter(
    (event) =>
      event?.status === 'complete' &&
      event?.input?.stopReason === 'stop' &&
      typeof event?.runId === 'string'
  );
  const expectedTerminals = options.expectedTerminals ?? 1;
  const terminalsOk =
    terminalRecords.length > 0 &&
    terminalRecords.every(
      (event) =>
        event?.status === 'complete' &&
        event?.input?.stopReason === 'stop' &&
        typeof event?.runId === 'string'
    ) &&
    new Set(terminals.map((event) => event.runId)).size === expectedTerminals;
  const hasFailure = records.some(
    (event) => event?.kind === 'error' || event?.status === 'error'
  );
  return {
    ok: callsOk && terminalsOk && !hasFailure,
    modelCalls,
    modelCallEvidence: [
      ...starts.map((event) => ({
        phase: 'start',
        modelCallId: event.input.modelCallId,
      })),
      ...completions.map((event) => ({
        phase: 'complete',
        modelCallId: event.input.modelCallId,
        outcome: event.input.outcome,
      })),
    ],
  };
}

const REPORT_KEYS = new Set([
  'name',
  'kind',
  'ok',
  'source',
  'contentLength',
  'modelCalls',
  'toolCalls',
  'durationMs',
  'errorCategory',
]);

export function redactConfiguredProviderReport(input) {
  return Object.fromEntries(Object.entries(input).filter(([key]) => REPORT_KEYS.has(key)));
}

export function finalizeConfiguredProviderCase(input) {
  const modelCallEvidence = Array.isArray(input.modelCallEvidence)
    ? input.modelCallEvidence
    : [];
  const toolEvidence = Array.isArray(input.toolEvidence) ? input.toolEvidence : [];
  const cleanupValues =
    input.cleanup && typeof input.cleanup === 'object' ? Object.values(input.cleanup) : [];
  const cleanupOk = cleanupValues.length > 0 && cleanupValues.every((value) => value === true);
  const sourceOk = input.source === 'newcc-native';
  const assertionsOk = input.assertionsOk === true;
  const startedModelCallIds = new Set(
    modelCallEvidence
      .filter((event) => event?.phase === 'start' && typeof event?.modelCallId === 'string')
      .map((event) => event.modelCallId)
  );
  const completedModelCallIds = new Set(
    modelCallEvidence
      .filter(
        (event) =>
          event?.phase === 'complete' &&
          event?.outcome === 'success' &&
          typeof event?.modelCallId === 'string'
      )
      .map((event) => event.modelCallId)
  );
  const modelEvidenceOk =
    startedModelCallIds.size > 0 &&
    startedModelCallIds.size === completedModelCallIds.size &&
    [...startedModelCallIds].every((id) => completedModelCallIds.has(id));
  const toolCalls = new Set(
    toolEvidence.map((event, index) => event?.id || event?.toolUseId || `event-${index}`)
  ).size;
  const ok = assertionsOk && sourceOk && cleanupOk && modelEvidenceOk;
  const errorCategory = !cleanupOk
    ? 'cleanup'
    : !sourceOk
      ? 'source'
      : !assertionsOk
        ? input.errorCategory || 'assertion'
        : !modelEvidenceOk
          ? 'model-evidence'
          : undefined;

  return redactConfiguredProviderReport({
    name: input.name,
    kind: input.kind,
    ok,
    source: input.source,
    contentLength: Number.isFinite(input.contentLength) ? input.contentLength : 0,
    modelCalls: startedModelCallIds.size,
    toolCalls,
    durationMs: Number.isFinite(input.durationMs) ? input.durationMs : 0,
    ...(errorCategory ? { errorCategory } : {}),
  });
}
