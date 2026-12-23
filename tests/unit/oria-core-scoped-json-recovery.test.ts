import { expect, it, vi } from 'vitest';
import { createScopedJsonRecovery } from '../../electron/modules/oria-engine/scoped-json-recovery';
import type { RpeScopedJsonRecoveryOffer as Offer } from '../../electron/shared/rpe-workflow';

const success = {
  status: 'complete',
  outcome: 'completed',
  admission_id: 'admitted',
  oria_rpe_no_dispatch: true,
  oria_rpe_submission_id: 'submission',
};

function fixture() {
  let clock = 0;
  const publish = vi.fn<(ownerId: number, offer: Offer) => void>();
  const manager = createScopedJsonRecovery(publish, () => clock);
  const admission = manager.begin({
    ownerId: 7,
    sessionId: 'session',
    submissionId: 'submission',
    originalPrompt: 'Preview source.json',
    plan: { kind: 'read', source: 'source.json' },
    context: { fixed: 'source.json' },
  });
  manager.start('session', 7);
  return {
    publish,
    manager,
    admission,
    advance: () => {
      clock += 130_000;
    },
  };
}

it.each([true, false])(
  'requires correlated ACK and positive live evidence, early completion %s',
  (early) => {
    const f = fixture();
    if (early) {
      f.manager.complete('session', success, 7);
      expect(f.publish).not.toHaveBeenCalled();
      f.admission.acknowledge('admitted');
    } else {
      f.admission.acknowledge('admitted');
      expect(f.publish).not.toHaveBeenCalled();
      f.manager.complete('session', success, 7);
    }
    const offer = f.publish.mock.calls[0]![1];
    expect(f.manager.offer(8, 'session')).toBeNull();
    expect(f.manager.offer(7, 'other')).toBeNull();
    expect(f.manager.offer(7, 'session')).toBe(offer);
    expect(f.manager.consume(8, offer)).toBeUndefined();
    expect(f.manager.consume(7, { ...offer, sessionId: 'other' })).toBeUndefined();
    const ticket = f.manager.consume(7, offer)!;
    expect(ticket.context).toEqual({ fixed: 'source.json' });
    expect(f.manager.consume(7, offer)).toBeUndefined();
    expect(f.manager.discard(7, offer)).toBe(true);
    expect(ticket.isCurrent()).toBe(false);
  }
);

it.each([
  { oria_rpe_no_dispatch: 'true' },
  { oria_rpe_no_dispatch: false },
  { admission_id: 'other-admission' },
  { oria_rpe_submission_id: 'other-submission' },
])('fails closed without exact evidence %o', (field) => {
  const f = fixture();
  f.admission.acknowledge('admitted');
  f.manager.complete('session', { ...success, ...field }, 7);
  expect(f.publish).not.toHaveBeenCalled();
});

it('closes even an unpainted offer on next-message, owner changes, expiry and restart', () => {
  const f = fixture();
  f.manager.complete('session', success, 7);
  f.manager.clearSettled('session');
  f.admission.acknowledge('admitted');
  expect(f.publish).not.toHaveBeenCalled();
  for (const action of ['expire', 'switch', 'reset'] as const) {
    const current = fixture();
    current.admission.acknowledge('admitted');
    current.manager.complete('session', success, 7);
    const offer = current.publish.mock.calls[0]![1];
    if (action === 'expire') current.advance();
    else if (action === 'switch') current.manager.clearOwner(7, 'another-session');
    else current.manager.reset();
    expect(current.manager.consume(7, offer)).toBeUndefined();
  }
});

it('an owner can revoke a not-yet-visible admission on scope exit without a token', () => {
  const f = fixture();
  expect(f.manager.discard(8, { sessionId: 'session' })).toBe(false);
  expect(f.manager.discard(7, { sessionId: 'session' })).toBe(true);
  f.admission.acknowledge('admitted');
  f.manager.complete('session', success, 7);
  expect(f.publish).not.toHaveBeenCalled();
});

it.each(['ack', 'evidence', 'dispatch', 'during'] as const)(
  'revokes contradictory recovery evidence: %s',
  (mode) => {
    const f = fixture();
    f.admission.acknowledge('admitted');
    if (mode === 'ack') f.admission.acknowledge('different');
    if (mode === 'evidence')
      f.manager.complete('session', { ...success, admission_id: 'different' }, 7);
    f.manager.complete('session', success, 7);
    const offer = f.manager.offer(7, 'session');
    if (mode === 'dispatch' || mode === 'during') {
      if (!offer) throw Error('expected original offer');
      const ticket = mode === 'during' ? f.manager.consume(7, offer) : undefined;
      f.manager.complete('session', { ...success, oria_rpe_no_dispatch: false }, 7);
      if (mode === 'during') expect(ticket?.isCurrent()).toBe(false);
    }
    expect(f.manager.offer(7, 'session')).toBeNull();
    if (offer) expect(f.manager.consume(7, offer)).toBeUndefined();
  }
);
it('accepts repeated identical evidence once and ignores another submission', () => {
  const f = fixture();
  f.manager.complete('session', success, 7);
  f.manager.complete('session', success, 7);
  f.admission.acknowledge('admitted');
  f.admission.acknowledge('admitted');
  f.manager.complete('session', {
    ...success,
    oria_rpe_submission_id: 'unrelated',
    oria_rpe_no_dispatch: false,
  });
  expect(f.publish).toHaveBeenCalledOnce();
  expect(f.manager.offer(7, 'session')).toBeTruthy();
});
it('cannot consume an unissued or missing recovery reference', () => {
  const f = fixture();
  expect(f.manager.consume(7, { sessionId: 'session' } as never)).toBeUndefined();
  f.admission.acknowledge('admitted');
  f.manager.complete('session', success, 7);
  expect(f.manager.offer(7, 'session')).not.toBeNull();
});

it.each([undefined, 6, 8])('invalidates a mismatched execution generation %s', (generation) => {
  const f = fixture();
  f.admission.acknowledge('admitted');
  f.manager.complete('session', success, generation);
  f.manager.complete('session', success, 7);
  expect(f.publish).not.toHaveBeenCalled();
});
