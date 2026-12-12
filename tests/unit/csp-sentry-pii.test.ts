/**
 * Tests for CSP header builder and Sentry PII scrubber.
 */

import { describe, it, expect, vi } from 'vitest';
import { buildCSPHeader, formatCSPViolationReport, installCSPHeaders } from '@electron/shared/csp';
import {
  redactString,
  redactValue,
  beforeSendScrubber,
  REDACTED,
} from '@electron/shared/sentry-pii-scrubber';

// ── CSP ──────────────────────────────────────────────────────────────────────

describe('buildCSPHeader', () => {
  it('returns a non-empty string', () => {
    const csp = buildCSPHeader();
    expect(csp).toBeTruthy();
    expect(typeof csp).toBe('string');
  });

  it('contains all required directives in production mode', () => {
    const csp = buildCSPHeader({ development: false });
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("img-src 'self' data: blob: https:");
    expect(csp).toContain("connect-src 'self' https:");
    expect(csp).toContain("font-src 'self' data:");
    expect(csp).toContain("media-src 'self' blob:");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    // Chromium does not implement CSP navigate-to; navigation is enforced by
    // Electron's main-process navigation guard instead.
    expect(csp).not.toContain('navigate-to');
  });

  it('includes development allowances when development=true', () => {
    const csp = buildCSPHeader({ development: true });
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("'unsafe-inline'");
    expect(csp).toContain('http://localhost:*');
    expect(csp).toContain('ws://localhost:*');
    expect(csp).toContain('ws://127.0.0.1:*');
  });

  it('does NOT include unsafe-eval in development mode', () => {
    const csp = buildCSPHeader({ development: true });
    expect(csp).not.toContain("'unsafe-eval'");
  });

  it('does NOT include unsafe-eval in production mode', () => {
    const csp = buildCSPHeader({ development: false });
    expect(csp).not.toContain("'unsafe-eval'");
  });

  it('does NOT include localhost in production connect-src', () => {
    const csp = buildCSPHeader({ development: false });
    // Extract just the connect-src directive
    const connectSrc = csp.split(';').find((d) => d.trim().startsWith('connect-src'));
    expect(connectSrc).toBeDefined();
    expect(connectSrc!).not.toContain('localhost');
    expect(connectSrc!.trim().split(/\s+/)).toEqual([
      'connect-src',
      "'self'",
      'https:',
      'ws://127.0.0.1:*',
    ]);
  });

  it('uses semicolons as directive separators', () => {
    const csp = buildCSPHeader();
    const directives = csp.split(';');
    expect(directives.length).toBeGreaterThanOrEqual(12);
  });
});

describe('installCSPHeaders', () => {
  it('installs Content-Security-Policy via session webRequest headers', () => {
    let listener:
      | ((
          details: unknown,
          callback: (response: { responseHeaders: Record<string, string[]> }) => void
        ) => void)
      | undefined;
    const electronSession = {
      webRequest: {
        onHeadersReceived: vi.fn((_filter, cb) => {
          listener = cb;
        }),
      },
    };

    installCSPHeaders(electronSession as never, { development: false });

    expect(electronSession.webRequest.onHeadersReceived).toHaveBeenCalledWith(
      { urls: ['*://*/*', 'file://*/*'] },
      expect.any(Function)
    );
    expect(listener).toBeDefined();

    let response: { responseHeaders?: Record<string, string[]> } | undefined;
    listener?.(
      { url: 'file:///app/index.html', responseHeaders: { Existing: ['yes'] } },
      (next) => {
        response = next;
      }
    );

    expect(response?.responseHeaders?.Existing).toEqual(['yes']);
    expect(response?.responseHeaders?.['Content-Security-Policy']?.[0]).toContain(
      "default-src 'self'"
    );

    // External websites inside the built-in WebContentsView must NOT have their
    // native CSP overwritten by the Electron renderer's strict 'self'-only CSP.
    let externalResponse: { responseHeaders?: Record<string, string[]> } | undefined;
    listener?.(
      { url: 'https://github.com/Audrey-cn/rpe-harness', responseHeaders: { Existing: ['yes'] } },
      (next) => {
        externalResponse = next;
      }
    );
    expect(externalResponse?.responseHeaders).toBeUndefined();
  });
});

describe('formatCSPViolationReport', () => {
  it('formats violation report with all fields', () => {
    const report = formatCSPViolationReport({
      violatedDirective: 'script-src',
      blockedURI: 'https://evil.com/malicious.js',
      sourceFile: 'https://app.example.com/page.html',
      lineNumber: 42,
    });
    expect(report).toContain('script-src');
    expect(report).toContain('https://evil.com/malicious.js');
    expect(report).toContain('42');
  });

  it('handles missing fields gracefully', () => {
    const report = formatCSPViolationReport({});
    expect(report).toContain('unknown');
  });
});

// ── PII Scrubber ────────────────────────────────────────────────────────────

describe('redactString', () => {
  it('redacts email addresses', () => {
    expect(redactString('Contact user@example.com for help')).toBe(`Contact ${REDACTED} for help`);
  });

  it('redacts IP addresses', () => {
    expect(redactString('Server at 192.168.1.1 responded')).toBe(`Server at ${REDACTED} responded`);
  });

  it('redacts phone numbers', () => {
    expect(redactString('Call +1-555-123-4567')).toContain(REDACTED);
  });

  it('redacts credit card numbers', () => {
    expect(redactString('Card 4111-1111-1111-1111 charged')).toContain(REDACTED);
  });

  it('redacts SSNs', () => {
    expect(redactString('SSN: 123-45-6789')).toContain(REDACTED);
  });

  it('redacts local filesystem paths', () => {
    expect(redactString('/Users/john/Documents/file.txt')).toContain(REDACTED);
  });

  it('redacts API keys', () => {
    const result = redactString('api_key=sk_live_12345');
    expect(result).toContain(REDACTED);
    expect(result).not.toContain('sk_live_12345');
  });

  it('redacts JWT tokens', () => {
    const jwt =
      'Authorization: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNry4w3KpfNY';
    const result = redactString(jwt);
    expect(result).toContain(REDACTED);
    expect(result).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
  });

  it('leaves safe strings untouched', () => {
    expect(redactString('Hello World')).toBe('Hello World');
    expect(redactString('The quick brown fox')).toBe('The quick brown fox');
  });
});

describe('redactValue', () => {
  it('passes through primitives', () => {
    expect(redactValue(42)).toBe(42);
    expect(redactValue(true)).toBe(true);
    expect(redactValue(null)).toBe(null);
    expect(redactValue(undefined)).toBe(undefined);
  });

  it('redacts strings in objects', () => {
    const result = redactValue({ name: 'user@example.com' });
    expect(result).toEqual({ name: REDACTED });
  });

  it('redacts known PII field names regardless of value', () => {
    const result = redactValue({
      password: 'secret123',
      token: 'abc123',
      apiKey: 'sk-xxx',
      email: 'test@test.com',
      Authorization: 'Bearer xyz',
    });
    const obj = result as Record<string, unknown>;
    expect(obj.password).toBe(REDACTED);
    expect(obj.token).toBe(REDACTED);
    expect(obj.apiKey).toBe(REDACTED);
    expect(obj.email).toBe(REDACTED);
    expect(obj.Authorization).toBe(REDACTED);
  });

  it('preserves non-PII fields', () => {
    const result = redactValue({ count: 5, name: 'Alice' });
    expect(result).toEqual({ count: 5, name: 'Alice' });
  });

  it('handles nested objects', () => {
    const result = redactValue({
      user: { email: 'a@b.com', role: 'admin' },
    });
    const obj = result as { user: Record<string, unknown> };
    expect(obj.user.email).toBe(REDACTED);
    expect(obj.user.role).toBe('admin');
  });

  it('handles arrays', () => {
    const result = redactValue(['user@example.com', 'safe text']);
    const arr = result as string[];
    expect(arr[0]).toBe(REDACTED);
    expect(arr[1]).toBe('safe text');
  });

  it('stops deep recursion at depth 5', () => {
    const deep = { level1: { level2: { level3: { level4: { level5: { level6: 'deep' } } } } } };
    const result = redactValue(deep);
    // Should not crash; deep nesting should be truncated
    expect(result).toBeDefined();
  });
});

describe('beforeSendScrubber', () => {
  it('scrubs message field', () => {
    const event = { message: 'Error for user@example.com' };
    const result = beforeSendScrubber(event);
    expect(result.message).toBe(`Error for ${REDACTED}`);
  });

  it('scrubs extra data', () => {
    const event = {
      extra: { user: 'admin@example.com', path: '/Users/john/file.txt' },
    };
    const result = beforeSendScrubber(event);
    const extra = result.extra as Record<string, unknown>;
    expect(extra.user).toBe(REDACTED);
    // PATH_PATTERN redacts only the username portion, leaving /file.txt
    expect(extra.path as string).toContain(REDACTED);
    expect(extra.path as string).not.toContain('john');
  });

  it('scrubs tags', () => {
    const event = {
      tags: { env: 'production', user_email: 'test@example.com' },
    };
    const result = beforeSendScrubber(event);
    const tags = result.tags as Record<string, string>;
    expect(tags.env).toBe('production');
    expect(tags.user_email).toBe(REDACTED);
  });

  it('scrubs breadcrumbs', () => {
    const event = {
      breadcrumbs: [
        { message: 'User admin@example.com logged in', data: { path: '/Users/alice' } },
        { message: 'Navigation event' },
      ],
    };
    const result = beforeSendScrubber(event);
    expect(result.breadcrumbs![0].message).toBe(`User ${REDACTED} logged in`);
    expect((result.breadcrumbs![0].data as Record<string, unknown>).path).toBe(REDACTED);
    expect(result.breadcrumbs![1].message).toBe('Navigation event');
  });

  it('returns event when fields are undefined', () => {
    const event = {};
    const result = beforeSendScrubber(event);
    expect(result).toEqual({});
  });

  it('does not mutate original event extra', () => {
    const event = { extra: { email: 'original@example.com' } };
    const originalExtra = { ...event.extra };
    const result = beforeSendScrubber(event);
    // Original extra object should still have original value
    expect(event.extra).toEqual(originalExtra);
    // Result should have redacted value
    expect((result.extra as Record<string, unknown>).email).toBe(REDACTED);
  });
});

it('disables automatic request, identity and model content collection under the renderer SDK', async () => {
  const init = vi.fn();
  const replayIntegration = vi.fn();
  vi.doMock('@sentry/react', () => ({
    init,
    browserTracingIntegration: vi.fn(),
    replayIntegration,
  }));
  vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.invalid/1');
  try {
    const { initSentryRenderer } = await import('../../src/shared/services/sentry');
    initSentryRenderer();
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({
        dataCollection: {
          userInfo: false,
          cookies: false,
          httpHeaders: false,
          httpBodies: [],
          urlQueryParams: false,
          graphQL: { document: false, variables: false },
          genAI: { inputs: false, outputs: false },
          mcp: { inputs: false, outputs: false },
          databaseQueryData: false,
          queues: false,
          stackFrameVariables: false,
          frameContextLines: 0,
        },
      })
    );
    expect(replayIntegration).toHaveBeenCalledWith({ maskAllText: true, blockAllMedia: true });
  } finally {
    vi.unstubAllEnvs();
    vi.doUnmock('@sentry/react');
    vi.resetModules();
  }
});
