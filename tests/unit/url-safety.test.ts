import { describe, expect, it } from 'vitest';
import {
  isLoopbackHost,
  validateExternalNavigationUrl,
  validateExternalNavigationUrlWithDns,
} from '@electron/shared/url-safety';

describe('validateExternalNavigationUrl', () => {
  it('allows ordinary HTTPS URLs', () => {
    expect(validateExternalNavigationUrl('https://example.com/docs').ok).toBe(true);
  });

  it('rejects script and file protocols', () => {
    expect(validateExternalNavigationUrl('javascript:alert(1)').ok).toBe(false);
    expect(validateExternalNavigationUrl('file:///etc/passwd').ok).toBe(false);
  });

  it('allows email links only when the external opener explicitly opts in', () => {
    const mailto = 'mailto:hello@example.com?subject=Preview%20feedback';
    expect(validateExternalNavigationUrl(mailto).ok).toBe(false);
    expect(validateExternalNavigationUrl(mailto, { allowMailto: true })).toEqual({
      ok: true,
      url: mailto,
    });
    expect(validateExternalNavigationUrl('mailto:', { allowMailto: true }).ok).toBe(false);
  });

  it.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,unsafe',
    'vbscript:alert(1)',
  ])('continues rejecting unsafe protocol %s with mail enabled', (url) => {
    expect(validateExternalNavigationUrl(url, { allowMailto: true }).ok).toBe(false);
  });

  it('rejects local and private network hosts by default', () => {
    expect(validateExternalNavigationUrl('http://127.0.0.1:3000').ok).toBe(false);
    expect(validateExternalNavigationUrl('http://localhost:3000').ok).toBe(false);
    expect(validateExternalNavigationUrl('http://192.168.1.2').ok).toBe(false);
  });

  it('rejects private IPv6 and IPv4-mapped private hosts', () => {
    expect(validateExternalNavigationUrl('http://[fc00::1]/').ok).toBe(false);
    expect(validateExternalNavigationUrl('http://[fd12:3456::1]/').ok).toBe(false);
    expect(validateExternalNavigationUrl('http://[fe80::1]/').ok).toBe(false);
    expect(validateExternalNavigationUrl('http://[::ffff:192.168.1.2]/').ok).toBe(false);
    expect(validateExternalNavigationUrl('http://[::ffff:127.0.0.1]/').ok).toBe(false);
  });

  it('can allow local web targets when explicitly requested', () => {
    expect(
      validateExternalNavigationUrl('http://127.0.0.1:3000', { allowLocalHttp: true }).ok
    ).toBe(true);
  });

  it('rejects hostnames that resolve to private addresses', async () => {
    const result = await validateExternalNavigationUrlWithDns(
      'https://internal.example.test',
      {},
      async () => [{ address: '192.168.1.5' }]
    );

    expect(result).toEqual({
      ok: false,
      error: 'URL resolves to a private network address.',
    });
  });

  it('allows hostnames that resolve only to public addresses', async () => {
    const result = await validateExternalNavigationUrlWithDns(
      'https://public.example.test',
      {},
      async () => [{ address: '93.184.216.34' }]
    );

    expect(result.ok).toBe(true);
  });
});

describe('isLoopbackHost', () => {
  it('accepts the real loopback forms', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('127.1.2.3')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('LOCALHOST')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
  });

  // IPv4-mapped IPv6 is classified by `isPrivateIpv6` via `ipv4FromMappedIpv6`,
  // which then calls this predicate on the dotted quad, so the composed checks
  // still treat it as loopback. This predicate itself only claims IP literals.
  it('leaves IPv4-mapped IPv6 to the composed private/loopback checks', () => {
    expect(isLoopbackHost('::ffff:127.0.0.1')).toBe(false);
    expect(validateExternalNavigationUrl('http://[::ffff:127.0.0.1]/').ok).toBe(false);
  });

  // A `127.` string prefix is not a loopback guarantee: these are ordinary
  // remote hostnames an attacker controls.
  it.each(['127.evil.test', '127.0.0.1.evil.test', '127evil.test'])(
    'rejects the spoofed hostname %s',
    (host) => {
      expect(isLoopbackHost(host)).toBe(false);
    }
  );

  it('rejects non-loopback and malformed literals', () => {
    expect(isLoopbackHost('128.0.0.1')).toBe(false);
    expect(isLoopbackHost('10.0.0.1')).toBe(false);
    expect(isLoopbackHost('example.com')).toBe(false);
    expect(isLoopbackHost('')).toBe(false);
  });

  // Non-canonical IPv4 spellings are folded to `127.0.0.1` by `new URL()` before
  // any caller sees them, so they stay loopback end to end.
  it.each([
    ['0177.0.0.1', '127.0.0.1'],
    ['2130706433', '127.0.0.1'],
    ['127.1', '127.0.0.1'],
  ])('treats %s as loopback once URL-normalized to %s', (raw, normalized) => {
    expect(new URL(`http://${raw}/`).hostname).toBe(normalized);
    expect(isLoopbackHost(new URL(`http://${raw}/`).hostname)).toBe(true);
  });

  it('is not fooled by the spoofed forms through a URL either', () => {
    for (const raw of ['127.evil.test', '127.0.0.1.evil.test']) {
      expect(new URL(`http://${raw}/`).hostname).toBe(raw);
      expect(isLoopbackHost(new URL(`http://${raw}/`).hostname)).toBe(false);
    }
  });
});
