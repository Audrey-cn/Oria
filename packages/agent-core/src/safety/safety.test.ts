import { describe, it, expect } from 'vitest';
import { redactSecrets, redactSecretsDeep } from './secret-redaction';
import { LlmDebugRecorder } from './llm-debug-recorder';

describe('secret-redaction', () => {
  it('masks OpenAI/Anthropic keys but keeps the prefix', () => {
    const out = redactSecrets('key: sk-ant-api03-AbCdEf0123456789ZyXwVuTs done');
    expect(out).toContain('sk-[REDACTED]');
    expect(out).not.toContain('AbCdEf0123456789');
  });

  it('masks a JWT', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.SflKxwRJSMeKKF2QT4';
    expect(redactSecrets(`token=${jwt}`)).toContain('[REDACTED-JWT]');
  });

  it('masks Bearer tokens, GitHub, AWS, Google, Slack', () => {
    expect(redactSecrets('Authorization: Bearer abcdef123456')).toBe(
      'Authorization: Bearer [REDACTED]'
    );
    expect(redactSecrets('ghp_0123456789abcdefABCDEF0123456789xy')).toContain('[REDACTED-GH]');
    expect(redactSecrets('AKIAIOSFODNN7EXAMPLE')).toContain('[REDACTED-AWS]');
    expect(redactSecrets('AIza' + 'a'.repeat(35))).toContain('[REDACTED-GOOGLE]');
    expect(redactSecrets('xoxb-123456789012-abcdefghij')).toContain('[REDACTED-SLACK]');
  });

  it('masks key=value secret assignments', () => {
    expect(redactSecrets('api_key="supersecretvalue"')).toBe('api_key="[REDACTED]"');
    expect(redactSecrets('password: hunter2hunter')).toBe('password: [REDACTED]');
    expect(redactSecrets('PASSWORD=abcdef123')).toBe('PASSWORD=[REDACTED]');
  });

  it('leaves benign text untouched', () => {
    const text = 'The quick brown fox sk-too-short jumps.';
    expect(redactSecrets(text)).toBe(text);
  });

  it('redactSecretsDeep masks sensitive keys and nested strings', () => {
    const out = redactSecretsDeep({
      model: 'gpt-4o',
      apiKey: 'sk-ant-AbCdEf0123456789ZyXwVuTs',
      headers: { Authorization: 'Bearer abcdef123456' },
      messages: ['hello sk-ant-AbCdEf0123456789ZyXwVuTs world'],
    }) as Record<string, unknown>;
    expect(out.apiKey).toBe('[REDACTED]');
    expect((out.headers as Record<string, unknown>).Authorization).toBe('[REDACTED]');
    expect((out.messages as string[])[0]).toContain('sk-[REDACTED]');
    expect(out.model).toBe('gpt-4o');
  });

  it('redactSecretsDeep is cycle-safe', () => {
    const obj: Record<string, unknown> = { a: 1 };
    obj.self = obj;
    const out = redactSecretsDeep(obj) as Record<string, unknown>;
    expect(out.self).toBe('[Circular]');
  });
});

describe('llm-debug-recorder', () => {
  it('records request/response pairs and redacts secrets', () => {
    const rec = new LlmDebugRecorder(5);
    const id = rec.record({
      model: 'claude',
      systemPrompt: 'use api_key=supersecretvalue',
      messageCount: 3,
      payload: { authorization: 'Bearer abcdef123456' },
    });
    rec.complete(id, { text: 'leaked sk-ant-AbCdEf0123456789ZyXwVuTs', stopReason: 'stop' });
    const [entry] = rec.list();
    expect(entry.request.systemPrompt).toContain('[REDACTED]');
    expect((entry.request.payload as Record<string, unknown>).authorization).toBe('[REDACTED]');
    expect(entry.response!.text).toContain('sk-[REDACTED]');
    expect(entry.response!.stopReason).toBe('stop');
  });

  it('evicts oldest past capacity', () => {
    const rec = new LlmDebugRecorder(2);
    rec.record({ model: 'a' });
    rec.record({ model: 'b' });
    rec.record({ model: 'c' });
    expect(rec.count()).toBe(2);
    expect(rec.list().map((e) => e.request.model)).toEqual(['b', 'c']);
  });

  it('complete is a no-op for an evicted/unknown id', () => {
    const rec = new LlmDebugRecorder(1);
    rec.record({ model: 'a' });
    expect(() => rec.complete('llm-999', { text: 'x' })).not.toThrow();
  });

  it('clear empties the buffer', () => {
    const rec = new LlmDebugRecorder();
    rec.record({ model: 'a' });
    rec.clear();
    expect(rec.count()).toBe(0);
  });
});
