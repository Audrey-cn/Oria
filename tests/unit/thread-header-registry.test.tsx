import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it } from 'vitest';

import {
  deregisterThreadHeaderAction,
  getThreadHeaderActions,
  registerThreadHeaderAction,
  type ThreadHeaderActionDef,
  useThreadHeaderActions,
} from '../../src/widgets/codex-shell/model/thread-header-registry';

const registeredIds: string[] = [];

function register(def: ThreadHeaderActionDef) {
  registeredIds.push(def.actionId);
  return registerThreadHeaderAction(def);
}

function Probe() {
  const actions = useThreadHeaderActions();
  return (
    <ul>
      {actions.map((action) => (
        <li key={action.actionId} data-action-id={action.actionId} data-order={action.order} />
      ))}
    </ul>
  );
}

function renderProbe() {
  let renderer!: RenderedTree;
  act(() => {
    renderer = create(<Probe />);
  });
  return renderer;
}

function actionIds(renderer: RenderedTree) {
  return renderer.root.findAllByType('li').map((li) => li.props['data-action-id']);
}

afterEach(() => {
  for (const actionId of registeredIds.splice(0)) {
    deregisterThreadHeaderAction(actionId);
  }
});

describe('thread header action registry', () => {
  it('sorts registered actions by order then actionId', () => {
    register({ actionId: 'share', align: 'end', order: 100, render: () => null });
    register({ actionId: 'summary-toggle', align: 'end', order: 250, render: () => null });
    register({ actionId: 'panel-toggles', align: 'end', order: 300, render: () => null });
    register({
      actionId: 'side-panel-close',
      align: 'end',
      order: 300,
      slotPosition: 'right',
      render: () => null,
    });

    expect(getThreadHeaderActions().map((action) => action.actionId)).toEqual([
      'share',
      'summary-toggle',
      'panel-toggles',
      'side-panel-close',
    ]);
  });

  it('streams registration and removal through useSyncExternalStore', () => {
    const renderer = renderProbe();
    expect(actionIds(renderer)).toEqual([]);

    let unregister!: () => void;
    act(() => {
      unregister = register({
        actionId: 'summary-toggle',
        align: 'end',
        order: 250,
        render: () => null,
      });
    });
    expect(actionIds(renderer)).toEqual(['summary-toggle']);

    act(() => unregister());
    expect(actionIds(renderer)).toEqual([]);

    act(() => renderer.unmount());
  });

  it('re-registering the same actionId replaces the previous definition', () => {
    register({ actionId: 'share', align: 'end', order: 100, render: () => null });
    register({ actionId: 'share', align: 'end', order: 200, render: () => null });

    const actions = getThreadHeaderActions();
    expect(actions).toHaveLength(1);
    expect(actions[0]?.order).toBe(200);
  });

  it('deregisters by actionId', () => {
    register({ actionId: 'summary-toggle', align: 'end', order: 250, render: () => null });
    act(() => deregisterThreadHeaderAction('summary-toggle'));
    expect(getThreadHeaderActions()).toEqual([]);
  });

  it('keeps the snapshot identity stable across identical reads', () => {
    register({ actionId: 'share', align: 'end', order: 100, render: () => null });
    expect(getThreadHeaderActions()).toBe(getThreadHeaderActions());
  });

  it('does not emit when the stale cleanup of a replaced action runs', () => {
    const staleUnregister = register({
      actionId: 'share',
      align: 'end',
      order: 100,
      render: () => null,
    });
    register({ actionId: 'share', align: 'end', order: 100, render: () => null });

    act(() => staleUnregister());
    expect(getThreadHeaderActions()).toHaveLength(1);
  });
});
