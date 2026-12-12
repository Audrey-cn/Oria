import type { RunOrchestratorPorts } from './run-orchestrator';

function unavailablePort(name: string): never {
  throw new Error(`RunOrchestrator dependency is not configured: ${name}.`);
}

export function createUnavailableRunOrchestratorPorts(): RunOrchestratorPorts {
  return {
    changeTracker: {
      async capture() {
        return unavailablePort('changeTracker.capture');
      },
    },
    contextEngine: {
      async buildContextPack() {
        return unavailablePort('contextEngine.buildContextPack');
      },
      renderContextPack() {
        return unavailablePort('contextEngine.renderContextPack');
      },
    },
    database: {
      async createMessage() {
        return unavailablePort('database.createMessage');
      },
    },
    usageTracker: {
      record() {
        return unavailablePort('usageTracker.record');
      },
    },
    modelSettings: {
      async get() {
        return unavailablePort('modelSettings.get');
      },
      async getRuntimeConfig() {
        return unavailablePort('modelSettings.getRuntimeConfig');
      },
    },
    toolRegistry: {
      setActiveSessionId() {
        return unavailablePort('toolRegistry.setActiveSessionId');
      },
      getActiveSessionId() {
        return unavailablePort('toolRegistry.getActiveSessionId');
      },
      setActiveWorkspaceContract() {
        return unavailablePort('toolRegistry.setActiveWorkspaceContract');
      },
      classifyRisk() {
        return unavailablePort('toolRegistry.classifyRisk');
      },
      async requestApprovalDetailed() {
        return unavailablePort('toolRegistry.requestApprovalDetailed');
      },
      async requestApprovalDetailedCancellable() {
        return unavailablePort('toolRegistry.requestApprovalDetailedCancellable');
      },
      async executeToolCallWithCallbacks() {
        return unavailablePort('toolRegistry.executeToolCallWithCallbacks');
      },
    },
    commandExecutor: {
      setActiveWorkspaceContract() {
        return unavailablePort('commandExecutor.setActiveWorkspaceContract');
      },
      cancelCommand() {
        return unavailablePort('commandExecutor.cancelCommand');
      },
    },
    subAgents: {
      setParentSessionId() {
        return unavailablePort('subAgents.setParentSessionId');
      },
      getParentSessionId() {
        return unavailablePort('subAgents.getParentSessionId');
      },
      subscribe() {
        return unavailablePort('subAgents.subscribe');
      },
      async cancelTasksForParentSession() {
        return unavailablePort('subAgents.cancelTasksForParentSession');
      },
    },
    async releaseCuaDriverRunSession() {
      return unavailablePort('releaseCuaDriverRunSession');
    },
  };
}
