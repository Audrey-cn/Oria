import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resolveSafeTranscriptionEndpoint,
  testTranscriptionEndpoint,
} from '@electron/modules/voice-input/transcription';

describe('resolveSafeTranscriptionEndpoint', () => {
  it.each([
    'https://api.openai.com/v1',
    'https://api.groq.com/openai/v1',
    'https://whisper.example.com:8443/v1/',
  ])('allows the public HTTPS endpoint %s', (endpoint) => {
    expect(resolveSafeTranscriptionEndpoint(endpoint).ok).toBe(true);
  });

  it.each([
    'http://127.0.0.1:8080',
    'http://localhost:8080/v1',
    'http://[::1]:8080',
    'https://127.0.0.1:8443/v1',
  ])('allows the loopback endpoint %s for a local whisper server', (endpoint) => {
    expect(resolveSafeTranscriptionEndpoint(endpoint).ok).toBe(true);
  });

  it('rejects plain HTTP to a remote host so the API key is not sent in clear', () => {
    expect(resolveSafeTranscriptionEndpoint('http://api.openai.com/v1')).toEqual({
      ok: false,
      error: 'Transcription endpoint must use HTTPS, or HTTP for a localhost address.',
    });
  });

  it.each([
    'http://10.0.0.5/v1',
    'https://192.168.1.5/v1',
    'https://172.16.0.1/v1',
    'https://169.254.169.254/latest/meta-data',
    'https://[fc00::1]/v1',
    'https://[fe80::1]/v1',
  ])('rejects the private or link-local target %s', (endpoint) => {
    expect(resolveSafeTranscriptionEndpoint(endpoint).ok).toBe(false);
  });

  it.each([
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/plain,hi',
    'ftp://example.com/v1',
    'not a url',
    '',
  ])('rejects the non-HTTP(S) or malformed target %s', (endpoint) => {
    expect(resolveSafeTranscriptionEndpoint(endpoint).ok).toBe(false);
  });

  // A `127.` prefix on an attacker-controlled name is not loopback.
  it.each(['http://127.evil.test/v1', 'http://127.0.0.1.evil.test/v1'])(
    'rejects the loopback-spoofed host %s',
    (endpoint) => {
      expect(resolveSafeTranscriptionEndpoint(endpoint).ok).toBe(false);
    }
  );

  it('still accepts the non-canonical loopback spellings URL folds to 127.0.0.1', () => {
    expect(resolveSafeTranscriptionEndpoint('http://0177.0.0.1:8080/v1').ok).toBe(true);
    expect(resolveSafeTranscriptionEndpoint('http://2130706433:8080/v1').ok).toBe(true);
  });
});

describe('testTranscriptionEndpoint', () => {
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('never fetches a rejected endpoint', async () => {
    const result = await testTranscriptionEndpoint('http://169.254.169.254/', 'sk-leak');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Private network URLs are not allowed here.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still probes a legitimate loopback endpoint', async () => {
    const result = await testTranscriptionEndpoint('http://127.0.0.1:8080', 'sk-local');
    expect(result).toEqual({ ok: true, models: [] });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/v1/models',
      expect.objectContaining({ method: 'GET' })
    );
  });
});
