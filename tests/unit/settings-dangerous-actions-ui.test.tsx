import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchivedConversationManager } from '../../src/features/settings-maintenance/ui/ArchivedConversationManager';
import { NotificationsSection } from '../../src/features/settings-maintenance/ui/NotificationsSection';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import type { ChatSession } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import { useConfirmStore } from '../../src/shared/ui/GlobalConfirmDialog';
import { GlobalConfirmDialog } from '../../src/shared/ui/GlobalConfirmDialogView';
import { runConfirmedAction } from '../../src/features/settings-maintenance/model/confirmedAction';

const settings = {
  language: 'en',
} as AppSettings;

const archivedSession: ChatSession = {
  id: 'archived-1',
  title: 'Permanent target',
  description: '',
  updatedAt: new Date('2026-07-22T00:00:00Z'),
  archivedAt: new Date('2026-07-22T00:00:00Z'),
  messages: [],
  mode: 'auto',
};

vi.mock('react-dom', async () => {
  const actual = await vi.importActual<typeof import('react-dom')>('react-dom');
  const patched = { ...actual, createPortal: (node: unknown) => node as never };
  return { ...patched, default: patched };
});

afterEach(() => {
  if (useConfirmStore.getState().state) useConfirmStore.getState().resolveConfirm(false);
  vi.unstubAllGlobals();
});

describe('Settings dangerous action entry points', () => {
  it('marks archived thread deletion as a confirmed dangerous action', () => {
    const html = renderToStaticMarkup(
      <ArchivedConversationManager
        settings={settings}
        t={i18n.en}
        archivedSessions={[archivedSession]}
        onDeleteArchivedSession={vi.fn()}
      />
    );

    expect(html).toContain('data-settings-dangerous-action="delete-archived-thread"');
    expect(html.match(/data-settings-dangerous-action="delete-archived-thread"/g)).toHaveLength(1);
  });

  it('renders destructive confirmation copy in an alert dialog and cancellation prevents mutation', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', {
      body: {},
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const destructiveAction = vi.fn();
    const pending = runConfirmedAction(
      () =>
        useConfirmStore.getState().showConfirm({
          message:
            'Permanently delete 2 selected conversations: 2 include full source and 1 includes a semantic archive.',
          confirmLabel: 'Permanently delete selected',
          danger: true,
        }),
      destructiveAction
    );
    await Promise.resolve();

    let confirmationRenderer: ReturnType<typeof create> | undefined;
    await act(async () => {
      confirmationRenderer = create(<GlobalConfirmDialog />);
    });
    const dialog = confirmationRenderer!.root.findByProps({ role: 'alertdialog' });
    expect(dialog.findByType('p').children).toContain(
      'Permanently delete 2 selected conversations: 2 include full source and 1 includes a semantic archive.'
    );
    expect(destructiveAction).not.toHaveBeenCalled();

    await act(async () => useConfirmStore.getState().resolveConfirm(false));
    await act(async () => confirmationRenderer?.unmount());
    await pending;
    expect(destructiveAction).not.toHaveBeenCalled();
  });

  it('omits notification history clearing while preserving notification preferences', () => {
    const html = renderToStaticMarkup(
      <NotificationsSection
        language="en"
        inAppNotifications
        systemNotifications
        onNotificationsChange={vi.fn()}
        onTestNotification={vi.fn()}
        t={i18n.en}
      />
    );

    expect(html).not.toContain('data-settings-dangerous-action="clear-notifications"');
    expect(html).not.toContain('Notification history');
    const section = document.createElement('div');
    section.innerHTML = html;
    const toggle = section.querySelector(
      '[data-settings-row-id="general.notifications"] [role="switch"]'
    );
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    expect(section.querySelector('[role="radiogroup"]')).toBeNull();
  });
});
