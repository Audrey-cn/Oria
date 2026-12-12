import { describe, expect, it, vi } from 'vitest';
import { ServiceContainer, createDefaultContainer } from '../../electron/modules/container';
import {
  type ServiceToken,
  type ILoggerService,
  type IWindowRegistryService,
  LoggerToken,
  WindowRegistryToken,
} from '../../electron/modules/container.types';
import { createLoggerService } from '../../electron/modules/logger/service';
import {
  createWindowRegistryService,
  windowRegistryService,
} from '../../electron/modules/window-registry/service';

// ── Helper: create a fresh typed token for isolated tests ───────────────

function createTestToken<T>(description: string): ServiceToken<T> {
  return Symbol(description) as unknown as ServiceToken<T>;
}

// ── Container: lazy initialization ──────────────────────────────────────

describe('ServiceContainer', () => {
  it('creates instances lazily (factory not called until get)', () => {
    const container = new ServiceContainer();
    let callCount = 0;
    const token = createTestToken<number>('lazy-test');

    container.register(token, () => {
      callCount++;
      return 42;
    });

    // Factory should not have been called yet
    expect(callCount).toBe(0);

    // Now trigger it
    const value = container.get(token);
    expect(value).toBe(42);
    expect(callCount).toBe(1);
  });

  // ── Container: singleton behaviour ─────────────────────────────────────

  it('returns the same instance on repeated get (singleton behavior)', () => {
    const container = new ServiceContainer();
    const token = createTestToken<object>('singleton-test');

    container.register(token, () => ({ id: Math.random() }));

    const first = container.get(token);
    const second = container.get(token);

    expect(first).toBe(second); // same reference
  });

  // ── Container: throws on unknown token ─────────────────────────────────

  it('throws when getting an unregistered token', () => {
    const container = new ServiceContainer();
    const unknownToken = createTestToken<void>('unknown');

    expect(() => container.get(unknownToken)).toThrow(/no factory registered/i);
  });

  // ── Container: has() correctly reports registrations ────────────────────

  it('has() returns true for registered tokens and false otherwise', () => {
    const container = new ServiceContainer();
    const token = createTestToken<string>('has-test');
    const unknownToken = createTestToken<string>('unknown');

    expect(container.has(token)).toBe(false);
    expect(container.has(unknownToken)).toBe(false);

    container.register(token, () => 'hello');

    expect(container.has(token)).toBe(true);
    expect(container.has(unknownToken)).toBe(false);
  });

  // ── Container: has() returns true after instance is cached ──────────────

  it('has() returns true after instance is cached by get()', () => {
    const container = new ServiceContainer();
    const token = createTestToken<string>('cached-test');

    container.register(token, () => 'cached');
    container.get(token);

    expect(container.has(token)).toBe(true);
  });

  // ── Container: override replaces a registration ────────────────────────

  it('override() replaces an existing factory and clears the cached instance', () => {
    const container = new ServiceContainer();
    const token = createTestToken<string>('override-test');

    container.register(token, () => 'original');
    expect(container.get(token)).toBe('original');

    // Override with new factory
    container.override(token, () => 'replaced');
    expect(container.get(token)).toBe('replaced');
  });

  // ── Container: dependency injection via container parameter ─────────────

  it('passes the container to factories so they can resolve dependencies', () => {
    const container = new ServiceContainer();
    const depToken = createTestToken<string>('dep');
    const consumerToken = createTestToken<{ prefix: string }>('consumer');

    container.register(depToken, () => 'hello');
    container.register(consumerToken, (c) => ({ prefix: c.get(depToken) }));

    const consumer = container.get(consumerToken) as { prefix: string };
    expect(consumer.prefix).toBe('hello');
  });

  // ── Container: register() is chainable ─────────────────────────────────

  it('register() returns the container for chaining', () => {
    const container = new ServiceContainer();
    const result = container.register(createTestToken<void>('chain'), () => {});

    expect(result).toBe(container);
  });

  // ── Container: override() is chainable ─────────────────────────────────

  it('override() returns the container for chaining', () => {
    const container = new ServiceContainer();
    const token = createTestToken<void>('override-chain');
    container.register(token, () => {});

    const result = container.override(token, () => {});
    expect(result).toBe(container);
  });
});

// ── createDefaultContainer ──────────────────────────────────────────────

// Mock electron for tests that use createDefaultContainer (which require()s
// modules that import from 'electron').
vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp/test-logs',
  },
  BrowserWindow: class {
    static fromWebContents() {
      return null;
    }
  },
  webContents: {
    fromId() {
      return null;
    },
  },
}));

describe('createDefaultContainer', () => {
  it('can import the MCP service when a partial Electron mock omits safeStorage', async () => {
    const { mcpHostService } = await import('../../electron/modules/mcp/service');

    expect(typeof mcpHostService.getConnections).toBe('function');
  });

  it('returns a ServiceContainer instance', () => {
    const container = createDefaultContainer();
    expect(container).toBeInstanceOf(ServiceContainer);
  });

  it('has LoggerToken registered', () => {
    const container = createDefaultContainer();
    expect(container.has(LoggerToken)).toBe(true);
  });

  it('has WindowRegistryToken registered', () => {
    const container = createDefaultContainer();
    expect(container.has(WindowRegistryToken)).toBe(true);
  });

  it('resolves LoggerToken to an object satisfying ILoggerService', () => {
    const container = createDefaultContainer();
    const logger: ILoggerService = container.get(LoggerToken);

    // Verify core methods exist and are callable
    expect(typeof logger.configure).toBe('function');
    expect(typeof logger.getConfig).toBe('function');
    expect(typeof logger.log).toBe('function');
    expect(typeof logger.createModuleLogger).toBe('function');
    expect(typeof logger.getEntries).toBe('function');
    expect(typeof logger.clear).toBe('function');
  });

  it('resolves WindowRegistryToken to an object satisfying IWindowRegistryService', () => {
    const container = createDefaultContainer();
    const registry: IWindowRegistryService = container.get(WindowRegistryToken);

    // Verify core methods exist and are callable
    expect(typeof registry.register).toBe('function');
    expect(typeof registry.unregister).toBe('function');
    expect(typeof registry.getBySessionId).toBe('function');
    expect(typeof registry.getById).toBe('function');
    expect(typeof registry.getAll).toBe('function');
    expect(typeof registry.sendToSession).toBe('function');
    expect(typeof registry.broadcast).toBe('function');
    expect(typeof registry.updateSessionId).toBe('function');
  });

  it('uses the same WindowRegistry instance as production window registration', () => {
    const container = createDefaultContainer();

    expect(container.get(WindowRegistryToken)).toBe(windowRegistryService);
  });

  it('returns the same instance on repeated get (singleton)', () => {
    const container = createDefaultContainer();
    const first = container.get(LoggerToken);
    const second = container.get(LoggerToken);
    expect(first).toBe(second);
  });
});

// ── Factory functions (standalone) ──────────────────────────────────────

describe('Factory functions', () => {
  it('createLoggerService() returns a usable logger', () => {
    const logger = createLoggerService();

    // Should not throw
    logger.log('info', 'test message');
    logger.log('warn', 'another message', 'test-module');

    const entries = logger.getEntries();
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(entries[0].level).toBe('info');
    expect(entries[0].message).toBe('test message');
  });

  it('createLoggerService() creates independent instances', () => {
    const logger1 = createLoggerService();
    const logger2 = createLoggerService();

    logger1.log('error', 'only in logger1');
    expect(logger1.getEntries().length).toBe(1);
    expect(logger2.getEntries().length).toBe(0);
  });

  it('createWindowRegistryService() returns a usable registry', () => {
    const registry = createWindowRegistryService();

    registry.register('win-1', 100, 'main', 'session-abc');
    const entry = registry.getById('win-1');

    expect(entry).toBeDefined();
    expect(entry!.id).toBe('win-1');
    expect(entry!.webContentsId).toBe(100);
    expect(entry!.sessionId).toBe('session-abc');
  });

  it('createWindowRegistryService() creates independent instances', () => {
    const registry1 = createWindowRegistryService();
    const registry2 = createWindowRegistryService();

    registry1.register('w1', 1, 'main');
    expect(registry1.getAll()).toHaveLength(1);
    expect(registry2.getAll()).toHaveLength(0);
  });
});
