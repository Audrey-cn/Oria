import { describe, expect, it } from 'vitest';
import { buildOutputPolicyInstruction } from '../../electron/modules/response-policy/stylePolicy';

describe('buildOutputPolicyInstruction', () => {
  it('returns string with default profile', () => {
    const result = buildOutputPolicyInstruction();
    expect(result).toContain('LLM output contract');
    expect(result).toContain('Provider scope');
  });

  it('includes strict profile by default', () => {
    const result = buildOutputPolicyInstruction();
    expect(result).toContain('local coding assistant');
  });

  it('includes balanced profile when specified', () => {
    const result = buildOutputPolicyInstruction({ profile: 'balanced' });
    expect(result).toContain('conversational');
  });

  it.each(['codex-strict', 'balanced'] as const)(
    'includes compact Workbench formatting guidance for the %s profile',
    (profile) => {
      const result = buildOutputPolicyInstruction({ profile });
      expect(result).toContain('Lead with the answer or the actual outcome');
      expect(result).toContain('headings or bullets');
      expect(result).toContain('place evidence near the claim');
      expect(result).toContain('one reference per line');
      expect(result).toContain('queued, failed or unverified work');
      expect(result).toContain('Markdown tables');
      expect(result).toContain('fenced mermaid');
      expect(result).toContain('Preserve code, paths and quoted text exactly');
      expect(result).toContain('Link each delivered file');
      expect(result).toContain('Avoid decorative emoji');
    }
  );

  describe('mode-specific contracts', () => {
    it('includes plan mode contract', () => {
      const result = buildOutputPolicyInstruction({ mode: 'plan' });
      expect(result).toContain('actionable plan');
      expect(result).toContain('numbered list');
    });

    it('includes code mode contract', () => {
      const result = buildOutputPolicyInstruction({ mode: 'code' });
      expect(result).toContain('implementation facts');
    });

    it('includes side-chat mode contract', () => {
      const result = buildOutputPolicyInstruction({ mode: 'side-chat' });
      expect(result).toContain('side conversation');
    });

    it('includes default mode contract for chat', () => {
      const result = buildOutputPolicyInstruction({ mode: 'chat' });
      expect(result).toContain('directly');
      expect(result).toContain('Do not force a report template');
    });
  });

  it('always includes provider scope section', () => {
    const result = buildOutputPolicyInstruction({ mode: 'plan', profile: 'balanced' });
    expect(result).toContain('Provider scope');
    expect(result).toContain('every configured LLM provider');
  });
});
