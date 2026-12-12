import { describe, expect, it } from 'vitest';

import { classifyTurnError } from '../../electron/modules/app-protocol/thread-snapshot';

describe('classifyTurnError', () => {
  describe('context-window category', () => {
    it.each([
      'context window exceeded',
      'Context window limit reached',
      'context_window_exceeded',
      'request would exceed context_window limit',
      'token_exceed maximum context length',
    ])('classifies "%s" as context-window', (raw) => {
      expect(classifyTurnError(raw)).toBe('context-window');
    });
  });

  describe('rate-limit category', () => {
    it.each([
      'rate limit exceeded',
      'RateLimit hit on upstream',
      '429 Too Many Requests',
      'too many requests, slow down',
      'TOO_MANY_REQUESTS',
    ])('classifies "%s" as rate-limit', (raw) => {
      expect(classifyTurnError(raw)).toBe('rate-limit');
    });
  });

  describe('auth category', () => {
    it.each([
      'unauthorized',
      '401 Unauthorized',
      '403 Forbidden',
      'auth token expired',
      'authentication failed',
      'AUTH_ERROR',
    ])('classifies "%s" as auth', (raw) => {
      expect(classifyTurnError(raw)).toBe('auth');
    });
  });

  describe('network category', () => {
    it.each([
      'network connection failed',
      'connection reset by peer',
      'connection timeout',
      'request timeout',
      'Network unreachable',
    ])('classifies "%s" as network', (raw) => {
      expect(classifyTurnError(raw)).toBe('network');
    });
  });

  describe('sandbox category', () => {
    it.each(['sandbox violation', 'Sandbox blocked this operation', 'SANDBOX_ERROR'])(
      'classifies "%s" as sandbox',
      (raw) => {
        expect(classifyTurnError(raw)).toBe('sandbox');
      }
    );
  });

  describe('provider category', () => {
    it.each([
      'provider returned invalid response',
      'model error: invalid response',
      'ProviderError: model not available',
      'model_error from upstream',
    ])('classifies "%s" as provider', (raw) => {
      expect(classifyTurnError(raw)).toBe('provider');
    });
  });

  describe('other category (fallback)', () => {
    it.each([
      'unknown error',
      'something went wrong',
      'invalid input',
      '',
      'a completely unrelated message',
    ])('classifies "%s" as other', (raw) => {
      expect(classifyTurnError(raw)).toBe('other');
    });
  });

  describe('precedence rules', () => {
    it('prefers rate-limit over network for 429 errors', () => {
      expect(classifyTurnError('429 network error')).toBe('rate-limit');
    });

    it('prefers auth over network for 401 errors', () => {
      expect(classifyTurnError('401 network unreachable')).toBe('auth');
    });

    it('prefers context-window over provider for token errors', () => {
      expect(classifyTurnError('provider error: context window exceeded')).toBe('context-window');
    });

    it('is case-insensitive', () => {
      expect(classifyTurnError('RATE LIMIT EXCEEDED')).toBe('rate-limit');
      expect(classifyTurnError('Context Window Exceeded')).toBe('context-window');
    });
  });
});
