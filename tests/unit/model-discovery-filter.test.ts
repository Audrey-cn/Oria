import { describe, expect, it } from 'vitest';
import {
  classifyDiscoveredModel,
  recommendedDiscoveredModels,
  visibleProviderModels,
} from '@/shared/lib/modelDiscoveryFilter';
import { projectOriaCoreModelCatalog } from '@/modules/oria-shell/model/oriaCoreModelCatalog';

const nonChat = ['asr', 'tts', 'tts-voiceclone', 'tts-voicedesign'].map(
  (kind) => `mimo-v2.5-${kind}`
);
const model = (id: string, provider = 'xiaomi') => ({
  provider,
  model: id,
  name: id,
  featured: false,
  supportsFast: false,
  supportsReasoning: false,
  contextWindow: null,
  inputPrice: null,
  outputPrice: null,
  warning: null,
});
const provider = {
  slug: 'xiaomi',
  name: 'Xiaomi MiMo',
  source: 'builtin' as const,
  configured: true,
  authenticated: true,
  available: true,
  current: true,
  userDefined: false,
  authKind: 'api_key' as const,
  warning: null,
  models: [model('mimo-v2.6-pro'), ...nonChat.map((id) => model(id))],
};

describe('model discovery curation', () => {
  it.each(nonChat)('classifies %s as non-chat and requires explicit opt-in', (id) => {
    expect(classifyDiscoveredModel(id)).toMatchObject({ category: 'non-chat', recommended: false });
    expect(visibleProviderModels(provider).map((option) => option.model)).not.toContain(id);
    expect(visibleProviderModels(provider, [id]).map((option) => option.model)).toEqual([id]);
  });

  it.each([
    ['whisper-large', 'asr'],
    ['speech-v1', 'speech'],
    ['audio-only', 'speech'],
    ['gpt-embedding-3', 'embedding'],
    ['qwen-rerank', 'rerank'],
    ['moderation-latest', 'moderation'],
    ['imagen-4', 'image'],
    ['image-gen', 'image'],
    ['flux.1', 'image'],
    ['sora-2', 'video'],
    ['mimo-video', 'video'],
  ])('classifies %s ahead of a chat family match', (id, kind) => {
    expect(classifyDiscoveredModel(id)).toMatchObject({ kind, category: 'non-chat' });
  });

  it('ranks the newest primary chat models and caps recommendations at three', () => {
    expect(
      recommendedDiscoveredModels(
        [...nonChat, 'mimo-v2.5-pro', 'mimo-v2.6', 'mimo-v2.6-flash', 'mimo-v2.6-pro'].map(
          (id) => ({ id })
        )
      )
    ).toEqual(['mimo-v2.6-pro', 'mimo-v2.6-flash', 'mimo-v2.5-pro']);
  });

  it('honors capabilities before lexical classification and folds ambiguous IDs', () => {
    expect(classifyDiscoveredModel('opaque', { type: 'embedding' }).kind).toBe('embedding');
    expect(classifyDiscoveredModel('gpt-audio', { type: 'chat' }).category).toBe('chat');
    expect(classifyDiscoveredModel('opaque').category).toBe('unknown');
    expect(classifyDiscoveredModel('dall-e-3').kind).toBe('image');
  });

  it('quarantines foreign entries and foreign stale identities without losing the active identity', () => {
    const foreign = { provider: 'xiaomi', model: 'gpt-5.4' };
    const result = projectOriaCoreModelCatalog({
      profile: null,
      current: { provider: 'xiaomi', model: 'mimo-v2.6-pro' },
      sessionCurrent: foreign,
      deferred: { provider: 'xiaomi', model: 'claude-sonnet-4' },
      refreshedAt: '2026-12-07T00:00:00Z',
      providers: [{ ...provider, models: [...provider.models, model('gpt-5.4', 'openai')] }],
    });
    expect(result.sessionCurrent).toEqual(foreign);
    expect(result.providers[0].models).toEqual(provider.models);
    expect(result.providers[0].warning).toContain('gpt-5.4');
  });
});
