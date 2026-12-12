import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createAgentApi } from '../../electron/preload-api/agent';
import { createCoreApi } from '../../electron/preload-api/core';

const declaration = ts.createSourceFile(
  'electron-api-agent.d.ts',
  fs.readFileSync(path.resolve('src/types/electron-api-agent.d.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true
);

function findProperty(name: string): ts.PropertySignature {
  let result: ts.PropertySignature | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isPropertySignature(node) && node.name.getText(declaration) === name) result = node;
    ts.forEachChild(node, visit);
  };
  visit(declaration);
  if (!result) throw new Error(`Missing agent declaration: ${name}`);
  return result;
}

describe('agent preload stream declaration contract', () => {
  it.each(['onStart', 'onDelta', 'onFinish', 'onError'])(
    'declares the exposed %s callback as required',
    (method) => {
      const api = createAgentApi({} as never);
      expect(api).toHaveProperty(method);
      expect(Boolean(findProperty(method).questionToken)).toBe(false);
    }
  );

  it.each(['onStreamText', 'onStreamEnd', 'onStreamError'])(
    'does not require the absent legacy %s callback',
    (method) => {
      const api = createAgentApi({} as never);
      expect(api).not.toHaveProperty(method);
      expect(Boolean(findProperty(method).questionToken)).toBe(true);
    }
  );

  it('requires the event fields provided by the preload stream contract', () => {
    expect(findProperty('onStart').getText(declaration)).toContain('runId: string');
    const delta = findProperty('onDelta').getText(declaration);
    expect(delta).toContain('delta: string');
    expect(delta).toContain('accumulated: string');
    expect(delta).not.toContain('text?:');
  });

  it('forwards modern lifecycle payloads and removes every subscribed listener', () => {
    const listeners = new Map<string, (event: unknown, data: unknown) => void>();
    const removeListener = vi.fn((channel: string) => listeners.delete(channel));
    const api = createAgentApi({
      on: (channel: string, callback: (event: unknown, data: unknown) => void) =>
        listeners.set(channel, callback),
      removeListener,
    } as never);
    const callback = vi.fn();
    const dispose = [
      api.onStart(callback),
      api.onDelta(callback),
      api.onFinish(callback),
      api.onError(callback),
    ];
    const events = [
      ['agent:start', { sessionId: 's1', runId: 'r1' }],
      ['agent:delta', { sessionId: 's1', delta: 'Hi', accumulated: 'Hi' }],
      ['agent:finish', { sessionId: 's1', content: 'Hi' }],
      ['agent:error', { sessionId: 's1', error: 'Failed' }],
    ] as const;

    for (const [channel, payload] of events) {
      listeners.get(channel)?.({}, payload);
      expect(callback).toHaveBeenLastCalledWith(payload);
    }
    dispose.forEach((unsubscribe) => unsubscribe());
    expect(listeners.size).toBe(0);
    expect(removeListener).toHaveBeenCalledTimes(4);
  });
});

describe('retired core IPC contract', () => {
  it('does not expose commit-message generation to the renderer', () => {
    expect(createCoreApi({} as never)).not.toHaveProperty('generateCommitMessage');
    const coreTypes = fs.readFileSync(path.resolve('src/types/electron-api-core.d.ts'), 'utf8');
    expect(coreTypes).not.toContain('generateCommitMessage');
  });
});
