import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PromptCacheProofBadge } from '../../src/modules/chat-shell/components/PromptCacheProofBadge';

describe('PromptCacheProofBadge', () => {
  it.each([
    undefined,
    {},
    { inputTokens: 700 },
    { cacheReadInputTokens: 0 },
    { cacheCreationInputTokens: 700 },
    { rpeTotalCount: 3 },
    { cacheReadInputTokens: Number.NaN, rpeVerifiedCount: -1 },
  ])('renders nothing without real hits or verifications: %j', (usage) => {
    const { container } = render(<PromptCacheProofBadge usage={usage} language="en" />);
    expect(container.innerHTML).toBe('');
  });

  it.each([
    ['zh', '缓存命中 86%'],
    ['en', 'Cache 86%'],
  ] as const)('renders real cache hits in %s', (language, label) => {
    render(
      <PromptCacheProofBadge
        usage={{ inputTokens: 100, cacheReadInputTokens: 600 }}
        language={language}
      />
    );
    expect(screen.getByText(label)).toBeTruthy();
  });

  it.each([
    ['zh', '缓存命中 86% · RPE 验真 3/3'],
    ['en', 'Cache 86% · RPE 3/3 verified'],
  ] as const)('renders combined proof in %s from message metadata', (language, label) => {
    render(
      <PromptCacheProofBadge
        usage={{
          metadata: {
            usage: { input_tokens: 100, cache_read_input_tokens: 600 },
            rpeVerifiedCount: 3,
            rpeTotalCount: 3,
          },
        }}
        language={language}
      />
    );
    expect(screen.getByText(label)).toBeTruthy();
  });

  it('renders RPE-only proof without a zero-percent cache label', () => {
    render(
      <PromptCacheProofBadge
        usage={{ rpeVerifiedArtifacts: 2, rpeTotalArtifacts: 3 }}
        language="en"
      />
    );
    expect(screen.getByText('RPE 2/3 verified')).toBeTruthy();
    expect(screen.queryByText(/Cache/)).toBeNull();
  });

  it('never substitutes zero for missing totals, or presents cache counts on RPE-only messages', () => {
    render(
      <PromptCacheProofBadge
        usage={{ metadata: { usage: { rpe_verified_artifacts: 2 } } }}
        language="en"
      />
    );
    expect(screen.getByText('RPE 2 verified').title).not.toMatch(/Cached|Saved|\/0/);
  });

  it.each([
    [{ rpeVerifiedArtifacts: 4, rpeTotalArtifacts: 3 }],
    [{ rpeVerifiedArtifacts: 1, rpeTotalArtifacts: 0 }],
    [{ rpeVerifiedArtifacts: 1.9, rpeTotalArtifacts: 2 }],
    [{ rpeVerifiedArtifacts: 0 }],
    [{ rpeVerifiedArtifacts: 0, rpeTotalArtifacts: 0 }],
  ])('does not claim contradictory or invalid proof %j', (usage) => {
    const { container } = render(<PromptCacheProofBadge usage={usage} language="en" />);
    expect(container.innerHTML).toBe('');
  });

  it('shows an explicit zero for a nonempty set when supplied', () => {
    render(
      <PromptCacheProofBadge
        usage={{ rpeVerifiedArtifacts: 0, rpeTotalArtifacts: 3 }}
        language="en"
      />
    );
    expect(screen.getByText('RPE 0/3 verified')).toBeTruthy();
  });

  it('uses the reported OpenAI-compatible prompt total for the badge and tooltip', () => {
    render(
      <PromptCacheProofBadge
        usage={{ inputTokens: 1000, totalPromptTokens: 1000, cacheReadInputTokens: 800 }}
        language="en"
      />
    );
    expect(screen.getByTitle('Cached tokens: 800 / Total prompt tokens: 1000').textContent).toBe(
      'Cache 80%'
    );
  });

  it.each([
    ['en', 'Cached tokens: 600 / Total prompt tokens: 750'],
    ['zh', '缓存 token：600 / 提示词 token 总数：750'],
  ] as const)(
    'shows exact counts including cache creation in the %s tooltip',
    (language, title) => {
      render(
        <PromptCacheProofBadge
          usage={{
            usage: {
              input_tokens: 100,
              cache_read_input_tokens: 600,
              cache_creation_input_tokens: 50,
            },
          }}
          language={language}
        />
      );
      expect(screen.getByTitle(title).textContent).toMatch(/80%/);
    }
  );
});
