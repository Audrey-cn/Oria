import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';

import {
  projectOriaCoreArchivedSessions,
  projectOriaCoreProductSessions,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type {
  OriaCoreChatProjection,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';
import { CodexHeader } from '../../src/widgets/codex-shell/ui/CodexHeader';
import { ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';

/**
 * R8B-GUI-03: an empty/whitespace original session title must render the
 * localized default ("New chat" / 新对话) on both visible rows — the sidebar
 * session row and the thread-header title bar. The English UI must never show
 * CJK defaults. Stored titles that are genuinely Chinese user content are
 * never rewritten.
 */

vi.mock('../../src/shared/ui/Popover', () => ({
  Popover: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div>{children}</div> : null,
}));

vi.mock('../../src/shared/hooks', () => ({
  useInbox: () => ({ items: [], unreadCount: 0 }),
}));

vi.mock('../../src/shared/hooks/useEscapeDismissLayer', () => ({
  useEscapeDismissLayer: vi.fn(),
}));

vi.mock('../../src/entities/thread-runtime', () => ({
  selectThreadGoal: () => null,
  useThreadRuntimeSnapshot: () => null,
}));

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
const noOp = () => undefined;

function session(
  overrides: Partial<OriaCoreSessionView> & { sessionId: string }
): OriaCoreSessionView {
  return {
    storedSessionId: `stored-${overrides.sessionId}`,
    parentSessionId: null,
    title: '',
    workspaceKind: 'projectless',
    projectId: null,
    cwd: null,
    profile: null,
    updatedAt: '2026-08-22T00:00:00.000Z',
    pinned: false,
    semanticArchive: null,
    ...overrides,
  };
}

const projection: OriaCoreChatProjection = {
  status: { state: 'ready', version: 'fixture-version', commit: 'fixture-commit' },
  sessions: [
    session({ sessionId: 'empty-title', title: '' }),
    session({ sessionId: 'whitespace-title', title: '   ' }),
    session({ sessionId: 'user-title', title: '用户的真实标题' }),
  ],
  archivedSessions: [
    session({ sessionId: 'archived-empty', title: '' }),
    session({ sessionId: 'archived-user', title: '归档的中文标题' }),
  ],
  profileHandoffCatalog: { workflows: [], handoffs: [], tombstones: [] },
  availableProfiles: [],
  activeSessionId: 'empty-title',
  messages: [],
  streamingText: '',
  pendingPrompt: null,
  approvalsBySession: {},
  tools: [],
  activeTurnStatus: 'idle',
};

function renderThreadRow(
  sessions: ReturnType<typeof projectOriaCoreProductSessions>[number],
  language: 'en' | 'zh'
) {
  return renderToStaticMarkup(
    <ThreadRow
      {...({
        session: sessions,
        currentSessionId: 'other-thread',
        language,
        onSelect: noOp,
        onContextMenu: noOp,
      } as unknown as ComponentProps<typeof ThreadRow>)}
    />
  );
}

function renderTitleBar(title: string, language: 'en' | 'zh') {
  return renderToStaticMarkup(
    <CodexHeader
      title={title}
      language={language}
      activityCount={0}
      activityStatus="idle"
      isWorkspaceOpen={false}
      isProgressOpen={false}
      activeView="files"
      isSidebarOpen={true}
      threadId="thread-1"
      onToggleSidebar={noOp}
    />
  );
}

describe('session default title localization (R8B-GUI-03)', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    vi.stubGlobal('window', {
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      electronAPI: {},
      localStorage: { getItem: () => null, setItem: () => undefined },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('projects English defaults for empty and whitespace titles without CJK', () => {
    const rows = projectOriaCoreProductSessions(projection, [], [], 'en');
    expect(rows[0]?.title).toBe('New chat');
    expect(rows[1]?.title).toBe('New chat');
    expect(rows[0]?.title).not.toMatch(CJK);
    expect(rows[1]?.title).not.toMatch(CJK);
    // Genuine Chinese user content is never rewritten.
    expect(rows[2]?.title).toBe('用户的真实标题');

    const archived = projectOriaCoreArchivedSessions(projection.archivedSessions, 'en');
    expect(archived[0]?.title).toBe('New chat');
    expect(archived[0]?.title).not.toMatch(CJK);
    expect(archived[1]?.title).toBe('归档的中文标题');
  });

  it('projects Chinese defaults for zh', () => {
    const rows = projectOriaCoreProductSessions(projection, [], [], 'zh');
    expect(rows[0]?.title).toBe('新对话');
    expect(rows[1]?.title).toBe('新对话');

    const archived = projectOriaCoreArchivedSessions(projection.archivedSessions, 'zh');
    expect(archived[0]?.title).toBe('新对话');
  });

  it('renders the sidebar row and the title bar in English without CJK for empty-title sessions', () => {
    const rows = projectOriaCoreProductSessions(projection, [], [], 'en');
    const empty = rows[0]!;
    const whitespace = rows[1]!;

    // Row 1: the sidebar session row.
    const sidebarRow = renderThreadRow(empty, 'en');
    expect(sidebarRow).toContain('New chat');
    expect(sidebarRow).not.toMatch(CJK);
    const whitespaceRow = renderThreadRow(whitespace, 'en');
    expect(whitespaceRow).toContain('New chat');
    expect(whitespaceRow).not.toMatch(CJK);

    // Row 2: the thread-header title bar.
    const titleBar = renderTitleBar(empty.title, 'en');
    expect(titleBar).toContain('New chat');
    expect(titleBar).not.toMatch(CJK);
  });

  it('renders 新对话 on both rows in the zh UI', () => {
    const rows = projectOriaCoreProductSessions(projection, [], [], 'zh');
    const empty = rows[0]!;

    const sidebarRow = renderThreadRow(empty, 'zh');
    expect(sidebarRow).toContain('新对话');

    const titleBar = renderTitleBar(empty.title, 'zh');
    expect(titleBar).toContain('新对话');
  });

  it('keeps genuine Chinese user titles on both rows in the English UI', () => {
    const rows = projectOriaCoreProductSessions(projection, [], [], 'en');
    const userTitle = rows[2]!;

    expect(renderThreadRow(userTitle, 'en')).toContain('用户的真实标题');
    expect(renderTitleBar(userTitle.title, 'en')).toContain('用户的真实标题');
  });

  it('has no hardcoded 新对话 title fallback left in the product shell sources', () => {
    for (const file of [
      'src/modules/oria-shell/components/OriaCoreChatShell.tsx',
      'src/modules/oria-shell/model/projectOriaCoreProductShell.ts',
    ]) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8');
      expect(source, file).not.toMatch(/(['"])新对话\1/);
    }
  });
});
