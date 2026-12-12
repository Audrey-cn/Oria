import { type ReactNode } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>();
  return { ...actual, createPortal: (node: ReactNode) => node };
});

// ThreadRow 渲染计数：SidebarContent 每次渲染都会重渲染其可见会话行，
// 因此 ThreadRow 渲染次数是 SidebarContent 渲染次数的稳定代理。
const counters = vi.hoisted(() => ({ threadRowRenders: 0 }));
vi.mock('../../src/widgets/codex-shell/ui/ThreadRow', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/widgets/codex-shell/ui/ThreadRow')>();
  return {
    ...actual,
    ThreadRow: (props: React.ComponentProps<typeof actual.ThreadRow>) => {
      counters.threadRowRenders += 1;
      return actual.ThreadRow(props);
    },
  };
});

import type { ChatSession } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import {
  retainConversationSelection,
  selectVisibleConversations,
  toggleConversationSelection,
} from '../../src/widgets/codex-shell/model/conversation-management';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';

const englishSettings = { language: 'en' } as AppSettings;

const SESSION_COUNT = 3;
const JITTER_ROUNDS = 30;

function session(index: number, id = `session-${index}`): ChatSession {
  return {
    id,
    title: `Session ${index}`,
    description: '',
    updatedAt: new Date('2026-08-30T00:00:00.000Z'),
    messages: [],
    mode: 'auto',
    kind: 'root',
    workspaceKind: 'projectless',
    pinned: false,
  };
}

function jitterSessions(): ChatSession[] {
  // 每次调用都返回「内容等价但引用全新」的会话数组 —— 模拟 mock 预览下
  // 数据源跨渲染引用抖动的形态（根因二要素之一：availableSessionIds 引用抖动）。
  return Array.from({ length: SESSION_COUNT }, (_, index) => session(index));
}

let renderer: RenderedTree | undefined;

beforeEach(() => {
  counters.threadRowRenders = 0;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useSidebarStore.setState({
    organizeMode: 'projects',
    collapsedGroups: {},
    collapsedSections: {},
    isActivityMode: false,
    activityFilter: 'all',
    chatSearchOpen: false,
    threadSortKey: 'updated_at',
  });
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

function contentProps(
  overrides: Partial<React.ComponentProps<typeof SidebarContent>> = {}
): React.ComponentProps<typeof SidebarContent> {
  return {
    sessions: jitterSessions(),
    profileHandoffWorkflows: [],
    projects: [],
    automations: [],
    connectionGroups: [],
    taskStatusBySessionId: {},
    subagentSummaryBySessionId: {},
    queuedTurnCountBySessionId: {},
    pausedTurnQueueBySessionId: {},
    currentSessionId: '',
    settings: englishSettings,
    projectListState: { loadState: 'ready', error: null },
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onContextMenu: vi.fn(),
    onProjectContextMenu: vi.fn(),
    onSelectProject: vi.fn(),
    onCreateProject: vi.fn(),
    onArchiveSessions: vi.fn(),
    ...overrides,
  };
}

describe('R5-1 sidebar render loop regression', () => {
  it('returns the original set reference when the retained result is content-equivalent (bailout invariant)', () => {
    const selected = new Set(['one', 'two']);
    // 全部选中 id 仍在可用列表 → 结果与入参内容等价 → 必须返回原引用（React bailout 依据）
    expect(retainConversationSelection(selected, ['one', 'two', 'three', 'four'])).toBe(selected);
    // 空选集同样满足不变式（修复前每次返回新 Set，挂载期即触发一轮多余渲染）
    const empty = new Set<string>();
    expect(retainConversationSelection(empty, ['one', 'two'])).toBe(empty);
    expect(retainConversationSelection(empty, [])).toBe(empty);
  });

  it('still prunes removed ids and returns a new set when content changes', () => {
    const selected = new Set(['one', 'hidden', 'deleted']);
    const next = retainConversationSelection(selected, ['one', 'hidden', 'other']);
    expect(next).not.toBe(selected);
    expect([...next]).toEqual(['one', 'hidden']);
    // 可用列表含重复 id 时输出不重复、单元素选中在剩余列表中被保留
    expect([...retainConversationSelection(new Set(['a']), ['a', 'a'])]).toEqual(['a']);
    // 既有辅助函数语义不受影响（只新增 bailout，不改 toggle/select 的语义）
    expect([...selectVisibleConversations(['one', 'one', 'two'])]).toEqual(['one', 'two']);
    expect([...toggleConversationSelection(new Set(['one']), 'one')]).toEqual([]);
    expect([...toggleConversationSelection(new Set(['one']), 'two')]).toEqual(['one', 'two']);
  });

  it('churns content-equivalent prop references across many rounds without a setState render loop', () => {
    act(() => {
      renderer = create(<SidebarContent {...contentProps()} />);
    });

    // 每轮传入全新引用（新对象 + 新数组）但内容等价 —— 对应根因描述的
    // 「availableSessionIds 跨渲染引用抖动」。修复前每轮 effect 无条件 setState
    // 新 Set → 每轮固定多出一次 SidebarContent 自身渲染（ThreadRow 随之翻倍）；
    // 修复后 setSelectedSessionIds 收到原引用 → React bailout → 每轮仅由
    // props 驱动的 1 次渲染。JITTER_ROUNDS*SESSION_COUNT 即「一轮一渲染」上限，
    // 翻倍必然击穿（修复前实测 ≈ 2×(ROUNDS+1)×SESSION_COUNT）。
    for (let round = 0; round < JITTER_ROUNDS; round += 1) {
      act(() => {
        renderer!.update(<SidebarContent {...contentProps()} />);
      });
    }

    const renderedRows = renderer!.root.findAllByProps({ 'data-sidebar-thread-title': true });
    expect(renderedRows).toHaveLength(SESSION_COUNT);
    expect(counters.threadRowRenders).toBeLessThanOrEqual((JITTER_ROUNDS + 1) * SESSION_COUNT);
    // 本轮无 "Maximum update depth exceeded"：若循环复现，act 会在渲染链
    // 超过 React 嵌套更新上限时抛错（depth 错误），此处自然失败。
  });
});
