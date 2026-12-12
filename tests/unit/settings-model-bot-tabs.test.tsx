import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AppSettings } from '../../src/types';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { SettingsContentRouter } from '../../src/widgets/settings-shell/ui/SettingsContentRouter';

vi.mock('../../src/features/model-management', () => ({
  OriaCoreModelManagementSection: ({
    selectedProfile,
    auxiliaryRoutingLink,
    onDirtyChange,
  }: {
    selectedProfile: string | null;
    auxiliaryRoutingLink?: ReactNode;
    onDirtyChange: (dirty: boolean) => void;
  }) => (
    <div data-testid="model-routing">
      <span>Current model Bot: {selectedProfile ?? 'default'}</span>
      <button onClick={() => onDirtyChange(true)}>Edit model</button>
      {auxiliaryRoutingLink}
    </div>
  ),
  ModelManagementSection: () => <div>Legacy model library</div>,
  useModelManagement: () => ({}),
}));

type RouterProps = ComponentProps<typeof SettingsContentRouter>;

function makeProps(overrides: Partial<RouterProps> = {}): RouterProps {
  return {
    view: 'models',
    availability: { models: true, agents: true },
    settings: { language: 'en' } as AppSettings,
    labels: i18n.en,
    onUpdate: vi.fn(),
    onActionError: vi.fn(),
    onTestNotification: vi.fn(),
    onOpenDataDirectory: vi.fn(),
    archivedSessions: [],
    profileHandoffWorkflows: [],
    semanticArchiveController: undefined,
    semanticArchiveBatchController: undefined,
    onRestoreArchivedSession: undefined,
    onRestoreProfileHandoffWorkflow: undefined,
    onDeleteArchivedSession: undefined,
    oriaCoreModel: {
      controller: { catalog: null } as NonNullable<RouterProps['oriaCoreModel']>['controller'],
      selectedProfile: null,
      profiles: [null, 'work'],
    },
    lifecycle: {
      onDirtyChange: vi.fn(),
      requestDraftTransition: (transition) => transition(),
    },
    renderAgentSection: ({ onDirtyChange }) => (
      <div data-testid="bot-management">
        <button onClick={() => onDirtyChange(true)}>Edit Bot</button>
      </div>
    ),
    ...overrides,
  };
}

afterEach(cleanup);

describe('Models & Bots settings tabs', () => {
  it('starts in model routing and renders Bot management as a first-class panel', () => {
    const { container } = render(<SettingsContentRouter {...makeProps()} />);
    const modelTab = screen.getByRole('tab', { name: 'Model Routing & Library' });
    const botTab = screen.getByRole('tab', { name: 'Bot Management' });
    expect(modelTab.getAttribute('aria-selected')).toBe('true');
    expect(botTab.getAttribute('data-settings-row-id')).toBe('models.bots');
    expect(screen.getByTestId('model-routing')).toBeTruthy();
    expect(screen.queryByTestId('bot-management')).toBeNull();
    fireEvent.click(botTab);
    const panel = screen.getByRole('tabpanel', { name: 'Bot Management' });
    expect(panel.id).toBe(botTab.getAttribute('aria-controls'));
    expect(panel.contains(screen.getByTestId('bot-management'))).toBe(true);
    expect(botTab.getAttribute('aria-selected')).toBe('true');
    expect(modelTab.tabIndex).toBe(-1);
    expect(screen.queryByTestId('model-routing')).toBeNull();
    expect(container.querySelector('[data-settings-agent-options]')).toBeNull();
  });

  it('supports arrow wrapping, Home, and End with a single selected keyboard stop', () => {
    render(<SettingsContentRouter {...makeProps()} />);
    const modelTab = screen.getByRole('tab', { name: 'Model Routing & Library' });
    const botTab = screen.getByRole('tab', { name: 'Bot Management' });
    modelTab.focus();
    fireEvent.keyDown(modelTab, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(botTab);
    expect(botTab.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(botTab, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(modelTab);
    fireEvent.keyDown(modelTab, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(botTab);
    fireEvent.keyDown(botTab, { key: 'Home' });
    expect(document.activeElement).toBe(modelTab);
    fireEvent.keyDown(modelTab, { key: 'End' });
    expect(document.activeElement).toBe(botTab);
    expect(botTab.tabIndex).toBe(0);
    expect(modelTab.tabIndex).toBe(-1);
  });

  it('keeps each dirty editor mounted until the shared draft transition is accepted', () => {
    const transitions: Array<() => void> = [];
    const onDirtyChange = vi.fn();
    render(
      <SettingsContentRouter
        {...makeProps({
          lifecycle: {
            onDirtyChange,
            requestDraftTransition: (transition) => transitions.push(transition),
          },
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit model' }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('tab', { name: 'Bot Management' }));
    expect(screen.getByTestId('model-routing')).toBeTruthy();
    expect(screen.queryByTestId('bot-management')).toBeNull();
    act(() => transitions.shift()!());
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Bot' }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('tab', { name: 'Model Routing & Library' }));
    expect(screen.getByTestId('bot-management')).toBeTruthy();
    act(() => transitions.shift()!());
    expect(screen.getByTestId('model-routing')).toBeTruthy();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('links Providers & Models to the dedicated Task Routing tab', () => {
    const onOpenTaskRouting = vi.fn();
    render(
      <SettingsContentRouter
        {...makeProps({
          availability: { models: true, enginesRouting: true },
          onOpenTaskRouting,
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: i18n.en.enginesRoutingLink }));
    expect(onOpenTaskRouting).toHaveBeenCalledOnce();
  });

  it('preserves the model routing scope supplied by the host', () => {
    const props = makeProps();
    render(
      <SettingsContentRouter
        {...props}
        oriaCoreModel={{ ...props.oriaCoreModel!, selectedProfile: 'work' }}
      />
    );
    expect(screen.getByText('Current model Bot: work')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Profile' })).toBeNull();
  });

  it.each([{ view: 'agents' as const }, { revealedSection: 'agents' }])(
    'honors the legacy Bot deep link %j',
    (overrides) => {
      render(<SettingsContentRouter {...makeProps(overrides)} />);
      expect(
        screen.getByRole('tab', { name: 'Bot Management' }).getAttribute('aria-selected')
      ).toBe('true');
      expect(screen.getByTestId('bot-management')).toBeTruthy();
      expect(screen.queryByTestId('model-routing')).toBeNull();
    }
  );

  it('guards a changed agents reveal before leaving model routing', () => {
    const transitions: Array<() => void> = [];
    const props = makeProps({
      lifecycle: {
        onDirtyChange: vi.fn(),
        requestDraftTransition: (transition) => transitions.push(transition),
      },
    });
    const { rerender } = render(<SettingsContentRouter {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit model' }));
    rerender(<SettingsContentRouter {...props} revealedSection="agents" />);
    expect(screen.getByTestId('model-routing')).toBeTruthy();
    act(() => transitions.shift()!());
    expect(screen.getByTestId('bot-management')).toBeTruthy();
  });

  it('keeps a manual routing choice when a persistent agents reveal gets new lifecycle callbacks', () => {
    const props = makeProps({ revealedSection: 'agents' });
    const { rerender } = render(<SettingsContentRouter {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Model Routing & Library' }));
    expect(screen.getByTestId('model-routing')).toBeTruthy();
    rerender(
      <SettingsContentRouter
        {...props}
        lifecycle={{
          onDirtyChange: vi.fn(),
          requestDraftTransition: (transition) => transition(),
        }}
      />
    );
    expect(
      screen.getByRole('tab', { name: 'Model Routing & Library' }).getAttribute('aria-selected')
    ).toBe('true');
    expect(screen.queryByTestId('bot-management')).toBeNull();
  });

  it('keeps the legacy model fallback and works without a Bot renderer', () => {
    render(
      <SettingsContentRouter
        {...makeProps({
          oriaCoreModel: undefined,
          renderAgentSection: undefined,
          revealedSection: 'agents',
        })}
      />
    );
    expect(screen.getByText('Legacy model library')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('keeps incomplete model binding errors scoped to routing while Bots remain available', () => {
    const props = makeProps();
    render(
      <SettingsContentRouter
        {...props}
        oriaCoreModel={{
          ...props.oriaCoreModel!,
          selectedProfile: 'missing',
        }}
      />
    );
    expect(screen.getByRole('alert').textContent).toContain('Bot model controls are unavailable');
    fireEvent.click(screen.getByRole('tab', { name: 'Bot Management' }));
    expect(screen.getByTestId('bot-management')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
