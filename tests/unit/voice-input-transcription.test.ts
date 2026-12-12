import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  resolveModelsUrl,
  resolveTranscriptionUrl,
  testTranscriptionEndpoint,
  transcribeAudio,
} from '../../electron/modules/voice-input/transcription';

describe('resolveTranscriptionUrl', () => {
  it('appends /v1/audio/transcriptions to a root URL', () => {
    expect(resolveTranscriptionUrl('https://api.openai.com')).toBe(
      'https://api.openai.com/v1/audio/transcriptions'
    );
  });

  it('strips trailing slashes before appending', () => {
    expect(resolveTranscriptionUrl('https://api.groq.com/openai///')).toBe(
      'https://api.groq.com/openai/v1/audio/transcriptions'
    );
  });

  it('appends /audio/transcriptions to a /v1-suffixed base', () => {
    expect(resolveTranscriptionUrl('https://api.groq.com/openai/v1')).toBe(
      'https://api.groq.com/openai/v1/audio/transcriptions'
    );
    expect(resolveTranscriptionUrl('https://api.groq.com/openai/v1/')).toBe(
      'https://api.groq.com/openai/v1/audio/transcriptions'
    );
  });

  it('keeps a fully-pasted /v1/audio/transcriptions path', () => {
    expect(resolveTranscriptionUrl('https://api.openai.com/v1/audio/transcriptions')).toBe(
      'https://api.openai.com/v1/audio/transcriptions'
    );
  });

  it('preserves a custom transcription route and query string', () => {
    expect(
      resolveTranscriptionUrl('https://example.test/proxy/audio/transcriptions/?version=2')
    ).toBe('https://example.test/proxy/audio/transcriptions?version=2');
  });
});

describe('resolveModelsUrl', () => {
  it('appends /v1/models to a root URL', () => {
    expect(resolveModelsUrl('https://api.openai.com')).toBe('https://api.openai.com/v1/models');
  });

  it('appends /models to a /v1-suffixed base', () => {
    expect(resolveModelsUrl('https://api.groq.com/openai/v1')).toBe(
      'https://api.groq.com/openai/v1/models'
    );
  });

  it('keeps a fully-pasted /v1/models path', () => {
    expect(resolveModelsUrl('https://api.openai.com/v1/models')).toBe(
      'https://api.openai.com/v1/models'
    );
  });
});

describe('transcribeAudio', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects an empty endpoint without calling fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await transcribeAudio('aGVsbG8=', '', 'whisper-1');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('No transcription endpoint configured.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('POSTs a webm form to the resolved URL with Bearer auth when a key is set', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'hello world',
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await transcribeAudio(
      'aGVsbG8=',
      'https://api.openai.com',
      'whisper-1',
      'sk-test'
    );

    expect(result).toEqual({ ok: true, transcript: 'hello world' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    const form = init.body as FormData;
    expect(form.get('model')).toBe('whisper-1');
    expect(form.get('response_format')).toBe('text');
    const file = form.get('file') as File;
    expect(file.name).toBe('recording.webm');
  });

  it('allows partial requests only to explicit loopback URLs and refuses redirects', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => 'preview' });
    vi.stubGlobal('fetch', fetchMock);
    expect(
      await transcribeAudio('YQ==', 'http://localhost.example', '', undefined, true)
    ).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();

    expect(await transcribeAudio('YQ==', 'http://[::1]:8080/v1', '', undefined, true)).toEqual({
      ok: true,
      transcript: 'preview',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://[::1]:8080/v1/audio/transcriptions',
      expect.objectContaining({ redirect: 'error' })
    );
  });

  it('omits the Authorization header when no API key is set', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'hello',
    });
    vi.stubGlobal('fetch', fetchMock);

    await transcribeAudio('aGVsbG8=', 'https://localhost:8787/v1', '');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual({});
    expect(url0(fetchMock)).toBe('https://localhost:8787/v1/audio/transcriptions');
  });

  it('surfaces non-2xx responses as an HTTP error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: async () => 'server exploded',
      })
    );

    const result = await transcribeAudio('aGVsbG8=', 'https://api.openai.com', 'whisper-1');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('HTTP 500: server exploded');
  });

  it('reports an empty transcript body as an error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '   ' })
    );

    const result = await transcribeAudio('aGVsbG8=', 'https://api.openai.com', 'whisper-1');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Empty transcript returned.');
  });

  it('returns the fetch rejection message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')));

    const result = await transcribeAudio('aGVsbG8=', 'https://api.openai.com', 'whisper-1');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('connect ECONNREFUSED');
  });
});

describe('testTranscriptionEndpoint', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects an empty endpoint', async () => {
    const result = await testTranscriptionEndpoint('');
    expect(result).toEqual({ ok: false, error: 'Endpoint is empty.' });
  });

  it('succeeds on 200 and includes the Bearer header', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    const result = await testTranscriptionEndpoint('https://api.openai.com', 'sk-test');

    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/models');
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
  });

  it('uses the same authenticated request for bounded model IDs and a pasted transcription URL', async () => {
    const data = [
      null,
      { id: 'whisper-1', private: 'never forward metadata' },
      { id: 'whisper-1' },
      { id: 'openai/whisper-large-v3' },
      { id: 'gpt-4o-mini-transcribe' },
      { id: 'whisper-1\nspoof' },
      { id: 'whisper-1\u202e' },
      { id: 'whisper-' + 'x'.repeat(121) },
      { id: '' },
      { id: 42 },
    ];
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await testTranscriptionEndpoint(
      'https://example.test/proxy/v1/audio/transcriptions/?version=2',
      'sk-test'
    );
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://example.test/proxy/v1/models?version=2',
      expect.objectContaining({
        method: 'GET',
        headers: { Authorization: 'Bearer sk-test' },
        redirect: 'error',
      })
    );
    expect(result).toEqual({
      ok: true,
      models: ['whisper-1', 'openai/whisper-large-v3', 'gpt-4o-mini-transcribe'],
    });
  });

  it.each(['', 'OK', '{"data":{}}', '{"data":[{"id":"whisper-1"}]}' + ' '.repeat(1024 * 1024)])(
    'keeps the connection result without offering malformed or oversized data (case %#)',
    async (body) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)));
      await expect(testTranscriptionEndpoint('https://example.test')).resolves.toEqual({
        ok: true,
        models: [],
      });
    }
  );

  it('maps 401 to a distinct unauthorized error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 401, statusText: 'Unauthorized' })
    );

    const result = await testTranscriptionEndpoint('https://api.openai.com', 'sk-bad');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Unauthorized (HTTP 401): check the API key.');
  });

  it('maps 403 to a distinct unauthorized error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 403, statusText: 'Forbidden' })
    );

    const result = await testTranscriptionEndpoint('https://api.openai.com');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Unauthorized (HTTP 403): check the API key.');
  });

  it('maps other non-2xx statuses to a generic HTTP error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 503, statusText: 'Service Unavailable' })
    );

    const result = await testTranscriptionEndpoint('https://api.openai.com');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('HTTP 503');
  });

  it('returns the fetch rejection message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('getaddrinfo ENOTFOUND')));

    const result = await testTranscriptionEndpoint('https://api.openai.com');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('getaddrinfo ENOTFOUND');
  });
});

function url0(fetchMock: ReturnType<typeof vi.fn>): string {
  return (fetchMock.mock.calls[0] as [string])[0];
}
