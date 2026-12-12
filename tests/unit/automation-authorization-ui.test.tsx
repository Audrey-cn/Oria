import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getAutomationLabels } from '../../src/features/automation-management/model/i18n';
import {
  createInitialAutomationAuthorizationUiState,
  type AutomationAuthorizationSnapshot,
  type AutomationAuthorizationUiState,
  type AutomationProjectContext,
} from '../../src/features/automation-management/model/unattended-authorization';
import { ProjectAutomationAuthorizationCard } from '../../src/features/automation-management/ui/ProjectAutomationAuthorizationCard';

const project: AutomationProjectContext = {
  projectId: 'project-1',
  projectName: 'New CC',
  workspaceRoot: '/workspace/new-cc',
};

const capabilities = [
  {
    id: 'workspace:read',
    label: 'Read workspace',
    description: 'Read files in this project workspace.',
    automationId: 'automation-read',
    capability: 'agent-prompt' as const,
  },
  {
    id: 'workspace:write',
    label: 'Write workspace',
    description: 'Modify files in this project workspace.',
    automationId: 'automation-write',
    capability: 'shell' as const,
  },
] as const;

function snapshot(
  state: AutomationAuthorizationSnapshot['state']
): AutomationAuthorizationSnapshot {
  return {
    state,
    projectId: project.projectId,
    projectName: project.projectName,
    workspaceRoot: project.workspaceRoot,
    availableCapabilities: capabilities,
    grantedCapabilityIds: state === 'active' || state === 'expired' ? ['workspace:read'] : [],
    grants:
      state === 'active' || state === 'expired'
        ? [
            {
              grantId: 'grant-read',
              capabilityIds: ['workspace:read'],
              grantedAt: '2026-08-02T01:00:00.000Z',
              expiresAt: '2026-08-03T01:00:00.000Z',
            },
            {
              grantId: 'grant-write',
              capabilityIds: ['workspace:write'],
              grantedAt: '2026-08-02T01:30:00.000Z',
              expiresAt: '2026-08-09T01:30:00.000Z',
            },
          ]
        : [],
    revocationTargets:
      state === 'active'
        ? [
            { id: 'revoke-read', label: 'Read workspace', grantIds: ['grant-read'] },
            {
              id: 'revoke-project-grants',
              label: 'All project grants',
              grantIds: ['grant-read', 'grant-write'],
            },
          ]
        : [],
    error: state === 'error' ? 'Authorization service rejected the request.' : undefined,
  };
}

function renderCard(
  state: AutomationAuthorizationUiState,
  projectContext: AutomationProjectContext | null = project
) {
  return renderToStaticMarkup(
    <ProjectAutomationAuthorizationCard
      t={getAutomationLabels('en')}
      project={projectContext}
      state={state}
      onToggleCapability={vi.fn()}
      onExpiryChange={vi.fn()}
      onOpenConfirmation={vi.fn()}
      onCloseConfirmation={vi.fn()}
      onGrant={vi.fn()}
      onRevoke={vi.fn()}
    />
  );
}

function uiState(
  authorizationSnapshot: AutomationAuthorizationSnapshot,
  overrides: Partial<AutomationAuthorizationUiState> = {}
): AutomationAuthorizationUiState {
  return {
    ...createInitialAutomationAuthorizationUiState(),
    snapshot: authorizationSnapshot,
    ...overrides,
  };
}

describe('project automation authorization card', () => {
  it('fails closed when authorization is unavailable', () => {
    const html = renderCard(createInitialAutomationAuthorizationUiState());

    expect(html).toContain('data-automation-authorization-state="unavailable"');
    expect(html).toContain('Unavailable');
    expect(html).toContain('Off by default');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Request authorization<\/button>/);
  });

  it('requires an active project and explains the scope', () => {
    const html = renderCard(uiState(snapshot('disabled')), null);

    expect(html).toContain('Open a project task to configure unattended authorization.');
    expect(html).toContain('Project scope');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Request authorization<\/button>/);
  });

  it('explains that a scheduled definition is required before authorization can be requested', () => {
    const html = renderCard(
      uiState({
        ...snapshot('disabled'),
        availableCapabilities: [],
      })
    );

    expect(html).toContain('Create a scheduled definition first');
    expect(html).not.toContain('for="automation-authorization-expiry"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Request authorization<\/button>/);
  });

  it('renders backend-provided capabilities and labelled expiry controls', () => {
    const html = renderCard(
      uiState(snapshot('disabled'), { selectedCapabilityIds: ['workspace:read'] })
    );

    expect(html).toContain('Read workspace');
    expect(html).toContain('Read files in this project workspace.');
    expect(html).toContain('Authorization required');
    expect(html).toContain('aria-label="Allow Read workspace"');
    expect(html).toContain('for="automation-authorization-expiry"');
    expect(html).toContain('<option value="24" selected="">24 hours</option>');
    expect(html).toContain('<option value="168">7 days</option>');
    expect(html).toContain('<option value="720">30 days</option>');
    expect(html).not.toContain('value="1"');
  });

  it('uses a separate confirmation that repeats scope, capabilities, expiry, and risk', () => {
    const html = renderCard(
      uiState(snapshot('disabled'), {
        selectedCapabilityIds: ['workspace:read'],
        previews: [
          {
            previewId: 'opaque-preview',
            capabilityId: 'workspace:read',
            automationId: 'automation-read',
            projectId: 'project-1',
            workspaceRoot: '/workspace/new-cc',
            capability: 'agent-prompt',
            surfaces: ['subagent'],
            ruleKey: 'risk.effectful-action',
            targets: ['tool:automation_subagent_prompt', 'resource:agent-prompt:abc123'],
            origins: [],
            policyVersion: 'newcc-permission-v1',
            policyFingerprint: 'policy-fingerprint-exact',
            definitionFingerprint: 'definition-fingerprint-exact',
            previewFingerprint: 'preview-fingerprint-exact',
            expiresAt: '2026-08-05T00:00:00.000Z',
            previewExpiresAt: '2026-08-04T00:05:00.000Z',
          },
        ],
        expiryHours: 24,
        confirmationOpen: true,
      })
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-labelledby="automation-authorization-confirm-title"');
    expect(html).toContain('New CC');
    expect(html).toContain('/workspace/new-cc');
    expect(html).toContain('Read workspace');
    expect(html).toContain('subagent');
    expect(html).toContain('risk.effectful-action');
    expect(html).toContain('tool:automation_subagent_prompt');
    expect(html).toContain('resource:agent-prompt:abc123');
    expect(html).toContain('newcc-permission-v1');
    expect(html).toContain('policy-fingerprint-exact');
    expect(html).toContain('definition-fingerprint-exact');
    expect(html).toContain('24 hours');
    expect(html).toContain(
      'Scheduled runs may act without another prompt until this grant expires or is revoked.'
    );
    expect(html).toContain('cannot cross the named project or unblock prohibited tools');
    expect(html).toContain('Confirm authorization');
    expect(html).toMatch(/<button[^>]*autofocus=""[^>]*>Confirm authorization<\/button>/);
    expect(html).toContain('max-sm:flex-col');
  });

  it('shows active and expired backend truth without treating expiry as active', () => {
    const activeHtml = renderCard(uiState(snapshot('active')));
    const expiredHtml = renderCard(uiState(snapshot('expired')));

    expect(activeHtml).toContain('data-automation-authorization-state="active"');
    expect(activeHtml).toContain('Authorized');
    expect(activeHtml).toContain('dateTime="2026-08-03T01:00:00.000Z"');
    expect(activeHtml).toContain('dateTime="2026-08-09T01:30:00.000Z"');
    expect(activeHtml).toContain('Revoke Read workspace');
    expect(activeHtml).toContain('Revoke All project grants');

    expect(expiredHtml).toContain('data-automation-authorization-state="expired"');
    expect(expiredHtml).toContain('Expired');
    expect(expiredHtml).toContain('Request new authorization');
    expect(expiredHtml).not.toContain('Revoke Read workspace');
  });

  it('exposes error and busy states to assistive technology and stacks narrow rows', () => {
    const errorHtml = renderCard(uiState(snapshot('error'), { error: 'Unable to load grant.' }));
    const busyHtml = renderCard(uiState(snapshot('disabled'), { busy: 'grant' }));

    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).not.toContain('Unable to load grant.');
    expect(errorHtml).toMatch(/role="alert"[^>]*>Unable to check authorization/);
    expect(errorHtml).toContain('Unable to check authorization');
    expect(errorHtml).toContain('max-sm:flex-col');
    expect(busyHtml).toContain('aria-busy="true"');
    expect(busyHtml).toContain('role="status"');
    expect(busyHtml).toContain('Granting authorization');
  });
});
