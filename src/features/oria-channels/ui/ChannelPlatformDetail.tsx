import { channelFieldChoices } from '../../../shared/lib/channelFieldChoices';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ChevronDown } from 'lucide-react';
import { Button, SettingsCard, SettingsRowStack } from '../../../shared/ui';
import type { ChannelsCopy } from './copy';
import type { AppSettings } from '../../../types';
import { localizeMessagingField } from './fieldCopy';
import type {
  OriaCoreMessagingCatalog,
  OriaCoreMessagingController,
  OriaCoreMessagingField,
  OriaCoreMessagingPlatform,
  OriaCoreMessagingSecretSubmission,
  OriaCorePairingRequest,
} from '../model/types';
import { channelStatusTone } from '../model/types';

const STATE_PILL_CLASS = {
  success: 'bg-success/10 text-success border-success/20',
  danger: 'bg-danger/10 text-danger border-danger/20',
  warning: 'bg-warning/10 text-warning border-warning/20',
  muted: 'bg-control text-text-400 border-border-subtle',
} as const;

function ChannelFieldRow({
  field,
  options,
  copy,
  disabled,
  inputRef,
  onClear,
}: {
  field: OriaCoreMessagingField;
  options: ReturnType<typeof channelFieldChoices>;
  copy: ChannelsCopy;
  disabled: boolean;
  inputRef: (node: HTMLInputElement | HTMLSelectElement | null) => void;
  onClear(): void;
}) {
  return (
    <div data-settings-row className="space-y-1 px-4 py-3">
      <label className="block space-y-1">
        <span className="text-xs font-medium text-text-300">{field.label}</span>
        {options ? (
          <select
            ref={inputRef}
            aria-label={field.label}
            data-channel-field={field.key}
            defaultValue=""
            autoComplete="off"
            disabled={disabled}
            className="h-9 w-full rounded-md border border-border bg-control px-3 text-sm text-text-100 shadow-control focus:outline-none focus:ring-1 focus:ring-accent/15 disabled:opacity-50"
          >
            {options.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        ) : (
          <input
            ref={inputRef}
            type="password"
            disabled={disabled}
            autoComplete="off"
            aria-label={field.label}
            data-channel-field={field.key}
            placeholder={field.isSet ? '••••••••' : ''}
            defaultValue=""
            className="h-9 w-full rounded-md border border-border bg-control px-3 text-sm text-text-100 shadow-control focus:outline-none focus:ring-1 focus:ring-accent/15 disabled:opacity-50"
          />
        )}
      </label>
      <div className="flex items-center justify-between gap-2 text-[11px] text-text-500">
        <span className="min-w-0">{field.isSet ? copy.configuredValue : field.description}</span>
        {field.isSet ? (
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            data-channel-clear-field={field.key}
            onClick={onClear}
            className="shrink-0"
          >
            {copy.clearField(field.label)}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ChannelPairingRow({
  request,
  actionLabel,
  disabled,
  kind,
  onAction,
}: {
  request: OriaCorePairingRequest;
  actionLabel: string;
  disabled: boolean;
  kind: 'approve' | 'revoke';
  onAction(): Promise<void>;
}) {
  return (
    <li className="flex items-center justify-between gap-3 px-4 py-2.5">
      <span className="min-w-0 truncate text-xs text-text-300">
        {request.userName ?? request.userId}
      </span>
      <Button
        variant={kind === 'approve' ? 'secondary' : 'danger'}
        size="sm"
        disabled={disabled}
        {...(kind === 'approve'
          ? { 'data-channel-approve-pairing': true }
          : { 'data-channel-revoke-pairing': true })}
        onClick={onAction}
        className="shrink-0"
      >
        {actionLabel}
      </Button>
    </li>
  );
}

export function ChannelPlatformDetail({
  catalog,
  platform,
  controller,
  copy,
  language,
  onNotice,
}: {
  catalog: OriaCoreMessagingCatalog;
  platform: OriaCoreMessagingPlatform;
  controller: OriaCoreMessagingController;
  copy: ChannelsCopy;
  language: AppSettings['language'];
  onNotice(message: string): void;
}) {
  const inputNodesRef = useRef<Record<string, HTMLInputElement | HTMLSelectElement>>({});
  const inputRefCallbacksRef = useRef<
    Record<string, (node: HTMLInputElement | HTMLSelectElement | null) => void>
  >({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const pending =
    controller.pairings?.pending.filter((request) => request.platform === platform.id) ?? [];
  const approved =
    controller.pairings?.approved.filter((request) => request.platform === platform.id) ?? [];

  const inputRef = (fieldKey: string) => {
    if (!inputRefCallbacksRef.current[fieldKey]) {
      inputRefCallbacksRef.current[fieldKey] = (node) => {
        const previous = inputNodesRef.current[fieldKey];
        if (previous && previous !== node) previous.value = '';
        if (node) inputNodesRef.current[fieldKey] = node;
        else delete inputNodesRef.current[fieldKey];
      };
    }
    return inputRefCallbacksRef.current[fieldKey];
  };

  useEffect(
    () => () => {
      for (const node of Object.values(inputNodesRef.current)) node.value = '';
      inputNodesRef.current = {};
    },
    [catalog.profile, platform.id]
  );

  const submission = (
    enabled: boolean | null,
    setFieldKeys: string[],
    clearFields: string[],
    cleanupFieldKeys: string[]
  ): OriaCoreMessagingSecretSubmission => {
    const cleanupNodes = cleanupFieldKeys.flatMap((fieldKey) => {
      const node = inputNodesRef.current[fieldKey];
      return node ? [node] : [];
    });
    return {
      take: () => ({
        profile: catalog.profile,
        platformId: platform.id,
        enabled,
        fields: Object.fromEntries(
          setFieldKeys.flatMap((fieldKey) => {
            const node = inputNodesRef.current[fieldKey];
            return node?.value.length ? [[fieldKey, node.value]] : [];
          })
        ),
        clearFields,
      }),
      clear: () => {
        for (const node of cleanupNodes) node.value = '';
      },
    };
  };

  // zh 环境把后端英文字段元数据本地化（en 直接用后端原文）；key 不变，
  // 保存/清除链路仍按原 key 提交。
  const fields = useMemo(
    () => platform.fields.map((field) => localizeMessagingField(platform.id, field, language)),
    [platform.fields, platform.id, language]
  );
  const savableFieldKeys = fields.map((field) => field.key);
  const requiredFields = fields.filter((field) => field.required);
  const recommendedFields = fields.filter((field) => !field.required && !field.advanced);
  const advancedFields = fields.filter((field) => !field.required && field.advanced);
  const tone = channelStatusTone(platform);
  const missingSdk = platform.dependencies?.ready === false;
  const installFailed = controller.mutationError === 'Could not install Agent channel components.';

  const renderFields = (fields: OriaCoreMessagingField[]) => (
    <SettingsRowStack>
      {fields.map((field) => (
        <ChannelFieldRow
          key={field.key}
          field={field}
          options={channelFieldChoices(field.key, field.isSet, language, platform.id)}
          copy={copy}
          disabled={controller.mutating}
          inputRef={inputRef(field.key)}
          onClear={async () => {
            if (await controller.updatePlatform(submission(null, [], [field.key], [field.key]))) {
              onNotice(copy.saved);
            }
          }}
        />
      ))}
    </SettingsRowStack>
  );
  const renderTier = (label: string, fields: OriaCoreMessagingField[]) =>
    fields.length === 0 ? null : (
      <SettingsCard role="region" aria-label={label}>
        <h5 className="border-b border-border-subtle px-4 py-2.5 text-xs font-medium text-text-200">
          {label}
        </h5>
        {renderFields(fields)}
      </SettingsCard>
    );

  return (
    <div className="min-w-0 space-y-4" data-channel-detail={platform.id}>
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-base font-semibold text-text-100">{platform.name}</h4>
          <span
            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${STATE_PILL_CLASS[tone]}`}
          >
            {platform.enabled
              ? platform.state === 'connected'
                ? copy.stateConnected
                : (() => {
                    const localized = platform.state ? copy.stateText[platform.state] : undefined;
                    return localized ?? platform.state ?? copy.stateLabel;
                  })()
              : copy.stateDisabled}
          </span>
          {!platform.configured ? (
            <span className="rounded-md border border-warning/20 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning">
              {copy.needsSetup}
            </span>
          ) : null}
          {!platform.gatewayRunning ? (
            <span className="rounded-md border border-border-subtle bg-control px-2 py-0.5 text-[11px] font-medium text-text-400">
              {copy.gatewayStopped}
            </span>
          ) : null}
        </div>
        {platform.errorMessage ? (
          <p role="alert" className="break-words text-xs text-danger">
            {platform.errorMessage}
          </p>
        ) : null}
      </header>

      {missingSdk ? (
        <SettingsCard data-channel-sdk-notice className="space-y-2 p-4 text-xs text-text-300">
          <p>{copy.sdkMissing(platform.dependencies!.missingPackages.join(', '))}</p>
          <Button
            variant="secondary"
            size="sm"
            data-channel-install-sdk
            disabled={controller.mutating}
            aria-busy={controller.installing}
            onClick={async () => {
              if (
                await controller.installAndConnect(
                  submission(true, savableFieldKeys, [], savableFieldKeys)
                )
              ) {
                onNotice(copy.saved);
              }
            }}
          >
            {controller.installing ? copy.installingSdk : copy.installAndConnect}
          </Button>
          {installFailed ? (
            <p role="alert" className="text-xs text-danger">
              {copy.installError}
            </p>
          ) : null}
        </SettingsCard>
      ) : null}

      {pending.length > 0 ? (
        <SettingsCard role="region" aria-label={copy.pendingPairingsSection}>
          <h5 className="border-b border-border-subtle px-4 py-2.5 text-xs font-medium text-text-200">
            {copy.pendingPairingsSection}
          </h5>
          <ul className="divide-y divide-border-subtle">
            {pending.map((request) => (
              <ChannelPairingRow
                key={`${request.requestId}:${request.userId}`}
                request={request}
                actionLabel={copy.pairingApprove}
                disabled={controller.mutating}
                kind="approve"
                onAction={async () => {
                  if (await controller.approvePairing(request)) onNotice(copy.pairingApproved);
                }}
              />
            ))}
          </ul>
        </SettingsCard>
      ) : null}

      {approved.length > 0 ? (
        <SettingsCard role="region" aria-label={copy.approvedPairingsSection}>
          <h5 className="border-b border-border-subtle px-4 py-2.5 text-xs font-medium text-text-200">
            {copy.approvedPairingsSection}
          </h5>
          <ul className="divide-y divide-border-subtle">
            {approved.map((request) => (
              <ChannelPairingRow
                key={request.userId}
                request={request}
                actionLabel={copy.pairingRevoke}
                disabled={controller.mutating}
                kind="revoke"
                onAction={async () => {
                  if (await controller.revokePairing(request)) onNotice(copy.pairingRevoked);
                }}
              />
            ))}
          </ul>
        </SettingsCard>
      ) : null}

      {fields.length === 0 ? (
        <SettingsCard className="p-4 text-xs text-text-500">{copy.emptyFields}</SettingsCard>
      ) : (
        <div className="space-y-4">
          {renderTier(copy.requiredFields, requiredFields)}
          {renderTier(copy.recommendedFields, recommendedFields)}
          {advancedFields.length > 0 ? (
            <SettingsCard>
              <Button
                variant="ghost"
                data-channel-advanced-toggle
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((current) => !current)}
                className="h-auto! min-h-14 w-full justify-between! rounded-none! px-4! py-3 text-left focus-visible:outline-offset-[-2px]!"
              >
                {advancedOpen ? copy.hideAdvanced : copy.showAdvanced}
                <ChevronDown
                  aria-hidden="true"
                  className={`size-4 shrink-0 transition-transform motion-reduce:transition-none ${advancedOpen ? 'rotate-180' : ''}`}
                />
              </Button>
              {advancedOpen ? (
                <div
                  role="region"
                  aria-label={copy.advancedFields}
                  className="border-t border-border-subtle"
                >
                  {renderFields(advancedFields)}
                </div>
              ) : null}
            </SettingsCard>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
        <Button
          variant="primary"
          size="sm"
          disabled={controller.mutating || fields.length === 0}
          data-channel-save
          onClick={async () => {
            if (
              await controller.updatePlatform(
                submission(null, savableFieldKeys, [], savableFieldKeys)
              )
            ) {
              onNotice(copy.saved);
            }
          }}
        >
          {copy.save}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={controller.mutating || missingSdk}
          data-channel-test
          onClick={async () => {
            if (await controller.testPlatform(platform.id)) onNotice(copy.tested);
          }}
        >
          {copy.test}
        </Button>
        {platform.restartGeneration ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={controller.mutating || missingSdk}
            data-channel-restart
            title={copy.restartHint}
            onClick={async () => {
              if (await controller.restartPlatform(platform.id, platform.restartGeneration!)) {
                onNotice(copy.saved);
              }
            }}
            className="text-warning"
          >
            {copy.restart}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          disabled={controller.mutating || (missingSdk && !platform.enabled)}
          data-channel-toggle
          onClick={async () => {
            if (await controller.updatePlatform(submission(!platform.enabled, [], [], []))) {
              onNotice(copy.saved);
            }
          }}
        >
          {platform.enabled ? copy.disable : copy.enable}
        </Button>
      </div>
      {controller.mutationError && !installFailed ? (
        <p role="alert" className="text-xs text-danger">
          {copy.mutationError}
        </p>
      ) : null}
    </div>
  );
}
