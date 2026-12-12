import { describe, it, expect, beforeEach } from 'vitest';
import {
  normalizeStatus,
  normalizePlanInput,
  renderPlan,
  planProgress,
  setPlan,
  getPlan,
  clearPlan,
  __resetPlans,
  type AgentPlan,
} from '@electron/modules/agent-bridge/plan-tracker';

beforeEach(() => {
  __resetPlans();
});

describe('normalizeStatus', () => {
  it('maps friendly aliases to the canonical vocabulary', () => {
    expect(normalizeStatus('todo')).toBe('pending');
    expect(normalizeStatus('in_progress')).toBe('running');
    expect(normalizeStatus('in-progress')).toBe('running');
    expect(normalizeStatus('doing')).toBe('running');
    expect(normalizeStatus('done')).toBe('complete');
    expect(normalizeStatus('finished')).toBe('complete');
    expect(normalizeStatus('failed')).toBe('error');
    expect(normalizeStatus('blocked')).toBe('error');
  });

  it('treats booleans and unknown/empty as sensible defaults', () => {
    expect(normalizeStatus(true)).toBe('complete');
    expect(normalizeStatus(false)).toBe('pending');
    expect(normalizeStatus(undefined)).toBe('pending');
    expect(normalizeStatus('something-weird')).toBe('pending');
    expect(normalizeStatus('  DONE  ')).toBe('complete');
  });
});

describe('normalizePlanInput', () => {
  it('parses the documented { steps:[{title,status}] } shape', () => {
    const plan = normalizePlanInput({
      summary: 'Build feature',
      steps: [
        { title: 'Write code', status: 'in_progress' },
        { title: 'Add tests', status: 'pending' },
      ],
    });
    expect(plan).toEqual({
      summary: 'Build feature',
      steps: [
        { id: 'step-1', title: 'Write code', status: 'running' },
        { id: 'step-2', title: 'Add tests', status: 'pending' },
      ],
    });
  });

  it('accepts a bare array of step strings', () => {
    const plan = normalizePlanInput(['First', 'Second']);
    expect(plan?.steps).toEqual([
      { id: 'step-1', title: 'First', status: 'pending' },
      { id: 'step-2', title: 'Second', status: 'pending' },
    ]);
  });

  it('tolerates alternate container and title/status keys (lenient small-model output)', () => {
    expect(normalizePlanInput({ plan: [{ step: 'A', state: 'done' }] })?.steps).toEqual([
      { id: 'step-1', title: 'A', status: 'complete' },
    ]);
    expect(normalizePlanInput({ todos: [{ task: 'B' }] })?.steps).toEqual([
      { id: 'step-1', title: 'B', status: 'pending' },
    ]);
    expect(normalizePlanInput({ items: [{ name: 'C', done: true }] })?.steps).toEqual([
      { id: 'step-1', title: 'C', status: 'complete' },
    ]);
  });

  it('skips empty/untitled steps and renumbers ids contiguously', () => {
    const plan = normalizePlanInput({
      steps: [{ title: 'Keep' }, { title: '   ' }, 'Also keep', { foo: 'bar' }],
    });
    expect(plan?.steps).toEqual([
      { id: 'step-1', title: 'Keep', status: 'pending' },
      { id: 'step-2', title: 'Also keep', status: 'pending' },
    ]);
  });

  it('returns null when no usable steps are present', () => {
    expect(normalizePlanInput(null)).toBeNull();
    expect(normalizePlanInput({})).toBeNull();
    expect(normalizePlanInput({ steps: [] })).toBeNull();
    expect(normalizePlanInput({ steps: [{ foo: 'bar' }] })).toBeNull();
    expect(normalizePlanInput('just a string')).toBeNull();
  });
});

describe('renderPlan / planProgress', () => {
  const plan: AgentPlan = {
    summary: 'Ship it',
    steps: [
      { id: 'step-1', title: 'Design', status: 'complete' },
      { id: 'step-2', title: 'Build', status: 'running' },
      { id: 'step-3', title: 'Test', status: 'pending' },
    ],
  };

  it('reports completion counts', () => {
    expect(planProgress(plan)).toEqual({ complete: 1, total: 3 });
  });

  it('renders a checkbox list with a progress header and summary', () => {
    const text = renderPlan(plan);
    expect(text).toContain('Plan (1/3 done) — Ship it');
    expect(text).toContain('[x] 1. Design');
    expect(text).toContain('[~] 2. Build');
    expect(text).toContain('[ ] 3. Test');
  });

  it('omits the summary segment when absent', () => {
    expect(renderPlan({ steps: [{ id: 'step-1', title: 'X', status: 'pending' }] })).toContain(
      'Plan (0/1 done)\n[ ] 1. X'
    );
  });
});

describe('store', () => {
  it('stamps updatedAt and round-trips per workspace key', () => {
    const stored = setPlan(
      '/ws/a',
      { steps: [{ id: 'step-1', title: 'A', status: 'pending' }] },
      123
    );
    expect(stored.updatedAt).toBe(123);
    expect(getPlan('/ws/a')).toEqual(stored);
    expect(getPlan('/ws/b')).toBeUndefined();
  });

  it('clears a stored plan', () => {
    setPlan('/ws/a', { steps: [{ id: 'step-1', title: 'A', status: 'pending' }] }, 1);
    clearPlan('/ws/a');
    expect(getPlan('/ws/a')).toBeUndefined();
  });
});
