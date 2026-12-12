import { describe, it, expect } from 'vitest';
import { redactSecrets, redactSecretsDeep } from '@oria/agent-core';

describe('redactSecrets', () => {
  it('masks sk- prefixed API keys while preserving prefix', () => {
    expect(redactSecrets('key=sk-abcdefghijklmnopqrstuvwxyz')).toContain('sk-[REDACTED]');
  });

  it('masks sk-ant- prefixed Anthropic keys', () => {
    expect(redactSecrets('token=sk-ant-api03-AbCdEf0123456789ZyXwVuTs')).toContain('sk-[REDACTED]');
  });

  it('masks JWTs with three base64url segments', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.SflKxwRJSMeKKF2QT4';
    const result = redactSecrets(`bearer=${jwt}`);
    expect(result).toContain('[REDACTED-JWT]');
    expect(result).not.toContain('SflKxwRJSMeKKF2QT4');
  });

  it('masks Bearer tokens preserving the scheme word', () => {
    expect(redactSecrets('Authorization: Bearer abcdef123456')).toBe(
      'Authorization: Bearer [REDACTED]'
    );
  });

  it('masks GitHub personal access tokens (ghp_, gho_, ghs_, ghu_, ghr_)', () => {
    const ghp = 'ghp_0123456789abcdefABCDEF0123456789xy';
    expect(redactSecrets(ghp)).toContain('[REDACTED-GH]');
    const gho = 'gho_0123456789abcdefABCDEF0123456789xy';
    expect(redactSecrets(gho)).toContain('[REDACTED-GH]');
  });

  it('masks github_pat_ fine-grained tokens', () => {
    const pat = 'github_pat_11ABCDEFG_0123456789abcdefABCDEF0123456789abcdef';
    expect(redactSecrets(pat)).toContain('[REDACTED-GH]');
  });

  it('masks AWS access key IDs', () => {
    expect(redactSecrets('AWS key: AKIAIOSFODNN7EXAMPLE')).toContain('[REDACTED-AWS]');
  });

  it('masks Google API keys', () => {
    const gkey = 'AIza' + 'a'.repeat(35);
    expect(redactSecrets(`key=${gkey}`)).toContain('[REDACTED-GOOGLE]');
  });

  it('masks Slack bot/user/app tokens', () => {
    expect(redactSecrets('xoxb-123456789012-abcdefghij')).toContain('[REDACTED-SLACK]');
    expect(redactSecrets('xoxp-123456789012-abcdefghij')).toContain('[REDACTED-SLACK]');
  });

  it('masks key=value and key: value secret assignments', () => {
    expect(redactSecrets('api_key="supersecretvalue"')).toBe('api_key="[REDACTED]"');
    expect(redactSecrets('password: hunter2hunter')).toBe('password: [REDACTED]');
    expect(redactSecrets('access_token=my_long_token_value')).toBe('access_token=[REDACTED]');
    expect(redactSecrets('AUTH_TOKEN: abcdef123456')).toBe('AUTH_TOKEN: [REDACTED]');
  });

  it('masks quoted and unquoted secrets', () => {
    expect(redactSecrets('client_secret="quoted"')).toBe('client_secret="[REDACTED]"');
    expect(redactSecrets('pwd=unquoted123456')).toBe('pwd=[REDACTED]');
  });

  it('leaves benign text untouched', () => {
    const text = 'Hello world, no secrets here.';
    expect(redactSecrets(text)).toBe(text);
  });

  it('leaves short tokens untouched (below min length)', () => {
    expect(redactSecrets('sk-tooshort')).toBe('sk-tooshort');
  });

  it('handles empty string', () => {
    expect(redactSecrets('')).toBe('');
  });

  it('handles multiple secrets in same string', () => {
    const text =
      'key=sk-abcdefghijklmnopqrstuvwxyz ghp_0123456789abcdefABCDEF0123456789xy AKIAIOSFODNN7EXAMPLE';
    const result = redactSecrets(text);
    expect(result).toContain('sk-[REDACTED]');
    expect(result).toContain('[REDACTED-GH]');
    expect(result).toContain('[REDACTED-AWS]');
  });
});

describe('redactSecretsDeep', () => {
  it('masks sensitive keys in nested objects', () => {
    const input = {
      model: 'gpt-4o',
      apiKey: 'sk-ant-AbCdEf0123456789ZyXwVuTs',
      headers: { Authorization: 'Bearer abcdef123456' },
    };
    const result = redactSecretsDeep(input) as Record<string, unknown>;
    expect(result.apiKey).toBe('[REDACTED]');
    expect((result.headers as Record<string, unknown>).Authorization).toBe('[REDACTED]');
    expect(result.model).toBe('gpt-4o');
  });

  it('masks sensitive values in arrays', () => {
    const input = { messages: ['sk-ant-AbCdEf0123456789ZyXwVuTs key'] };
    const result = redactSecretsDeep(input) as Record<string, unknown>;
    expect((result.messages as string[])[0]).toContain('sk-[REDACTED]');
  });

  it('is cycle-safe (returns [Circular])', () => {
    const obj: Record<string, unknown> = { a: 1 };
    obj.self = obj;
    const result = redactSecretsDeep(obj) as Record<string, unknown>;
    expect(result.self).toBe('[Circular]');
  });

  it('respects depth limit (MAX_DEPTH=8)', () => {
    let nested: Record<string, unknown> = { value: 'visible' };
    for (let i = 0; i < 10; i++) {
      nested = { level: nested };
    }
    const result = redactSecretsDeep(nested) as Record<string, unknown>;
    const walk = (obj: Record<string, unknown>, d: number): unknown => {
      if (d >= 8) return obj;
      const next = obj.level as Record<string, unknown> | undefined;
      return next ? walk(next, d + 1) : obj.value;
    };
    const deepest = walk(result, 0);
    expect(deepest).toBe('[REDACTED-DEPTH]');
  });

  it('handles null and undefined values', () => {
    expect(redactSecretsDeep(null)).toBeNull();
    expect(redactSecretsDeep(undefined)).toBeUndefined();
    const result = redactSecretsDeep({ key: null, value: undefined }) as Record<string, unknown>;
    expect(result.key).toBeNull();
    expect(result.value).toBeUndefined();
  });

  it('handles primitive values unchanged', () => {
    expect(redactSecretsDeep(42)).toBe(42);
    expect(redactSecretsDeep(true)).toBe(true);
  });

  it('masks string values containing secrets', () => {
    const input = { text: 'password=hunter123456' };
    const result = redactSecretsDeep(input) as Record<string, unknown>;
    expect(result.text).toContain('[REDACTED]');
  });

  it('masks sensitive keys regardless of case', () => {
    const input = {
      API_KEY: 'somevalue123456',
      Authorization: 'Bearer abcdef123456',
      Password: 'secretvalue123456',
    };
    const result = redactSecretsDeep(input) as Record<string, unknown>;
    expect(result.API_KEY).toBe('[REDACTED]');
    expect(result.Password).toBe('[REDACTED]');
  });

  it('preserves non-sensitive object structure', () => {
    const input = { name: 'test', count: 5, items: [1, 2, 3] };
    const result = redactSecretsDeep(input) as Record<string, unknown>;
    expect(result.name).toBe('test');
    expect(result.count).toBe(5);
    expect(result.items).toEqual([1, 2, 3]);
  });
});
