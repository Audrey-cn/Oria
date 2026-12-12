import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillCreationReceipt } from '../../src/modules/chat-shell/components/SkillCreationReceipt';
import { collectCreatedSkills } from '../../src/modules/chat-shell/model/createdSkills';
import type { RunBlock } from '../../src/entities/run';

const created: RunBlock = {
  id: 'skill-1',
  kind: 'tool',
  title: 'skill_manage',
  toolName: 'skill_manage',
  status: 'complete',
  input: { action: 'create', name: 'release-notes' },
  result: JSON.stringify({ success: true, name: 'release-notes', path: '/skills/release-notes' }),
};
let renderer: RenderedTree | undefined;
const deleteLocalSkill = vi.fn();
const getHubSkillDetail = vi.fn();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  deleteLocalSkill.mockReset().mockResolvedValue({ ok: true, message: 'deleted' });
  getHubSkillDetail.mockReset().mockResolvedValue({
    name: 'release-notes',
    content: '# Release notes',
    path: '/skills/release-notes/SKILL.md',
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCore: { deleteLocalSkill, getHubSkillDetail },
    },
  });
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

describe('created skill detection', () => {
  it('recognizes both create tools and deduplicates snapshots by skill identity', () => {
    expect(
      collectCreatedSkills([
        created,
        { ...created, id: 'copy' },
        {
          ...created,
          id: 'legacy',
          title: 'create_skill',
          toolName: 'create_skill',
          input: { name: 'review-code' },
          result: 'Successfully created skill: review-code',
        },
      ])
    ).toEqual([{ name: 'release-notes' }, { name: 'review-code' }]);
  });
  it('never offers undo for updates, running, rejected or failed creates', () => {
    expect(
      collectCreatedSkills([
        { ...created, input: { action: 'patch', name: 'existing' } },
        { ...created, status: 'running' },
        { ...created, status: 'error' },
        { ...created, result: '{"success":false,"error":"already exists"}' },
        { ...created, result: '{"status":"error","message":"already exists"}' },
        { ...created, result: 'Error: skill already exists' },
        { ...created, result: '' },
      ])
    ).toEqual([]);
  });
});

describe('current skill runtime contracts', () => {
  it('detects each successful create in an operations/results batch', () => {
    expect(
      collectCreatedSkills([
        {
          ...created,
          input: {
            operations: [
              { action: 'create', name: 'first' },
              { action: 'patch', name: 'existing' },
              { action: 'create', name: 'second' },
            ],
          },
          result: JSON.stringify({
            success: true,
            operations_applied: 3,
            results: [
              { name: 'first', action: 'create', file_path: null, success: true },
              { name: 'existing', action: 'patch', file_path: null, success: true },
              { name: 'second', action: 'create', file_path: null, success: true },
            ],
          }),
        },
      ])
    ).toEqual([{ name: 'first' }, { name: 'second' }]);
  });
  it('does not claim creation for staged writes or rolled-back batches', () => {
    const staged = {
      success: true,
      staged: true,
      pending_id: 'p1',
      gist: 'create skill',
      message: 'Staged for approval',
    };
    const batch = { operations: [{ action: 'create', name: 'first' }] };
    expect(
      collectCreatedSkills([
        { ...created, result: JSON.stringify(staged) },
        { ...created, input: batch, result: JSON.stringify(staged) },
        {
          ...created,
          input: batch,
          result: JSON.stringify({
            success: false,
            results: [{ name: 'first', action: 'create', success: true }],
          }),
        },
      ])
    ).toEqual([]);
  });
});

describe('skill creation receipt', () => {
  const languages = [
    {
      language: 'en',
      status: 'Skill saved · release-notes',
      view: 'View',
      undo: 'Undo',
      undone: '✓ Undone: release-notes',
    },
    {
      language: 'zh',
      status: '已自动沉淀技能 · release-notes',
      view: '查看',
      undo: '撤销',
      undone: '✓ 已撤销：release-notes',
    },
  ] as const;
  const mount = (onOpenPreview = vi.fn(), language: 'zh' | 'en' = 'en') => {
    act(() => {
      renderer = create(
        <SkillCreationReceipt
          skill={{ name: 'release-notes' }}
          language={language}
          profile="writer"
          onOpenPreview={onOpenPreview}
        />
      );
    });
    return onOpenPreview;
  };
  const button = (label: string) =>
    renderer!.root.findAllByType('button').find((node) => node.children.join('') === label)!;
  it.each(languages)(
    'keeps the $language receipt muted and actions keyboard-accessible until hover or focus',
    ({ language, status, view, undo }) => {
      mount(vi.fn(), language);
      const receipt = renderer!.root.findByProps({ 'data-skill-creation-receipt': true });
      expect(receipt.props.className.split(' ')).toEqual(
        expect.arrayContaining(['group', 'min-w-0', 'text-xs', 'text-text-500'])
      );
      const statusLine = renderer!.root.findByProps({ role: 'status' });
      expect(statusLine.children.join('')).toBe(status);
      expect(statusLine.props.className.split(' ')).toContain('truncate');
      const actions = button(view).parent!;
      expect(actions).toBe(button(undo).parent);
      expect(actions.props.className.split(' ')).toEqual(
        expect.arrayContaining([
          'opacity-0',
          'group-hover:opacity-100',
          'group-focus-within:opacity-100',
          'transition-opacity',
        ])
      );
      for (const action of [button(view), button(undo)]) {
        expect(action.props.disabled).toBe(false);
        expect(action.props.tabIndex).toBeUndefined();
        expect(action.props.hidden).toBeUndefined();
        expect(action.props['aria-hidden']).toBeUndefined();
      }
    }
  );
  it.each(languages)(
    'opens the authoritative skill file in $language for the creating profile',
    async ({ language, view }) => {
      const open = mount(vi.fn(), language);
      await act(async () => {
        await button(view).props.onClick();
      });
      expect(getHubSkillDetail).toHaveBeenCalledWith({ profile: 'writer', name: 'release-notes' });
      expect(open).toHaveBeenCalledWith('/skills/release-notes/SKILL.md');
    }
  );
  it('uses authorized skill content when the skill lies outside the project filesystem', async () => {
    const openDocument = vi.fn();
    const openPath = vi.fn();
    act(() => {
      renderer = create(
        <SkillCreationReceipt
          skill={{ name: 'release-notes' }}
          language="en"
          profile="writer"
          onOpenPreview={openPath}
          onOpenSkillPreview={openDocument}
        />
      );
    });
    await act(async () => {
      await button('View').props.onClick();
    });
    expect(openDocument).toHaveBeenCalledWith({
      name: 'release-notes',
      content: '# Release notes',
      path: '/skills/release-notes/SKILL.md',
    });
    expect(openPath).not.toHaveBeenCalled();
  });
  it('does not open an old skill document after its conversation has unmounted', async () => {
    let finish!: (value: { name: string; path: string; content: string }) => void;
    getHubSkillDetail.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const open = mount();
    let pending!: Promise<void>;
    act(() => {
      pending = button('View').props.onClick();
    });
    act(() => {
      renderer!.unmount();
    });
    await act(async () => {
      finish({
        name: 'release-notes',
        path: '/skills/release-notes/SKILL.md',
        content: '# Old skill',
      });
      await pending;
    });
    expect(open).not.toHaveBeenCalled();
  });
  it.each(languages)(
    'deletes only on $language undo and replaces actions with a compact undone status',
    async ({ language, undo, undone }) => {
      mount(vi.fn(), language);
      expect(deleteLocalSkill).not.toHaveBeenCalled();
      await act(async () => {
        await button(undo).props.onClick();
      });
      expect(deleteLocalSkill).toHaveBeenCalledExactlyOnceWith({
        profile: 'writer',
        name: 'release-notes',
      });
      expect(renderer!.root.findByProps({ role: 'status' }).children.join('')).toBe(undone);
      expect(renderer!.root.findAllByType('button')).toHaveLength(0);
    }
  );
  it.each(languages)(
    'shows failed $language undo inline and permits retry without claiming success',
    async ({ language, status, undo, undone }) => {
      deleteLocalSkill.mockResolvedValueOnce({ ok: false, message: 'locked' });
      mount(vi.fn(), language);
      await act(async () => {
        await button(undo).props.onClick();
      });
      expect(renderer!.root.findByProps({ role: 'alert' }).children.join('')).toContain('locked');
      expect(renderer!.root.findByProps({ role: 'status' }).children.join('')).toBe(status);
      expect(button(undo).props.disabled).toBe(false);
      await act(async () => {
        await button(undo).props.onClick();
      });
      expect(renderer!.root.findByProps({ role: 'status' }).children.join('')).toBe(undone);
    }
  );
});
