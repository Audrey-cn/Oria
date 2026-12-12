import { describe, it, expect } from 'vitest';
import { computePromptPrefix } from './immutable-prefix';

const tools = [
  { name: 'read', description: 'read a file', inputSchema: { type: 'object' } },
  { name: 'write', description: 'write a file', inputSchema: { type: 'object' } },
];

describe('computePromptPrefix', () => {
  it('is deterministic for the same inputs', () => {
    const a = computePromptPrefix('sys', tools);
    const b = computePromptPrefix('sys', tools);
    expect(a.digest).toBe(b.digest);
    expect(a.toolCount).toBe(2);
  });

  it('is stable regardless of tool order', () => {
    const a = computePromptPrefix('sys', tools);
    const b = computePromptPrefix('sys', [tools[1], tools[0]]);
    expect(a.digest).toBe(b.digest);
  });

  it('is stable when same-name schema variants arrive in a different order', () => {
    const variantA = {
      name: 'read',
      description: 'read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    };
    const variantB = {
      name: 'read',
      description: 'read a directory listing',
      inputSchema: { type: 'object', properties: { dir: { type: 'string' } } },
    };
    expect(computePromptPrefix('sys', [variantA, variantB]).digest).toBe(
      computePromptPrefix('sys', [variantB, variantA]).digest
    );
  });

  it('canonicalizes schema key order', () => {
    const base = {
      name: 'read',
      description: 'read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    };
    const reordered = {
      name: 'read',
      description: 'read a file',
      inputSchema: { properties: { path: { type: 'string' } }, type: 'object' },
    };
    expect(computePromptPrefix('sys', [reordered]).digest).toBe(
      computePromptPrefix('sys', [base]).digest
    );
  });

  it('changes when the system prompt or tools change', () => {
    const base = computePromptPrefix('sys', tools);
    expect(computePromptPrefix('other', tools).digest).not.toBe(base.digest);
    expect(computePromptPrefix('sys', [tools[0]]).digest).not.toBe(base.digest);
  });
});
