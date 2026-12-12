import { describe, it, expect } from 'vitest';
import { repairToolInput } from './tool-call-repair';
import { capText } from './token-economy';
import { applyHistoryHygiene } from './request-history-hygiene';
import type { CoreModelMessage } from '../ports/model-client';

describe('repairToolInput', () => {
  it('passes through a plain object', () => {
    expect(repairToolInput({ path: 'a.txt' })).toEqual({ path: 'a.txt' });
  });
  it('parses a JSON string', () => {
    expect(repairToolInput('{"path":"a.txt"}')).toEqual({ path: 'a.txt' });
  });
  it('unwraps a sole wrapper key (object)', () => {
    expect(repairToolInput({ arguments: { path: 'a.txt' } })).toEqual({ path: 'a.txt' });
  });
  it('unwraps a sole wrapper key (stringified)', () => {
    expect(repairToolInput({ input: '{"q":1}' })).toEqual({ q: 1 });
  });
  it('rejects non-objects and bad JSON', () => {
    expect(repairToolInput('not json')).toBeUndefined();
    expect(repairToolInput(42)).toBeUndefined();
    expect(repairToolInput(['a'])).toBeUndefined();
  });
});

describe('capText', () => {
  it('leaves short text untouched', () => {
    const r = capText('hello', 100);
    expect(r.truncated).toBe(false);
    expect(r.text).toBe('hello');
  });
  it('truncates long text with a head+tail+marker', () => {
    const long = 'A'.repeat(500) + 'Z'.repeat(500);
    const r = capText(long, 200);
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThan(long.length);
    expect(r.text).toContain('truncated by token-economy');
    expect(r.text.startsWith('A')).toBe(true);
    expect(r.text.endsWith('Z')).toBe(true);
  });
});

describe('applyHistoryHygiene', () => {
  function toolMsg(output: string): CoreModelMessage {
    return { role: 'tool', toolResults: [{ toolCallId: 't', toolName: 'read', output }] };
  }
  it('keeps recent tool results full and digests older ones', () => {
    const big = 'x'.repeat(1000);
    const messages: CoreModelMessage[] = [
      { role: 'user', text: 'go' },
      toolMsg(big), // old → digested
      toolMsg(big), // old → digested
      toolMsg(big), // recent → kept
      toolMsg(big), // recent → kept
    ];
    const out = applyHistoryHygiene(messages, {
      keepRecentToolMessages: 2,
      digestChars: 50,
      maxToolResultChars: 5000,
    });
    const outputs = out
      .filter((m) => m.role === 'tool')
      .map((m) => String(m.toolResults![0].output));
    // First two (old) collapsed to a short digest.
    expect(outputs[0].length).toBeLessThan(120);
    expect(outputs[0]).toContain('elided');
    // Last two (recent) kept at full length.
    expect(outputs[2].length).toBe(1000);
    expect(outputs[3].length).toBe(1000);
  });
  it('does not mutate the input messages', () => {
    const messages: CoreModelMessage[] = [toolMsg('y'.repeat(300))];
    const before = messages[0].toolResults![0].output;
    applyHistoryHygiene(messages, { keepRecentToolMessages: 0, digestChars: 10 });
    expect(messages[0].toolResults![0].output).toBe(before);
  });
});
