/**
 * Dependency Injection Container for New CC.
 *
 * Provides lazy-initialised, singleton-scoped service resolution via typed
 * tokens. Factories are only invoked on the first `get()` for a given token,
 * and the resulting instance is cached for all subsequent lookups.
 *
 * Usage:
 *   import { createDefaultContainer, LoggerToken } from './container';
 *   const container = createDefaultContainer();
 *   const logger = container.get(LoggerToken);   // type: ILoggerService
 */

import {
  type ServiceToken,
  LoggerToken,
  WindowRegistryToken,
  ChangeTrackerToken,
  ContextEngineToken,
  UsageTrackerToken,
  ModelSettingsToken,
  DatabaseToken,
  AgentBridgeToken,
  CommandExecutorToken,
  SubAgentCoordinatorToken,
} from './container.types';
import { createLoggerService } from './logger/service';
import { windowRegistryService } from './window-registry/service';
import { changeTrackerService } from './change-tracker/service';
import { contextEngineService } from './context-engine/service';
import { usageTrackerService } from './usage-tracker/service';
import { modelSettingsService } from './model-settings/service';
import { databaseService } from '../services/database';
import { agentBridgeService } from './agent-bridge/service';
import { commandExecutorService } from './command-executor/service';
import { subAgentCoordinator } from './agent-bridge/sub-agent/coordinator';

// Re-export tokens & types for convenience
export {
  LoggerToken,
  WindowRegistryToken,
  ChangeTrackerToken,
  ContextEngineToken,
  UsageTrackerToken,
  ModelSettingsToken,
  DatabaseToken,
  AgentBridgeToken,
  CommandExecutorToken,
  SubAgentCoordinatorToken,
} from './container.types';
export type { ILoggerService, IWindowRegistryService, ServiceToken } from './container.types';

// ── Container ────────────────────────────────────────────────────────────

type Factory<T> = (container: ServiceContainer) => T;

export class ServiceContainer {
  private readonly factories = new Map<symbol, Factory<unknown>>();
  private readonly instances = new Map<symbol, unknown>();

  /**
   * Register a factory for the given token. The factory will be called at most
   * once (on the first `get`); the return value is then cached.
   */
  register<T>(token: ServiceToken<T>, factory: Factory<T>): this {
    this.factories.set(token as unknown as symbol, factory);
    return this;
  }

  /**
   * Retrieve the service instance for the given token.
   *
   * - If the factory has not yet been called, it will be invoked now (lazy init).
   * - Subsequent calls return the same cached instance (singleton scope).
   * - Throws if the token has never been registered.
   */
  get<T>(token: ServiceToken<T>): T {
    const key = token as unknown as symbol;

    // Return cached instance if available
    if (this.instances.has(key)) {
      return this.instances.get(key) as T;
    }

    // Look up factory
    const factory = this.factories.get(key);
    if (!factory) {
      throw new Error(
        `ServiceContainer: no factory registered for token "${key.description ?? String(key)}"`
      );
    }

    // Create, cache, and return
    const instance = factory(this);
    this.instances.set(key, instance);
    return instance as T;
  }

  /** Returns true if a factory (or instance) has been registered for the token. */
  has<T>(token: ServiceToken<T>): boolean {
    const key = token as unknown as symbol;
    return this.factories.has(key) || this.instances.has(key);
  }

  /**
   * Overwrite an existing registration — primarily useful for tests that want
   * to inject a mock implementation.
   */
  override<T>(token: ServiceToken<T>, factory: Factory<T>): this {
    const key = token as unknown as symbol;
    this.factories.set(key, factory);
    this.instances.delete(key); // clear cached instance so the new factory runs
    return this;
  }
}

// ── Default container wiring ──────────────────────────────────────────────

/**
 * Create a `ServiceContainer` pre-wired with all default service factories in
 * the correct dependency order (dependencies are registered before dependants,
 * though the lazy-init model means order only matters for readability).
 */
export function createDefaultContainer(): ServiceContainer {
  const container = new ServiceContainer();

  // ── Layer 0: no dependencies ─────────────────────────────────────────
  container.register(LoggerToken, () => createLoggerService());

  container.register(WindowRegistryToken, () => windowRegistryService);

  // ── Layer 1: depends on Logger ─────────────────────────────────────────
  container.register(ChangeTrackerToken, () => changeTrackerService);
  container.register(ContextEngineToken, () => contextEngineService);
  container.register(UsageTrackerToken, () => usageTrackerService);
  container.register(ModelSettingsToken, () => modelSettingsService);
  container.register(DatabaseToken, () => databaseService);

  // ── Layer 2: agent-bridge and execution services ───────────────────────
  container.register(AgentBridgeToken, () => agentBridgeService);
  container.register(CommandExecutorToken, () => commandExecutorService);
  container.register(SubAgentCoordinatorToken, () => subAgentCoordinator);

  // ── Future layers ─────────────────────────────────────────────────────
  // Each new service gets a token in container.types.ts and a factory here.

  return container;
}

// ── Default container instance ──────────────────────────────────────────────

/** The singleton container instance, initialized lazily on first access. */
let defaultContainer: ServiceContainer | null = null;

/**
 * Get or create the default container instance.
 * This is the main entry point for service resolution.
 */
export function getDefaultContainer(): ServiceContainer {
  if (!defaultContainer) {
    defaultContainer = createDefaultContainer();
  }
  return defaultContainer;
}

/**
 * Reset the default container (for testing).
 * After calling this, the next call to getDefaultContainer() will create a fresh instance.
 */
export function resetDefaultContainer(): void {
  defaultContainer = null;
}

// ── Convenience getters ─────────────────────────────────────────────────────
// These are short-hand functions that resolve from the default container.
// Each getter is lazy — the service is only created on first call.

export function getLoggerService(): import('./container.types').ILoggerService {
  return getDefaultContainer().get(LoggerToken);
}

export function getWindowRegistryService() {
  return getDefaultContainer().get(WindowRegistryToken);
}

export function getChangeTrackerService() {
  return getDefaultContainer().get(
    ChangeTrackerToken
  ) as typeof import('./change-tracker/service').changeTrackerService;
}

export function getContextEngineService() {
  return getDefaultContainer().get(
    ContextEngineToken
  ) as import('./context-engine/service').ContextEngineService;
}

export function getUsageTrackerService() {
  return getDefaultContainer().get(
    UsageTrackerToken
  ) as typeof import('./usage-tracker/service').usageTrackerService;
}

export function getModelSettingsService() {
  return getDefaultContainer().get(
    ModelSettingsToken
  ) as typeof import('./model-settings/service').modelSettingsService;
}

export function getDatabaseService() {
  return getDefaultContainer().get(DatabaseToken) as import('../services/database').DatabaseService;
}

export function getAgentBridgeService() {
  return getDefaultContainer().get(
    AgentBridgeToken
  ) as import('./agent-bridge/service').AgentBridgeService;
}

export function getCommandExecutorService() {
  return getDefaultContainer().get(
    CommandExecutorToken
  ) as import('./command-executor/service').CommandExecutorService;
}

export function getSubAgentCoordinator() {
  return getDefaultContainer().get(
    SubAgentCoordinatorToken
  ) as import('./agent-bridge/sub-agent/coordinator').SubAgentCoordinator;
}
