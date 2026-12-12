import { afterEach, describe, expect, it, vi } from 'vitest';
import { previewCustomModels } from '../../electron/modules/oria-engine/custom-model-discovery';
import { parseOriaCoreModelProviderPayload } from '../../electron/modules/oria-engine/protocol';
import { classifyDiscoveredModel } from '@/shared/lib/modelDiscoveryFilter';

afterEach(() => vi.unstubAllGlobals());

describe('custom provider discovery preview', () => {
  const input = {
    profile: null,
    name: 'Fixture',
    baseUrl: 'https://example.test/v1',
    apiMode: 'chat_completions' as const,
    models: ['preview'],
    defaultModel: 'preview',
    discovery: true,
    preview: { auto: true, apiKey: 'preview-key' },
  };

  it('keeps specialized capabilities, quarantines a foreign route and does not follow redirects', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        provider: 'xiaomi',
        data: [
          { id: 'mimo-v2.6-pro', provider: 'xiaomi', capabilities: { type: 'chat' } },
          { id: 'opaque-test', provider: 'xiaomi', capabilities: { type: 'embedding' } },
          { id: 'gpt-5.4', provider: 'openai' },
        ],
      })
    );
    vi.stubGlobal('fetch', fetch);

    const result = await previewCustomModels(input);
    expect(result.models).toEqual(['mimo-v2.6-pro', 'opaque-test']);
    expect(result.quarantined).toEqual(['gpt-5.4']);
    expect(classifyDiscoveredModel('opaque-test', result.entries?.[1]?.capabilities).kind).toBe(
      'embedding'
    );
    const [url, options] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.href).toBe('https://example.test/v1/models');
    expect(options).toMatchObject({
      redirect: 'error',
      headers: { Authorization: 'Bearer preview-key' },
    });
  });

  it('automatically uses Anthropic authentication for its endpoint', async () => {
    const fetch = vi.fn(async (_url: URL, options: RequestInit) => {
      expect(options.headers).toMatchObject({
        'x-api-key': 'preview-key',
        'anthropic-version': '2023-06-01',
      });
      return Response.json({ data: [{ id: 'claude-sonnet-4' }] });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(
      previewCustomModels({ ...input, baseUrl: 'https://api.anthropic.com/v1/messages' })
    ).resolves.toMatchObject({ apiMode: 'anthropic_messages', models: ['claude-sonnet-4'] });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('filters the dirty row before the transport can rewrite its identity', () => {
    const provider = parseOriaCoreModelProviderPayload({
      slug: 'xiaomi',
      configured: true,
      models: ['mimo-v2.6-pro', { id: 'gpt-5.4', provider: 'openai' }],
    });
    expect(provider.models.map(({ model }) => model)).toEqual(['mimo-v2.6-pro']);
    expect(provider.warning).toContain('gpt-5.4');
  });
});
