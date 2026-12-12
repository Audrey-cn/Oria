import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AutomationTriggersEditor } from '../../src/features/automation-management/ui/AutomationTriggersEditor';
import type { AutomationTrigger } from '../../src/features/automation-management/model/types';

function render(triggers: AutomationTrigger[], language = 'en') {
  return renderToStaticMarkup(
    <AutomationTriggersEditor triggers={triggers} onChange={vi.fn()} language={language} />
  );
}

describe('AutomationTriggersEditor', () => {
  it('shows the empty state and one add button per trigger kind', () => {
    const html = render([]);
    expect(html).toContain('No event triggers');
    expect(html).toContain('data-automation-trigger-add="inbox-status"');
    expect(html).toContain('data-automation-trigger-add="file-change"');
    expect(html).toContain('data-automation-trigger-add="session-end"');
  });

  it('renders an inbox-status trigger with its status select', () => {
    const html = render([{ kind: 'inbox-status', status: 'needs-review' }]);
    expect(html).toContain('data-automation-trigger="inbox-status"');
    expect(html).toContain('Enters status');
    // The selected status option is marked.
    expect(html).toContain('Needs review');
  });

  it('renders a file-change trigger with its path field', () => {
    const html = render([{ kind: 'file-change', path: '/repo/src' }]);
    expect(html).toContain('data-automation-trigger="file-change"');
    expect(html).toContain('Watch path');
    expect(html).toContain('/repo/src');
  });

  it('renders a session-end trigger', () => {
    const html = render([{ kind: 'session-end' }]);
    expect(html).toContain('data-automation-trigger="session-end"');
  });

  it('localizes to Chinese', () => {
    const html = render([{ kind: 'inbox-status', status: 'done' }], 'zh');
    expect(html).toContain('事件触发');
    expect(html).toContain('收件箱状态');
  });
});
