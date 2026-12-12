import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildLiveStarterCards,
  classifyStarterWorkspace,
} from '../../src/features/usage-tracking/model/buildLiveStarterCards';
import { UsageWelcomeDashboard } from '../../src/features/usage-tracking/ui/UsageWelcomeDashboard';

const now = Date.parse('2026-12-07T12:00:00Z');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('buildLiveStarterCards', () => {
  it('shows branch and changed file count when the tree is dirty', () => {
    const [card] = buildLiveStarterCards({
      language: 'en',
      projectName: 'Oria',
      workspacePath: '/work/Oria',
      workspaceName: 'Oria',
      git: { branch: 'master', changedFileCount: 4 },
      now,
    });
    expect(card.title).toBe('Continue Oria uncommitted work');
    expect(card.meta).toBe('master · 4 modified files');
    expect(card.prompt).toContain('master');
    expect(card.prompt).toContain('4 modified files');

    const [zhCard] = buildLiveStarterCards({
      language: 'zh',
      projectName: 'Oria',
      workspacePath: '/work/Oria',
      git: { branch: 'master', changedFileCount: 4 },
      now,
    });
    expect(zhCard.title).toBe('继续「Oria」未提交改动');
    expect(zhCard.meta).toBe('master · 4 个改动文件');
  });

  it('falls back to the recent thread when Git is clean', () => {
    const [card] = buildLiveStarterCards({
      language: 'en',
      projectName: 'Oria',
      workspacePath: '/work/Oria',
      git: { branch: 'main', changedFileCount: 0 },
      sessions: [
        {
          sessionId: 'recent',
          cwd: '/work/Oria',
          title: 'Refactor exports',
          updatedAt: '2026-12-07T08:00:00Z',
        },
      ],
      now,
    });
    expect(card.title).toBe('Resume recent thread: Refactor exports');
    expect(card.meta).toBe('main · 0 modified files');
    expect(card.prompt).toContain('main');
  });

  it('builds a 72h multi-session progress card across workspaces', () => {
    const cards = buildLiveStarterCards({
      language: 'en',
      projectName: 'Oria',
      workspacePath: '/work/Oria',
      sessions: [
        {
          sessionId: 'a',
          cwd: '/work/A',
          title: 'Ship routing',
          updatedAt: '2026-12-07T10:00:00Z',
        },
        { sessionId: 'b', cwd: '/work/B', title: 'Review docs', updatedAt: '2026-12-06T18:00:00Z' },
      ],
      now,
    });
    expect(cards[1].title).toBe('Review recent 72h progress & follow-ups');
    expect(cards[1].hint).toBe('2 threads · 2 workspaces');
    expect(cards[1].prompt).toContain('72 hours');
  });

  it('detects code, docs, and empty workspaces for the deep card', () => {
    expect(classifyStarterWorkspace([{ name: 'package.json', type: 'file' }])).toBe('code');
    expect(
      classifyStarterWorkspace([
        { name: 'README.md', type: 'file' },
        { name: 'docs', type: 'directory' },
      ])
    ).toBe('docs');
    expect(classifyStarterWorkspace([])).toBe('empty');

    const base = { language: 'en' as const, projectName: 'Oria', now };
    expect(buildLiveStarterCards({ ...base, workspaceKind: 'code' })[2].title).toBe(
      'Audit Oria architecture & test health'
    );
    expect(buildLiveStarterCards({ ...base, workspaceKind: 'docs' })[2].title).toBe(
      'Synthesize Oria docs & key insights'
    );
    expect(buildLiveStarterCards({ ...base, workspaceKind: 'empty' })[2].title).toBe(
      'Summarize workspace'
    );
  });

  it('degrades to three clean starter cards without any local signals', async () => {
    vi.stubGlobal('electronAPI', undefined);
    render(createElement(UsageWelcomeDashboard, { language: 'en' }));
    await act(async () => {});
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(screen.getByRole('button', { name: /Open workspace/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /Start multi-agent research/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /Summarize workspace/ })).toBeVisible();
  });
});
