import { describe, it, expect } from 'vitest';
import {
  classifyTier,
  routeStrategyModel,
  relativeTokenWeight,
  readStrategyOverrides,
  writeStrategyOverrides,
} from '@/shared/ui/model-selector/modelStrategyHints';
import { classifyModelTier } from '@electron/modules/agent-bridge/model-router';

describe('modelStrategyHints (renderer mirror)', () => {
  it('classifyTier matches the backend classifier (no drift)', () => {
    for (const m of [
      'claude-3-haiku',
      'gpt-4o-mini',
      'qwen2.5:7b',
      'claude-sonnet-4',
      'gpt-4o',
      'claude-opus-4',
      'deepseek-reasoner',
      'llama3.1:70b',
      '',
    ]) {
      expect(classifyTier(m)).toBe(classifyModelTier(m));
    }
  });

  it('routes a strategy to its ideal tier within available models', () => {
    const models = ['claude-3-haiku', 'claude-sonnet-4', 'claude-opus-4'];
    expect(routeStrategyModel('fast', models, 'claude-sonnet-4').modelId).toBe('claude-3-haiku');
    expect(routeStrategyModel('deep', models, 'claude-sonnet-4').modelId).toBe('claude-opus-4');
    expect(routeStrategyModel('balanced', models, 'claude-opus-4').modelId).toBe('claude-sonnet-4');
  });

  it('marks changed=false when the current model already fits', () => {
    const r = routeStrategyModel('fast', ['gemma3:4b', 'gemma4'], 'gemma3:4b');
    expect(r.changed).toBe(false);
  });

  it('uses a nearest tier (changed + nearest) when the ideal is absent', () => {
    const r = routeStrategyModel('deep', ['claude-3-haiku', 'claude-sonnet-4'], 'claude-3-haiku');
    expect(r.modelId).toBe('claude-sonnet-4');
    expect(r.nearest).toBe(true);
    expect(r.changed).toBe(true);
  });

  it('weights increase fast < balanced < deep', () => {
    expect(relativeTokenWeight('fast')).toBeLessThan(relativeTokenWeight('balanced'));
    expect(relativeTokenWeight('balanced')).toBeLessThan(relativeTokenWeight('deep'));
  });

  it('an override wins over the tier heuristic when available', () => {
    const r = routeStrategyModel('fast', ['haiku', 'opus'], 'haiku', { fast: 'opus' });
    expect(r.modelId).toBe('opus');
  });
});

describe('strategy override persistence', () => {
  const installLocalStorage = (seed: Record<string, string> = {}) => {
    const store: Record<string, string> = { ...seed };
    // vitest 5 jsdom defines globalThis.localStorage as getter-only — assign via defineProperty.
    Object.defineProperty(globalThis as unknown as { localStorage: Storage }, 'localStorage', {
      value: {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => {
          store[k] = v;
        },
        removeItem: (k: string) => {
          delete store[k];
        },
        clear: () => {},
        key: () => null,
        length: 0,
      } as Storage,
      configurable: true,
      writable: true,
    });
  };
  const uninstall = () => {
    delete (globalThis as unknown as { localStorage?: Storage }).localStorage;
  };

  it('round-trips overrides through localStorage', () => {
    installLocalStorage();
    writeStrategyOverrides({ deep: 'opus', fast: 'haiku' });
    expect(readStrategyOverrides()).toEqual({ deep: 'opus', fast: 'haiku' });
    uninstall();
  });

  it('sanitizes invalid stored values', () => {
    installLocalStorage({
      'newcc.strategyModelOverrides': JSON.stringify({ deep: 123, balanced: 'sonnet', junk: 'x' }),
    });
    expect(readStrategyOverrides()).toEqual({ balanced: 'sonnet' });
    uninstall();
  });

  it('returns {} and no-ops when localStorage is unavailable', () => {
    uninstall();
    expect(readStrategyOverrides()).toEqual({});
    expect(() => writeStrategyOverrides({ fast: 'x' })).not.toThrow();
  });
});
