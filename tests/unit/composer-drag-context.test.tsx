// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposerDragContext } from '../../src/modules/oria-shell/components/ComposerDragContext';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
function mount(send: (text: string) => Promise<boolean> = async () => true) {
  act(() =>
    root.render(
      <ComposerDragContext sessionKey="s" language="en">
        {({ serialize, clear }) => (
          <button
            data-send
            onClick={async () => {
              if (await send(serialize('hello'))) clear();
            }}
          >
            Send
          </button>
        )}
      </ComposerDragContext>
    )
  );
}
function drop(type: string, value: string) {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { types: [type], getData: (key: string) => (key === type ? value : '') },
  });
  act(() => container.firstElementChild!.dispatchEvent(event));
}
describe('composer drag context', () => {
  it('attaches session and URL pills and serializes them with the message, then clears them', async () => {
    const send = vi.fn(async () => true);
    mount(send);
    drop('application/x-oria-session', JSON.stringify({ sessionId: 'abc', title: 'History' }));
    drop('text/uri-list', 'https://example.com/docs/start');
    expect(container.textContent).toContain('History');
    expect(container.textContent).toContain('example.com/docs/start');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-send]')!.click();
    });
    expect(send).toHaveBeenCalledWith(
      '[引用历史会话: History (id: abc)]\n[参考链接: https://example.com/docs/start]\n\nhello'
    );
    expect(container.textContent).not.toContain('History');
  });
  it('removes a pill and ignores invalid links', async () => {
    const send = vi.fn(async () => true);
    mount(send);
    drop('text/plain', 'https://example.org/path');
    drop('text/plain', 'not a url');
    expect(container.textContent).toContain('example.org/path');
    act(() => container.querySelector<HTMLButtonElement>('[aria-label^="Remove"]')!.click());
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-send]')!.click();
    });
    expect(send).toHaveBeenCalledWith('hello');
  });
});

import { create, type RenderedTree } from '../helpers/render-tree';
import { ModelSelector } from '../../src/modules/oria-shell/components/ModelSelector';
import type { OriaCoreModelCatalogController } from '../../src/modules/oria-shell/hooks/useOriaCoreModelCatalog';

it('confirms a successful model switch in a non-empty session without replacing conversation', async () => {
  const model = (id: string) => ({
    provider: 'p',
    model: id,
    name: id,
    featured: false,
    supportsFast: false,
    supportsReasoning: false,
    contextWindow: null,
    inputPrice: null,
    outputPrice: null,
    warning: null,
  });
  const current = {
    catalog: {
      profile: null,
      current: { provider: 'p', model: 'old' },
      sessionCurrent: { provider: 'p', model: 'old' },
      deferred: null,
      refreshedAt: 'now',
      providers: [
        {
          slug: 'p',
          name: 'Provider',
          source: 'builtin',
          configured: true,
          authenticated: true,
          available: true,
          current: true,
          userDefined: false,
          authKind: 'api_key',
          warning: null,
          models: [model('old'), model('new')],
        },
      ],
    },
    availableProviders: [],
    stale: false,
    loading: false,
    mutation: {
      operation: null,
      pending: false,
      error: null,
      refreshError: null,
      authProvider: null,
      authAttempt: null,
      authStatus: null,
    },
    error: null,
    setModel: vi.fn(async (input) => ({
      ...input,
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    })),
  } as unknown as OriaCoreModelCatalogController;
  let renderer: RenderedTree;
  const conversation = (controller: OriaCoreModelCatalogController) => (
    <div>
      <p>Earlier conversation</p>
      <ModelSelector
        controller={controller}
        profile={null}
        sessionId="session"
        language="en"
        busy={false}
        hasMessages
        capabilitySelection={{ fast: false, reasoningEffort: 'medium' }}
        onDraftModelChange={vi.fn()}
        onCapabilitySelectionChange={vi.fn()}
        onManageModels={vi.fn()}
        onRunDiagnostics={vi.fn()}
      />
    </div>
  );
  act(() => {
    renderer = create(conversation(current));
  });
  act(() => renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props.onClick());
  await act(async () =>
    renderer!.root.findByProps({ 'data-oria-core-model-option': 'p\u0000new' }).props.onClick()
  );
  act(() => {
    renderer!.update(
      conversation({
        ...current,
        catalog: {
          ...current.catalog!,
          sessionCurrent: { provider: 'p', model: 'new' },
          refreshedAt: 'updated',
        },
      })
    );
  });
  const trigger = renderer!.root.findByProps({ 'data-oria-core-model-trigger': true });
  expect(trigger.props['aria-expanded']).toBe(false);
  expect(trigger.props['aria-label']).toBe('Provider / new');
  expect(JSON.stringify(renderer!.toJSON())).toContain('Earlier conversation');
  expect(current.setModel).toHaveBeenCalledWith({
    provider: 'p',
    model: 'new',
    scope: 'session',
    sessionId: 'session',
  });
  act(() => renderer!.unmount());
});
