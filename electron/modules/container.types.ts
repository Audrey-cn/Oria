/**
 * Service token registry — maps typed tokens to service interfaces.
 *
 * Each token is a unique symbol that carries a phantom type parameter so that
 * `container.get()` returns the correct TypeScript type automatically.
 *
 * ADDING A NEW SERVICE:
 *   1. Add a `ServiceToken<YourInterface>` here.
 *   2. Register a factory in `createDefaultContainer()` (container.ts).
 *   3. Add a `createXxxService()` factory function to the service module.
 */

import type { LogEntry, LoggerConfig, LogLevel } from './logger/types';
import type {
  WindowDeliveryResult,
  WindowEntry,
  WindowRegistration,
  WindowType,
} from './window-registry/types';

// ── Public service interfaces ─────────────────────────────────────────────

/** Minimal interface that the DI container exposes for LoggerService. */
export interface ILoggerService {
  configure(config: Partial<LoggerConfig>): LoggerConfig;
  getConfig(): LoggerConfig;
  log(level: LogLevel, message: string, module?: string, data?: unknown): void;
  createModuleLogger(moduleName: string): {
    debug: (message: string, data?: unknown) => void;
    info: (message: string, data?: unknown) => void;
    warn: (message: string, data?: unknown) => void;
    error: (message: string, data?: unknown) => void;
  };
  getEntries(level?: LogEntry['level'], limit?: number): LogEntry[];
  clear(): void;
}

/** Minimal interface that the DI container exposes for WindowRegistryService. */
export interface IWindowRegistryService {
  register(
    id: string,
    webContentsId: number,
    type: WindowType,
    sessionId?: string
  ): WindowRegistration;
  unregister(id: string, generation?: number): boolean;
  getBySessionId(sessionId: string): WindowEntry | undefined;
  getById(id: string): WindowEntry | undefined;
  getByWebContentsId(webContentsId: number): WindowEntry | undefined;
  isSessionAuthorized(webContentsId: number, sessionId: string): boolean;
  getAll(): WindowEntry[];
  sendToSession(sessionId: string, channel: string, ...args: unknown[]): WindowDeliveryResult;
  sendToSessionPerRecipient(
    sessionId: string,
    channel: string,
    argsFor: (recipient: WindowType) => readonly unknown[]
  ): WindowDeliveryResult;
  broadcast(channel: string, ...args: unknown[]): WindowDeliveryResult;
  updateSessionId(id: string, sessionId: string | undefined): void;
}

// ── Service tokens ────────────────────────────────────────────────────────

/**
 * A `ServiceToken<T>` is a unique symbol that carries the phantom type `T`.
 * The type parameter is only for compile-time inference — at runtime it is a
 * plain symbol.
 */
export type ServiceToken<_T> = { readonly __brand: unique symbol } & symbol;

function createToken<T>(description: string): ServiceToken<T> {
  return Symbol(description) as unknown as ServiceToken<T>;
}

/** Token for the Logger service. */
export const LoggerToken: ServiceToken<ILoggerService> = createToken<ILoggerService>('LoggerToken');

/** Token for the WindowRegistry service. */
export const WindowRegistryToken: ServiceToken<IWindowRegistryService> =
  createToken<IWindowRegistryService>('WindowRegistryToken');

// ── Layer 1 services ────────────────────────────────────────────────────────

/** Token for the ChangeTracker service. */
export const ChangeTrackerToken = createToken<unknown>('ChangeTrackerToken');

/** Token for the ContextEngine service. */
export const ContextEngineToken = createToken<unknown>('ContextEngineToken');

/** Token for the UsageTracker service. */
export const UsageTrackerToken = createToken<unknown>('UsageTrackerToken');

/** Token for the ModelSettings service. */
export const ModelSettingsToken = createToken<unknown>('ModelSettingsToken');

/** Token for the Database service. */
export const DatabaseToken = createToken<unknown>('DatabaseToken');

// ── Layer 2 services ────────────────────────────────────────────────────────

/** Token for the AgentBridge service. */
export const AgentBridgeToken = createToken<unknown>('AgentBridgeToken');

/** Token for the CommandExecutor service. */
export const CommandExecutorToken = createToken<unknown>('CommandExecutorToken');

/** Token for the SubAgentCoordinator service. */
export const SubAgentCoordinatorToken = createToken<unknown>('SubAgentCoordinatorToken');
