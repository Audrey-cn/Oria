import { describe, expect, it } from 'vitest';

import {
  type EnumeratedWindow,
  enumerationFailureNote,
  pickHyprlandWindowBelow,
  pickWindowBelow,
} from '@electron/modules/oria-engine/window-below';
import { parseHyprlandClients } from '@electron/modules/oria-engine/hyprland';

const selfPid = 100;
const selfWindow: EnumeratedWindow = {
  app: 'New CC',
  bounds: { x: 100, y: 100, width: 800, height: 600 },
  id: 1,
  pid: selfPid,
  title: 'Hermes',
};

describe('Hermes window-below metadata selection', () => {
  it('skips New CC windows and selects the first foreign overlapping window behind the owner', () => {
    const secondNewCcWindow: EnumeratedWindow = {
      ...selfWindow,
      bounds: { x: 0, y: 0, width: 400, height: 300 },
      id: 2,
      title: 'New CC settings',
    };
    const overlappingEditor: EnumeratedWindow = {
      app: 'Code',
      bounds: { x: 150, y: 150, width: 900, height: 700 },
      id: 3,
      pid: 200,
      title: 'window-below.ts',
    };
    const nonOverlappingBrowser: EnumeratedWindow = {
      app: 'Safari',
      bounds: { x: 2_000, y: 2_000, width: 900, height: 700 },
      id: 4,
      pid: 300,
      title: 'Unrelated',
    };

    expect(
      pickWindowBelow(
        [selfWindow, secondNewCcWindow, overlappingEditor, nonOverlappingBrowser],
        selfPid,
        selfWindow.bounds
      )
    ).toEqual({ below: overlappingEditor, frontmost: overlappingEditor });
  });

  it('gives Wayland users a privacy-preserving enumeration failure note', () => {
    expect(enumerationFailureNote('linux', { XDG_SESSION_TYPE: 'wayland' })).toMatch(/Wayland/);
  });

  it('anchors below selection to the invoking owner when New CC windows are interleaved', () => {
    const settings: EnumeratedWindow = {
      ...selfWindow,
      bounds: { x: 0, y: 0, width: 400, height: 300 },
      id: 2,
      title: 'Settings',
    };
    const foreignAbove: EnumeratedWindow = {
      app: 'Code',
      bounds: { x: 150, y: 150, width: 600, height: 500 },
      id: 3,
      pid: 200,
      title: 'above owner',
    };
    const foreignBelow: EnumeratedWindow = {
      app: 'Terminal',
      bounds: { x: 200, y: 200, width: 600, height: 500 },
      id: 4,
      pid: 300,
      title: 'below owner',
    };

    expect(
      pickWindowBelow(
        [settings, foreignAbove, selfWindow, foreignBelow],
        selfPid,
        selfWindow.bounds
      )
    ).toEqual({
      below: foreignBelow,
      frontmost: foreignAbove,
    });
  });

  it('fails closed when the invoking owner bounds are absent', () => {
    expect(
      pickWindowBelow(
        [{ ...selfWindow, bounds: { x: 0, y: 0, width: 400, height: 300 } }],
        selfPid,
        selfWindow.bounds
      )
    ).toEqual({ below: null, frontmost: null });
  });

  it('uses the invoking owner bounds to select the matching Hyprland workspace', () => {
    const payload = JSON.stringify([
      { pid: selfPid, at: [0, 0], size: [400, 300], workspace: { id: 1 } },
      {
        pid: 201,
        class: 'One',
        at: [10, 10],
        size: [400, 300],
        title: 'workspace one',
        workspace: { id: 1 },
      },
      { pid: selfPid, at: [100, 100], size: [800, 600], workspace: { id: 2 } },
      {
        pid: 202,
        class: 'Two',
        at: [110, 110],
        size: [400, 300],
        title: 'workspace two',
        workspace: { id: 2 },
      },
    ]);

    const workspaceTwo = parseHyprlandClients(payload, selfPid, {
      x: 100,
      y: 100,
      width: 800,
      height: 600,
    });
    const workspaceOne = parseHyprlandClients(payload, selfPid, {
      x: 0,
      y: 0,
      width: 400,
      height: 300,
    });

    expect(workspaceTwo).toMatchObject({
      selfVerified: true,
      windows: [{ app: 'Two', title: 'workspace two' }],
    });
    expect(workspaceOne).toMatchObject({
      selfVerified: true,
      windows: [{ app: 'One', title: 'workspace one' }],
    });
  });

  it('selects the first overlapping foreign Hyprland window after provider self verification', () => {
    const payload = JSON.stringify([
      {
        pid: selfPid,
        at: [100, 100],
        size: [800, 600],
        focusHistoryID: 1,
        workspace: { id: 2 },
      },
      {
        pid: 201,
        class: 'Above but outside',
        at: [2_000, 2_000],
        size: [400, 300],
        focusHistoryID: 0,
        workspace: { id: 2 },
      },
      {
        pid: 202,
        class: 'Editor',
        at: [120, 120],
        size: [600, 500],
        focusHistoryID: 2,
        workspace: { id: 2 },
      },
      {
        pid: 203,
        class: 'Other workspace',
        at: [120, 120],
        size: [600, 500],
        focusHistoryID: 1,
        workspace: { id: 3 },
      },
    ]);

    const parsed = parseHyprlandClients(payload, selfPid, selfWindow.bounds);
    expect(parsed).not.toBeNull();
    expect(pickHyprlandWindowBelow(parsed!, selfWindow.bounds)).toMatchObject({
      frontmost: { app: 'Above but outside' },
      below: { app: 'Editor' },
    });
  });

  it('fails closed when no Hyprland client matches the invoking owner bounds', () => {
    const payload = JSON.stringify([
      { pid: selfPid, at: [0, 0], size: [400, 300], workspace: { id: 1 } },
      {
        pid: 201,
        class: 'One',
        at: [10, 10],
        size: [400, 300],
        title: 'workspace one',
        workspace: { id: 1 },
      },
    ]);

    expect(parseHyprlandClients(payload, selfPid, selfWindow.bounds)).toBeNull();
  });
});
