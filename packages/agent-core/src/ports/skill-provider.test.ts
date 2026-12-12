import { describe, it, expect } from 'vitest';
import { renderSkillInstruction } from './skill-provider';

describe('renderSkillInstruction', () => {
  it('renders matched skill metadata without disclosing bodies', () => {
    const r = renderSkillInstruction([
      { name: 'deploy', description: 'Deploy the application.', body: 'UNIQUE_DEPLOY_BODY' },
      { name: 'review', description: 'Review the diff.', body: 'UNIQUE_REVIEW_BODY' },
    ]);
    expect(r.text).toContain('# Matched Skills');
    expect(r.text).toContain('- deploy: Deploy the application.');
    expect(r.text).toContain('- review: Review the diff.');
    expect(r.text).not.toContain('UNIQUE_DEPLOY_BODY');
    expect(r.text).not.toContain('UNIQUE_REVIEW_BODY');
    expect(r.included).toBe(2);
    expect(r.dropped).toBe(0);
  });

  it('drops skills without a name', () => {
    const r = renderSkillInstruction([
      { name: '', description: 'invalid', body: 'hidden' },
      { name: 'b', description: 'real', body: 'hidden' },
    ]);
    expect(r.included).toBe(1);
    expect(r.dropped).toBe(1);
    expect(r.text).toContain('- b: real');
  });

  it('enforces the byte budget (keeps at least the first, drops overflow)', () => {
    const big = 'x'.repeat(500);
    const r = renderSkillInstruction(
      [
        { name: 'first', description: big },
        { name: 'second', description: big },
        { name: 'third', description: big },
      ],
      600
    );
    expect(r.included).toBe(1);
    expect(r.dropped).toBe(2);
  });

  it('returns empty text when nothing matches', () => {
    expect(renderSkillInstruction([]).text).toBe('');
  });
});
