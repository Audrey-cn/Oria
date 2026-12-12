import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FolderPlus } from 'lucide-react';

import { InlineActions } from '../../src/widgets/codex-shell/ui/InlineActions';

describe('sidebar inline actions accessibility', () => {
  it('reveals actions for keyboard focus and draws a visible focus indicator', () => {
    const html = renderToStaticMarkup(
      <InlineActions
        absolutePositioned
        actions={[
          {
            id: 'restore-project',
            icon: FolderPlus,
            label: 'Re-add project',
            onClick: () => undefined,
          },
        ]}
      />
    );

    expect(html).toContain('group-focus-within:opacity-100');
    expect(html).toContain('group-focus-within:pointer-events-auto');
    expect(html).toContain('focus-visible:ring-1');
  });
});
