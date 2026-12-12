import { describe, it, expect } from 'vitest';
import { HeuristicSystemOneJudge } from './system-one-judge';

describe('SystemOneJudgePort (HeuristicSystemOneJudge)', () => {
  it('evaluates binary noul judgments with bounded probabilities', async () => {
    const judge = new HeuristicSystemOneJudge();
    const yes = await judge.noul(
      'User wants to navigate checkout.stripe.com payment page',
      'payment checkout stripe'
    );
    expect(yes.answer).toBe(true);
    expect(yes.probability).toBeGreaterThanOrEqual(0.5);

    const no = await judge.noul('Format markdown README table', 'payment checkout stripe');
    expect(no.answer).toBe(false);
    expect(no.probability).toBeLessThan(0.5);
  });

  it('selects best discrete option via choice primitive', async () => {
    const judge = new HeuristicSystemOneJudge();
    const res = await judge.choice(
      'Open browser screenshot on localhost:5173',
      'Which tool group should activate?',
      ['coding', 'browser', 'memory']
    );
    expect(res.selected).toBe('browser');
    expect(res.probabilities.browser).toBeGreaterThan(res.probabilities.coding);
  });

  it('scores content on a bounded ordered scale', async () => {
    const judge = new HeuristicSystemOneJudge();
    const res = await judge.score(
      'Cross-project architecture synergy between agent harness and memory starmap',
      'architecture synergy memory harness',
      { min: 1, max: 5 }
    );
    expect(res.score).toBeGreaterThanOrEqual(4);
    expect(res.score).toBeLessThanOrEqual(5);
    expect(res.normalized).toBeGreaterThan(0.7);
  });
});
