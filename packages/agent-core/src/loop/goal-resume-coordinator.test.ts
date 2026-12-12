import { describe, it, expect } from 'vitest';
import { GoalResumeCoordinator } from './goal-resume-coordinator';

describe('GoalResumeCoordinator', () => {
  it('does not resume on a natural stop', () => {
    const c = new GoalResumeCoordinator();
    expect(c.evaluate({ stopReason: 'stop', producedOutput: true }).resume).toBe(false);
  });

  it('does not resume on abort or error', () => {
    const c = new GoalResumeCoordinator();
    expect(c.evaluate({ stopReason: 'aborted', producedOutput: false }).resume).toBe(false);
    expect(c.evaluate({ stopReason: 'error', producedOutput: false }).resume).toBe(false);
  });

  it('resumes after a step cap, bounded by the resume cap', () => {
    const c = new GoalResumeCoordinator({ maxResumes: 2 });
    expect(c.evaluate({ stopReason: 'max_steps', producedOutput: true }).resume).toBe(true);
    expect(c.evaluate({ stopReason: 'max_steps', producedOutput: true }).resume).toBe(true);
    const third = c.evaluate({ stopReason: 'max_steps', producedOutput: true });
    expect(third.resume).toBe(false);
    expect(third.reason).toContain('cap');
  });

  it('abandons the goal after consecutive no-progress resumes', () => {
    const c = new GoalResumeCoordinator({ maxResumes: 5, noProgressLimit: 2 });
    expect(c.evaluate({ stopReason: 'tool_storm', producedOutput: false }).resume).toBe(true);
    const stopped = c.evaluate({ stopReason: 'tool_storm', producedOutput: false });
    expect(stopped.resume).toBe(false);
    expect(stopped.reason).toContain('no progress');
  });

  it('does not resume when the evaluator result is unknown', () => {
    const c = new GoalResumeCoordinator();
    const decision = c.evaluate({
      stopReason: 'stop',
      producedOutput: true,
      evaluation: {
        status: 'unknown',
        reason: 'Evaluator returned an invalid response.',
      },
    });

    expect(decision).toMatchObject({ resume: false, attempt: 0 });
    expect(decision.reason).toContain('unknown');
  });
});
