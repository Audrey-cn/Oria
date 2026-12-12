import { describe, expect, it, vi } from 'vitest';
import {
  resolveCommandPaletteSelection,
  type CommandItem,
} from '../../src/shared/ui/CommandPalette';

describe('CommandPalette selection', () => {
  it('executes the only narrowed result before the selected-index reset effect flushes', () => {
    const currentHandler = vi.fn();
    const attentionHandler = vi.fn();
    const commands: CommandItem[] = [
      { id: 'current', label: 'Current root task', handler: currentHandler },
      { id: 'attention', label: 'Attention root task', handler: attentionHandler },
    ];
    const staleIndex = resolveCommandPaletteSelection(commands, 'root task', 1).activeIndex;

    const narrowed = resolveCommandPaletteSelection(commands, 'Attention root task', staleIndex);
    narrowed.activeCommand?.handler();

    expect(narrowed.filtered).toHaveLength(1);
    expect(narrowed.activeIndex).toBe(0);
    expect(attentionHandler).toHaveBeenCalledOnce();
    expect(currentHandler).not.toHaveBeenCalled();
  });

  it('clamps negative and oversized selection indexes to the non-empty result bounds', () => {
    const commands: CommandItem[] = [
      { id: 'first', label: 'First command', handler: vi.fn() },
      { id: 'second', label: 'Second command', handler: vi.fn() },
    ];

    expect(resolveCommandPaletteSelection(commands, '', -1)).toMatchObject({
      activeIndex: 0,
      activeCommand: commands[0],
    });
    expect(resolveCommandPaletteSelection(commands, '', 99)).toMatchObject({
      activeIndex: 1,
      activeCommand: commands[1],
    });
  });

  it('uses no active selection for an empty result before selecting the first later result', () => {
    const commands: CommandItem[] = [{ id: 'first', label: 'First command', handler: vi.fn() }];

    expect(resolveCommandPaletteSelection(commands, 'no match', -1)).toMatchObject({
      filtered: [],
      activeIndex: -1,
      activeCommand: undefined,
    });
    expect(resolveCommandPaletteSelection(commands, 'First', -1)).toMatchObject({
      activeIndex: 0,
      activeCommand: commands[0],
    });
  });

  it('selects and executes the same grouped item when input categories are interleaved', () => {
    const firstFile = vi.fn();
    const firstTask = vi.fn();
    const secondFile = vi.fn();
    const secondTask = vi.fn();
    const commands: CommandItem[] = [
      { id: 'file-first', label: 'First file', category: 'Files', handler: firstFile },
      { id: 'task-first', label: 'First task', category: 'Tasks', handler: firstTask },
      { id: 'file-second', label: 'Second file', category: 'Files', handler: secondFile },
      { id: 'task-second', label: 'Second task', category: 'Tasks', handler: secondTask },
    ];

    const selection = resolveCommandPaletteSelection(commands, '', 1);
    selection.activeCommand?.handler();

    expect(selection.filtered.map((command) => command.id)).toEqual([
      'file-first',
      'file-second',
      'task-first',
      'task-second',
    ]);
    expect(
      selection.groups.map((group) => ({
        category: group.category,
        items: group.items.map((item) => ({ id: item.command.id, index: item.index })),
      }))
    ).toEqual([
      {
        category: 'Files',
        items: [
          { id: 'file-first', index: 0 },
          { id: 'file-second', index: 1 },
        ],
      },
      {
        category: 'Tasks',
        items: [
          { id: 'task-first', index: 2 },
          { id: 'task-second', index: 3 },
        ],
      },
    ]);
    expect(selection.activeIndex).toBe(1);
    expect(selection.activeCommand?.id).toBe('file-second');
    expect(secondFile).toHaveBeenCalledOnce();
    expect(firstFile).not.toHaveBeenCalled();
    expect(firstTask).not.toHaveBeenCalled();
    expect(secondTask).not.toHaveBeenCalled();
  });
});
