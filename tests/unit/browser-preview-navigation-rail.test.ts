/** @vitest-environment jsdom */

import { afterEach, describe, expect, it } from 'vitest';
import { applyBrowserPreviewPreferences } from '../../src/dev/browserRuntimeMock';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { previewHistoryMessages, readState } from '../../src/dev/mock-data/state';
import { readSummaryPanelPinned } from '../../src/widgets/codex-shell';

function setSearch(query: string) {
  window.history.replaceState(null, '', query ? `/?${query}` : '/');
}

describe('browser preview navigation rail seed', () => {
  afterEach(() => {
    setSearch('');
    window.localStorage.clear();
  });

  it('seeds at least the Codex minimum of four user messages', () => {
    const messages = previewHistoryMessages();
    expect(messages.filter((message) => message.role === 'user')).toHaveLength(4);
  });

  it('returns seeded history only for the explicit preview session', async () => {
    setSearch('mockSession=1&mockHistory=1');
    const state = readState();
    expect(state.sessions).toHaveLength(1);
    const api = createMockApi(state);

    await expect(api.oriaCore.getHistory('preview-session-001')).resolves.toHaveLength(8);
    await expect(api.oriaCore.getHistory('other-session')).resolves.toEqual([]);
  });

  it('keeps regular mock sessions empty without mockHistory', async () => {
    setSearch('mockSession=1');
    const api = createMockApi(readState());
    await expect(api.oriaCore.getHistory('preview-session-001')).resolves.toEqual([]);
  });

  it('unpins the preview summary only for the explicit preview session', () => {
    setSearch('mockSession=1&mockHistory=1&sessionId=preview-session-001');
    window.localStorage.setItem(
      'new-cc:summary-panel:v2',
      JSON.stringify({ defaultPinned: true, pinnedBySession: {} })
    );

    applyBrowserPreviewPreferences();
    expect(readSummaryPanelPinned('preview-session-001')).toBe(true);

    setSearch(
      'mockOriaCore=1&mockSession=1&mockHistory=1&sessionId=preview-session-001&mockSummary=0'
    );
    applyBrowserPreviewPreferences();
    expect(readSummaryPanelPinned('preview-session-001')).toBe(false);
  });
});
