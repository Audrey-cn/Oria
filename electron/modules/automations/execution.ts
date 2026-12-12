import { randomUUID } from 'crypto';
import { databaseService } from '../../services/database';
import { agentBridgeService } from '../agent-bridge';
import { modelSettingsService } from '../model-settings';
import { toolRegistryService } from '../tool-registry';
import { getDefaultSessionWorkspaceAuthority } from '../workspace-authority/default';
import type { PermissionTarget } from '../execution-policy';
import type { TrustedCommandStdin } from '../command-executor';
import { executeApprovedAutomationCommand } from './approved-execution';
import { promptFingerprint } from './unattended-binding';
import type {
  AutomationExecutionFailureCode,
  AutomationItem,
  AutomationRunSource,
  AutomationStatus,
  ManualAutomationExecutionContext,
} from './types';

export type AutomationExecutionResult = {
  output: string;
  status: AutomationStatus;
  sessionId?: string;
  error?: string;
  errorCode?: AutomationExecutionFailureCode;
  authorizationReason?: string;
};

export type TrustedAutomationExecutionContext = ManualAutomationExecutionContext & {
  /** Main-derived file entry identities carried into the exact Tool Registry request. */
  permissionTargets?: PermissionTarget[];
  trustedCommandStdin?: TrustedCommandStdin;
};

export async function runShellCommand(
  command: string,
  context: TrustedAutomationExecutionContext,
  source: AutomationRunSource
): Promise<AutomationExecutionResult> {
  try {
    const result = await executeApprovedAutomationCommand(command, context, source);
    if (result.error || result.exitCode !== 0) {
      return {
        status: 'error',
        output: result.stdout.trim(),
        error: result.error || `Exit code ${result.exitCode}`,
        errorCode: result.needsAuthorization
          ? ('automation_needs_authorization' as const)
          : result.exitCode === null
            ? ('automation_execution_not_approved' as const)
            : ('automation_execution_failed' as const),
        ...(result.authorizationReason ? { authorizationReason: result.authorizationReason } : {}),
      };
    }
    return {
      status: 'success',
      output: [result.stdout, result.stderr].filter(Boolean).join('\n').trim(),
    };
  } catch (error) {
    return {
      status: 'error',
      output: '',
      error: error instanceof Error ? error.message : String(error),
      errorCode: 'automation_execution_failed',
    };
  }
}

export async function runAgentPrompt(
  agentPrompt: string,
  context: ManualAutomationExecutionContext,
  source: AutomationRunSource,
  job: AutomationItem,
  persistThreadId: (sessionId: string) => Promise<void>
): Promise<AutomationExecutionResult> {
  let sessionId = context.sessionId;
  try {
    if (source !== 'manual') {
      if (!context.projectId || !context.automationId || !context.runId) {
        return {
          status: 'error',
          output: '',
          error: 'Scheduled Agent prompt is missing its trusted automation owner.',
          errorCode: 'automation_needs_authorization',
          authorizationReason: 'automation.owner-missing',
        };
      }
      const promptHash = promptFingerprint(agentPrompt);
      const launchInput = { automationId: context.automationId, promptFingerprint: promptHash };
      const launchToolCallId = `automation-agent-prompt:${context.runId}:${randomUUID()}`;
      const launchApproval = await toolRegistryService.requestApprovalForExecution(
        context.sessionId,
        'automation_subagent_prompt',
        launchInput,
        {
          runId: context.runId,
          requestId: `permission:${launchToolCallId}`,
          toolCallId: launchToolCallId,
          workspaceRoot: context.workspaceRoot,
          source: 'automation',
          environment: 'local',
          projectId: context.projectId,
          automationId: context.automationId,
          additionalTargets: [
            {
              kind: 'resource',
              value: `automation:${context.automationId}`,
              normalizedValue: `automation:${context.automationId}`,
              access: 'execute',
            },
            {
              kind: 'resource',
              value: `agent-prompt:${promptHash}`,
              normalizedValue: `agent-prompt:${promptHash}`,
              access: 'execute',
            },
          ],
        }
      );
      if (
        !launchApproval.approved ||
        !launchApproval.authorizedExecution ||
        !launchApproval.authorizationClaims
      ) {
        return {
          status: 'error',
          output: '',
          error: launchApproval.detail ?? 'Scheduled Agent prompt needs exact authorization.',
          errorCode: 'automation_needs_authorization',
          authorizationReason:
            launchApproval.decision?.ruleId ?? 'agent-prompt.launch-needs-authorization',
        };
      }
      const launchReceipt = toolRegistryService.consumeAuthorizedExecution(
        launchApproval.authorizedExecution,
        launchApproval.authorizationClaims
      );
      if (
        !launchReceipt ||
        !toolRegistryService.consumeVerifiedExecution(
          launchReceipt,
          launchApproval.authorizationClaims,
          'automation_subagent_prompt',
          launchInput,
          context.workspaceRoot
        )
      ) {
        return {
          status: 'error',
          output: '',
          error: 'Scheduled Agent prompt authorization did not match the actual launch.',
          errorCode: 'automation_needs_authorization',
          authorizationReason: 'agent-prompt.launch-token-mismatch',
        };
      }
    }
    const needsConfiguredModel =
      !job.modelProvider ||
      !job.modelName ||
      !job.modelIntelligence ||
      !job.modelSpeed ||
      !job.modelThinkingMode;
    const configured = needsConfiguredModel ? await modelSettingsService.get() : undefined;
    const modelProvider = job.modelProvider ?? configured?.modelProvider;
    const modelName = job.modelName ?? configured?.modelName;
    const modelIntelligence = job.modelIntelligence ?? configured?.modelIntelligence;
    const modelSpeed = job.modelSpeed ?? configured?.modelSpeed;
    const modelThinkingMode = job.modelThinkingMode ?? configured?.modelThinkingMode;
    const hasRequestModel = Boolean(job.modelProvider || job.modelName);
    const hasModelPreferences = Boolean(modelIntelligence || modelSpeed || modelThinkingMode);
    if (job.threadMode === 'new-thread' || job.threadMode === 'continue-thread') {
      sessionId = await resolveAutomationThread(job, context, persistThreadId);
    }
    const request = {
      message: agentPrompt,
      sessionId,
      mode: 'code' as const,
      ...(modelProvider ? { modelProvider } : {}),
      ...(modelName ? { modelName } : {}),
      ...(modelProvider || modelName
        ? { modelSelectionSource: hasRequestModel ? ('request' as const) : ('settings' as const) }
        : {}),
      ...(hasModelPreferences
        ? {
            modelPreferences: {
              intelligence: modelIntelligence ?? 'standard',
              speed: modelSpeed ?? 'standard',
              thinking: modelThinkingMode ?? 'auto',
            },
          }
        : {}),
    };
    const response =
      source === 'manual'
        ? await agentBridgeService.sendMessage(request)
        : await agentBridgeService.sendAutomationMessage(request, {
            projectId: context.projectId!,
            automationId: context.automationId!,
            runId: context.runId!,
          });
    const output = response?.content ?? '';
    return {
      status: 'success',
      output: output.slice(0, 6000),
      sessionId,
    };
  } catch (error) {
    return {
      status: 'error',
      output: '',
      sessionId,
      error: error instanceof Error ? error.message : String(error),
      errorCode: 'automation_execution_failed',
    };
  }
}

async function resolveAutomationThread(
  job: AutomationItem,
  context: ManualAutomationExecutionContext,
  persistThreadId: (sessionId: string) => Promise<void>
): Promise<string> {
  const authority = getDefaultSessionWorkspaceAuthority();
  const owner = await authority.acquireStartupLease(context.sessionId);
  try {
    const workspace = owner.workspace;
    if (
      workspace.workspaceKind !== 'project' ||
      !workspace.projectId ||
      workspace.workspaceRoot !== context.workspaceRoot ||
      (context.projectId && context.projectId !== workspace.projectId)
    ) {
      throw new Error('Automation thread requires the authorized project workspace.');
    }

    const persistentThreadId = job.threadMode === 'continue-thread' ? job.persistentThreadId : null;
    if (persistentThreadId) {
      const thread = await authority.resolve(persistentThreadId);
      if (
        thread.projectId !== workspace.projectId ||
        thread.workspaceRoot !== workspace.workspaceRoot
      ) {
        throw new Error('Automation thread no longer matches the authorized project workspace.');
      }
      return persistentThreadId;
    }

    const sessionId = randomUUID();
    await databaseService.createSession({
      id: sessionId,
      title: job.name,
      description: job.description,
      mode: 'agent',
      project_id: workspace.projectId,
      workspace_root: workspace.workspaceRoot,
      workspace_kind: 'project',
      // A managed worktree has one root session. Its child sessions inherit that binding.
      ...(workspace.worktreeBindingId
        ? {
            session_kind: 'subagent',
            parent_session_id: workspace.inheritedFromSessionId ?? context.sessionId,
          }
        : {}),
    });
    if (job.threadMode === 'continue-thread') await persistThreadId(sessionId);
    return sessionId;
  } finally {
    owner.release();
  }
}
