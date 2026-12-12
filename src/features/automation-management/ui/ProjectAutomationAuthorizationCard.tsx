import type {
  AutomationAuthorizationUiState,
  AutomationProjectContext,
} from '../model/unattended-authorization';
import { getAutomationLabels } from '../model/i18n';
import { formatTimestamp } from '../../../shared/utils';

interface ProjectAutomationAuthorizationCardProps {
  t: Record<string, string>;
  language?: 'zh' | 'en';
  project: AutomationProjectContext | null;
  state: AutomationAuthorizationUiState;
  onToggleCapability: (capabilityId: string) => void;
  onExpiryChange: (expiryHours: number) => void;
  onOpenConfirmation: () => void;
  onCloseConfirmation: () => void;
  onGrant: () => void;
  onRevoke: (targetId: string) => void;
}

function expiryLabel(t: Record<string, string>, hours: number): string {
  if (hours === 720) return t.automationAuthorizationExpiry30Days || '30 days';
  if (hours === 168) return t.automationAuthorizationExpiry7Days || '7 days';
  return t.automationAuthorizationExpiry24Hours || '24 hours';
}

export function ProjectAutomationAuthorizationCard({
  t: labels,
  language = labels.language === 'zh' ? 'zh' : 'en',
  project,
  state,
  onToggleCapability,
  onExpiryChange,
  onOpenConfirmation,
  onCloseConfirmation,
  onGrant,
  onRevoke,
}: ProjectAutomationAuthorizationCardProps) {
  const t = { ...getAutomationLabels(language), ...labels };
  const zh = language === 'zh';
  const locale = zh ? 'zh-CN' : 'en-US';
  const technicalDetails = zh ? '技术权限详情' : 'Technical details';
  const none = zh ? '无' : 'None';
  const unversioned = zh ? '旧版未记录' : 'Not recorded';
  const { snapshot } = state;
  const isActive = snapshot.state === 'active';
  const isExpired = snapshot.state === 'expired';
  const hasCapabilities = snapshot.availableCapabilities.length > 0;
  const configurableCapabilities = snapshot.availableCapabilities.filter(
    (capability) => !snapshot.grantedCapabilityIds.includes(capability.id)
  );
  const canConfigure =
    snapshot.state === 'disabled' || isExpired || (isActive && configurableCapabilities.length > 0);
  const canRequest =
    canConfigure &&
    Boolean(project) &&
    state.selectedCapabilityIds.length > 0 &&
    state.expiryHours > 0 &&
    state.busy === null;
  const displayedProject =
    project ??
    ((isActive || isExpired) && snapshot.projectId && snapshot.projectName && snapshot.workspaceRoot
      ? {
          projectId: snapshot.projectId,
          projectName: snapshot.projectName,
          workspaceRoot: snapshot.workspaceRoot,
        }
      : null);
  const selectedCapabilities = snapshot.availableCapabilities.filter((capability) =>
    state.selectedCapabilityIds.includes(capability.id)
  );
  const busyLabel =
    state.busy === 'grant'
      ? t.automationAuthorizationBusyGrant || 'Granting authorization…'
      : state.busy === 'revoke'
        ? t.automationAuthorizationBusyRevoke || 'Revoking authorization…'
        : t.automationAuthorizationBusyLoad || 'Checking authorization…';
  const statusLabel = isActive
    ? t.automationAuthorizationActive || 'Authorized'
    : isExpired
      ? t.automationAuthorizationExpired || 'Expired'
      : snapshot.state === 'error'
        ? t.automationAuthorizationError || 'Unable to check authorization'
        : snapshot.state === 'unavailable'
          ? t.automationAuthorizationUnavailable || 'Unavailable'
          : t.automationAuthorizationDisabled || 'Off by default';
  const error = state.error || snapshot.error || '';
  const capabilityLabel = (capabilityId: string) =>
    snapshot.availableCapabilities.find((capability) => capability.id === capabilityId)?.label ||
    capabilityId;

  return (
    <article
      data-automation-authorization-state={snapshot.state}
      aria-busy={state.busy ? 'true' : undefined}
      className="rounded-lg border border-border bg-panel p-4"
    >
      <div className="flex items-start justify-between gap-4 max-sm:flex-col">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-text-100">
              {t.automationAuthorizationTitle || 'Unattended authorization'}
            </h2>
            <span className="rounded-full border border-border-subtle bg-control px-2 py-0.5 text-xs font-medium text-text-300">
              {statusLabel}
              {snapshot.state === 'unavailable'
                ? ` · ${t.automationAuthorizationDisabled || 'Off by default'}`
                : ''}
            </span>
          </div>
          <p className="mt-1 max-w-2xl text-sm leading-5 text-text-400">
            {t.automationAuthorizationDescription ||
              'Allow Scheduled to run selected capabilities for this project without another prompt.'}
          </p>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-text-500">
            {zh
              ? '后台任务需要单独授权，每项操作均须有对应的有效授权。'
              : 'Background tasks require separate authorization. Each action needs a matching, active grant.'}
          </p>
        </div>
      </div>

      <div className="mt-4 flex gap-5 rounded-md bg-control/60 px-3 py-3 text-sm max-sm:flex-col">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium uppercase tracking-wide text-text-500">
            {t.automationAuthorizationProjectScope || 'Project scope'}
          </div>
          {displayedProject ? (
            <>
              <div className="mt-1 font-medium text-text-100">{displayedProject.projectName}</div>
              <div className="break-all text-xs text-text-400">
                <span data-sensitive>{displayedProject.workspaceRoot}</span>
              </div>
            </>
          ) : (
            <div className="mt-1 text-text-400">
              {t.automationAuthorizationMissingProject ||
                'Open a project task to configure unattended authorization.'}
            </div>
          )}
        </div>
      </div>

      {(isActive || isExpired) && snapshot.grants.length > 0 ? (
        <div className="mt-4 space-y-2" data-automation-authorization-grants>
          {snapshot.grants.map((grant) => (
            <div
              key={grant.grantId}
              className="flex items-start justify-between gap-4 rounded-md border border-border-subtle px-3 py-3 max-sm:flex-col"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium text-text-100">
                  {grant.capabilityIds.map(capabilityLabel).join(', ')}
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-400">
                  <span>
                    {t.automationAuthorizationGranted || 'Granted'}{' '}
                    <time dateTime={grant.grantedAt}>
                      {formatTimestamp(grant.grantedAt, {
                        locale,
                        fallback: grant.grantedAt,
                      })}
                    </time>
                  </span>
                  <span>
                    {t.automationAuthorizationExpires || 'Expires'}{' '}
                    <time dateTime={grant.expiresAt}>
                      {formatTimestamp(grant.expiresAt, {
                        locale,
                        fallback: grant.expiresAt,
                      })}
                    </time>
                  </span>
                  {grant.revokedAt ? (
                    <span>
                      {zh ? '撤销时间' : 'Revoked'}{' '}
                      <time dateTime={grant.revokedAt}>
                        {formatTimestamp(grant.revokedAt, {
                          locale,
                          fallback: grant.revokedAt,
                        })}
                      </time>
                    </span>
                  ) : null}
                </div>
                <details className="mt-2 text-xs text-text-400">
                  <summary className="cursor-pointer">{technicalDetails}</summary>
                  <dl className="mt-2 grid gap-1">
                    {[
                      [zh ? '权限范围' : 'Surfaces', grant.surfaces?.join(', ') || none],
                      [zh ? '目标' : 'Targets', grant.targets?.join(', ') || none],
                      [zh ? '来源' : 'Origins', grant.origins?.join(', ') || none],
                      [zh ? '策略版本' : 'Policy version', grant.policyVersion || unversioned],
                      [
                        zh ? '策略指纹' : 'Policy fingerprint',
                        grant.policyFingerprint || unversioned,
                      ],
                      [zh ? '创建者' : 'Created by', grant.createdBy || (zh ? '未知' : 'Unknown')],
                      ...(grant.inactiveReason
                        ? [[zh ? '停用原因' : 'Inactive reason', grant.inactiveReason]]
                        : []),
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="inline font-medium text-text-300">{label}</dt>{' '}
                        <dd className="inline break-all">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              </div>
            </div>
          ))}
          {isActive && snapshot.revocationTargets.length > 0 ? (
            <div className="flex flex-wrap justify-end gap-2 max-sm:flex-col">
              {snapshot.revocationTargets.map((target) => (
                <button
                  key={target.id}
                  type="button"
                  disabled={Boolean(state.busy)}
                  onClick={() => onRevoke(target.id)}
                  className="rounded-md border border-danger/30 px-3 py-2 text-sm font-medium text-danger disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {(t.automationAuthorizationRevokeTarget || 'Revoke {target}').replace(
                    '{target}',
                    target.label
                  )}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {snapshot.state === 'unavailable' ? (
        <p className="mt-4 text-sm text-text-400">
          {t.automationAuthorizationUnavailableDescription ||
            'This build does not expose a trusted authorization service. Scheduled remains off.'}
        </p>
      ) : null}

      {canConfigure && !hasCapabilities ? (
        <div className="mt-4 rounded-md border border-dashed border-border bg-control/30 px-3 py-3">
          <p className="text-sm leading-5 text-text-400">
            {t.automationAuthorizationMissingDefinition ||
              'Create a scheduled definition first. Shell, Agent prompt, and event-triggered definitions can then be authorized here.'}
          </p>
          <button
            type="button"
            disabled
            className="mt-3 rounded-md bg-text-100 px-3.5 py-2 text-sm font-medium text-app opacity-50"
          >
            {t.automationAuthorizationRequest || 'Request authorization'}
          </button>
        </div>
      ) : canConfigure ? (
        <div className="mt-4 space-y-4">
          <fieldset disabled={Boolean(state.busy)}>
            <legend className="text-sm font-medium text-text-200">
              {t.automationAuthorizationCapabilities || 'Allowed capabilities'}
            </legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {configurableCapabilities.map((capability) => (
                <label
                  key={capability.id}
                  className="flex cursor-pointer items-start gap-3 rounded-md border border-border-subtle px-3 py-2.5"
                >
                  <input
                    type="checkbox"
                    aria-label={zh ? `允许 ${capability.label}` : `Allow ${capability.label}`}
                    checked={state.selectedCapabilityIds.includes(capability.id)}
                    onChange={() => onToggleCapability(capability.id)}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-text-100">
                      <span>{capability.label}</span>
                      <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-warning">
                        {t.automationAuthorizationRequired || 'Authorization required'}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-xs leading-5 text-text-400">
                      {capability.description}
                    </span>
                    {capability.inactiveReason ? (
                      <span className="mt-0.5 block text-xs leading-5 text-warning">
                        {zh ? '此前的授权已停用。' : 'Previous authorization was retired.'}
                      </span>
                    ) : null}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="flex items-end justify-between gap-4 max-sm:flex-col max-sm:items-stretch">
            <div>
              <label
                htmlFor="automation-authorization-expiry"
                className="block text-sm font-medium text-text-200"
              >
                {t.automationAuthorizationExpiry || 'Authorization duration'}
              </label>
              <select
                id="automation-authorization-expiry"
                value={state.expiryHours}
                disabled={Boolean(state.busy)}
                onChange={(event) => onExpiryChange(Number(event.target.value))}
                className="mt-1 h-9 rounded-md border border-border-subtle bg-control px-3 text-sm text-text-100"
              >
                <option value={24}>{t.automationAuthorizationExpiry24Hours || '24 hours'}</option>
                <option value={168}>{t.automationAuthorizationExpiry7Days || '7 days'}</option>
                <option value={720}>{t.automationAuthorizationExpiry30Days || '30 days'}</option>
              </select>
            </div>
            <button
              type="button"
              disabled={!canRequest}
              onClick={onOpenConfirmation}
              className="rounded-md bg-text-100 px-3.5 py-2 text-sm font-medium text-app disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isExpired
                ? t.automationAuthorizationRequestNew || 'Request new authorization'
                : t.automationAuthorizationRequest || 'Request authorization'}
            </button>
          </div>
        </div>
      ) : null}

      {!canConfigure && !isActive ? (
        <button
          type="button"
          disabled
          className="mt-4 rounded-md bg-text-100 px-3.5 py-2 text-sm font-medium text-app opacity-50"
        >
          {t.automationAuthorizationRequest || 'Request authorization'}
        </button>
      ) : null}

      {state.confirmationOpen && displayedProject ? (
        <div
          role="dialog"
          aria-labelledby="automation-authorization-confirm-title"
          className="mt-4 rounded-lg border border-warning/30 bg-warning/10 p-4"
        >
          <h3 id="automation-authorization-confirm-title" className="font-semibold text-text-100">
            {t.automationAuthorizationConfirmTitle || 'Confirm unattended authorization'}
          </h3>
          <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-text-500">
                {t.automationAuthorizationProjectScope || 'Project scope'}
              </dt>
              <dd className="font-medium text-text-100">{displayedProject.projectName}</dd>
              <dd className="break-all text-xs text-text-400">
                <span data-sensitive>{displayedProject.workspaceRoot}</span>
              </dd>
            </div>
            <div>
              <dt className="text-text-500">
                {t.automationAuthorizationExpiry || 'Authorization duration'}
              </dt>
              <dd className="font-medium text-text-100">{expiryLabel(t, state.expiryHours)}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-text-500">
                {t.automationAuthorizationCapabilities || 'Allowed capabilities'}
              </dt>
              <dd className="font-medium text-text-100">
                {selectedCapabilities.map((capability) => capability.label).join(', ')}
              </dd>
            </div>
          </dl>
          <div className="mt-3 space-y-3" data-automation-authorization-previews>
            {state.previews.map((preview) => (
              <div
                key={preview.previewId}
                className="rounded-md border border-warning/30 bg-panel/70 p-3 text-xs text-text-300"
              >
                <div className="font-medium text-text-100">
                  {capabilityLabel(preview.capabilityId)}
                </div>
                <details className="mt-2">
                  <summary className="cursor-pointer">{technicalDetails}</summary>
                  <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                    <div>
                      <dt className="text-text-500">
                        {zh ? '项目与工作区' : 'Exact project / workspace'}
                      </dt>
                      <dd>{preview.projectId}</dd>
                      <dd className="break-all">
                        <span data-sensitive>{preview.workspaceRoot}</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-text-500">{zh ? '范围与规则' : 'Surface / rule'}</dt>
                      <dd>{preview.surfaces.join(', ') || none}</dd>
                      <dd>{preview.ruleKey}</dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-text-500">{zh ? '授权目标' : 'Exact targets'}</dt>
                      <dd className="break-all">{preview.targets.join(', ') || none}</dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-text-500">{zh ? '授权来源' : 'Exact origins'}</dt>
                      <dd className="break-all">{preview.origins.join(', ') || none}</dd>
                    </div>
                    <div>
                      <dt className="text-text-500">{zh ? '策略版本' : 'Policy version'}</dt>
                      <dd>{preview.policyVersion}</dd>
                    </div>
                    <div>
                      <dt className="text-text-500">{zh ? '策略指纹' : 'Policy fingerprint'}</dt>
                      <dd className="break-all">{preview.policyFingerprint}</dd>
                    </div>
                    <div>
                      <dt className="text-text-500">
                        {zh ? '任务定义指纹' : 'Definition fingerprint'}
                      </dt>
                      <dd className="break-all">{preview.definitionFingerprint}</dd>
                    </div>
                    <div>
                      <dt className="text-text-500">{zh ? '到期时间' : 'Expires'}</dt>
                      <dd>
                        {formatTimestamp(preview.expiresAt, {
                          locale,
                          fallback: preview.expiresAt,
                        })}
                      </dd>
                    </div>
                  </dl>
                </details>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm leading-5 text-warning">
            {t.automationAuthorizationRisk ||
              'Scheduled runs may act without another prompt until this grant expires or is revoked.'}
          </p>
          <div className="mt-4 flex justify-end gap-2 max-sm:flex-col-reverse">
            <button
              type="button"
              disabled={Boolean(state.busy)}
              onClick={onCloseConfirmation}
              className="rounded-md border border-border-subtle px-3 py-2 text-sm font-medium text-text-200"
            >
              {t.automationAuthorizationCancel || 'Cancel'}
            </button>
            <button
              type="button"
              autoFocus
              disabled={!canRequest}
              onClick={onGrant}
              className="rounded-md bg-warning px-3 py-2 text-sm font-semibold text-app disabled:opacity-50"
            >
              {t.automationAuthorizationConfirm || 'Confirm authorization'}
            </button>
          </div>
        </div>
      ) : null}

      {state.busy ? (
        <p role="status" className="mt-3 text-sm text-text-300">
          {busyLabel}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {t.automationAuthorizationError || 'Unable to check authorization'}
        </p>
      ) : null}
    </article>
  );
}
