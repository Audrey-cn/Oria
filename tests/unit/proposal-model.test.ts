import { conversationDisplayText } from '../../src/shared/utils/userMessageDisplayText';
import { userMessageDisplayText } from '../../src/shared/utils';
import { describe, expect, it } from 'vitest';
import {
  extractProposalArtifactPaths,
  buildProposalDecisionPrompt,
  parseProposalDecisionPrompt,
  parseProposalJson,
} from '../../src/shared/lib/proposal';

describe('structured proposals', () => {
  it.each(['oria', 'newcc'])('extracts artifacts from closed %s proposal fences', (prefix) => {
    const fence = [
      '~~~' + prefix + '-proposal',
      '{"title":"Plan","artifactPath":"/tmp/plan.md"}',
      '~~~',
    ].join('\n');
    expect(extractProposalArtifactPaths(fence)).toEqual(['/tmp/plan.md']);
    expect(extractProposalArtifactPaths(fence.slice(0, -3))).toEqual([]);
  });

  it('parses complete proposals while rejecting malformed shape and ambiguous options', () => {
    const raw = {
      title: 'Ship the plan',
      kind: 'plan',
      format: 'markdown',
      content: '# Steps',
      options: [{ id: 'a', label: 'A', content: 'First route' }],
    };
    expect(parseProposalJson(JSON.stringify(raw))).toEqual(raw);
    for (const value of [
      '{',
      'null',
      '[]',
      '{}',
      '{"title":5}',
      '{"title":"x","format":"svg"}',
      '{"title":"x","options":[{"id":"a","label":"A"},{"id":"a","label":"B"}]}',
      '{"title":"x","selectedOptionId":"missing"}',
      '{"title":"x","comments":{}}',
    ]) {
      expect(parseProposalJson(value)).toBeNull();
    }
  });

  it('includes chosen content and review comments in executable followup context', () => {
    const prompt = buildProposalDecisionPrompt(
      {
        id: 'ledger-1',
        title: 'Deploy',
        content: 'Base plan',
        artifactPath: '/tmp/plan.md',
        options: [
          { id: 'b', label: 'Canary', content: 'Roll out to 5%', artifactPath: '/tmp/canary.html' },
        ],
      },
      'approved',
      { selectedOptionId: 'b', comments: 'Watch error rate' }
    );
    expect(prompt).toContain('approved');
    expect(prompt).toContain('ledger-1');
    expect(prompt).toContain('Deploy');
    expect(prompt).toContain('Base plan');
    expect(prompt).toContain('/tmp/plan.md');
    expect(prompt).toContain('Canary');
    expect(prompt).toContain('Roll out to 5%');
    expect(prompt).toContain('/tmp/canary.html');
    expect(prompt).toContain('Watch error rate');
  });
});

describe('proposal decision display', () => {
  const proposal = { id: 'p', title: 'Release', options: [{ id: 'a', label: 'Canary' }] };
  it.each(['approved', 'rejected'] as const)(
    'reads the generated %s envelope and clipped history preview',
    (decision) => {
      const prompt = buildProposalDecisionPrompt(proposal, decision, {
        selectedOptionId: 'a',
        comments: '  Watch errors  ',
      });
      expect(parseProposalDecisionPrompt(prompt.replaceAll('\n', '\r\n'))).toEqual({
        decision,
        title: 'Release',
        selectedOptionLabel: 'Canary',
        comments: 'Watch errors',
      });
      const visible = decision === 'approved' ? '✓ Approved' : '↺ Changes requested';
      expect(
        userMessageDisplayText(prompt + '\n\n<system-reminder>private</system-reminder>', '', 'en')
      ).toBe(visible + ' · Release · Canary · Watch errors');
      const clipped = prompt.replace(/\s+/g, ' ').slice(0, 119).trimEnd() + '…';
      expect(userMessageDisplayText(clipped, '', 'en')).toBe(visible);
    }
  );
  it('requires the generated preamble and a complete matching decision payload', () => {
    const prompt = buildProposalDecisionPrompt(proposal, 'rejected', { comments: ' ' });
    expect(userMessageDisplayText(prompt, '', 'zh')).toBe('↺ 已退回修改 · Release');
    expect(
      conversationDisplayText(
        [
          { role: 'assistant', content: 'Ready?' },
          { role: 'user', content: prompt },
        ],
        'zh'
      )
    ).toBe('[assistant] Ready?\n\n[user] ↺ 已退回修改 · Release');
    for (const text of [
      prompt.slice(prompt.indexOf('{')),
      'Example:\n' + prompt,
      prompt.replace('"proposal_decision"', '"comment"'),
      prompt + ' more',
      prompt.slice(0, -2),
    ]) {
      expect(parseProposalDecisionPrompt(text)).toBeNull();
      expect(userMessageDisplayText(text)).toBe(text);
    }
  });
});
