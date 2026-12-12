import { describe, expect, it } from 'vitest';
import { automationStateLabel } from '../../src/features/automation-management/data/scheduleUtils';
import { getAutomationLabels, type AutomationItem } from '../../src/features/automation-management';

describe('automation recovery status label', () => {
  it('exposes needs-review instead of presenting recovered work as active', () => {
    const item = {
      id: 'automation-1',
      name: 'Recovered work',
      enabled: true,
      status: 'needs-review',
    } as AutomationItem;

    expect(automationStateLabel({ automationStatusNeedsReview: 'Needs review' }, item)).toBe(
      'Needs review'
    );
  });

  it('provides localized needs-review labels in both supported locales', () => {
    expect(getAutomationLabels('en').automationStatusNeedsReview).toBe('Needs review');
    expect(getAutomationLabels('zh').automationStatusNeedsReview).toBe('待审查');
  });
});
