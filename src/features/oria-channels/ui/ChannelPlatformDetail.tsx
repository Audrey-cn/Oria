import { type ReactNode, useId, useMemo, useRef, useState } from 'react';

import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { channelFieldChoices } from '../../../shared/lib/channelFieldChoices';
import { getSecretProvider } from '../../../shared/lib/secretProviderCatalog';
import { Button, SettingsCard, SettingsRowStack } from '../../../shared/ui';
import { ChannelOnboarding } from './ChannelOnboarding';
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
import { channelQrSetup, channelStatusTone } from '../model/types';

const STATE_PILL_CLASS = {
  success: 'bg-success/10 text-success border-success/20',
  danger: 'bg-danger/10 text-danger border-danger/20',
  warning: 'bg-warning/10 text-warning border-warning/20',
  muted: 'bg-control text-text-400 border-border-subtle',
} as const;

// These pages issue tokens. Opening one never authorizes or connects the channel.
const tokenPages = new Map([
  ['telegram', getSecretProvider('TELEGRAM_BOT_TOKEN')?.dashboard],
  ['discord', 'https://discord.com/developers/applications'],
  ['slack', getSecretProvider('SLACK_BOT_TOKEN')?.dashboard],
]);

function TokenPageLink({ url, label, copy }: { url: string; label: string; copy: ChannelsCopy }) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <a
        className="inline-flex items-center gap-1 text-xs text-accent"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={async (event) => {
          const open = window.electronAPI?.openExternalUrl;
          if (!open) return;
          event.preventDefault();
          try {
            setFailed(!(await open(url)).ok);
          } catch {
            setFailed(true);
          }
        }}
      >
        {label} <ArrowUpRight size={13} aria-hidden />
      </a>
      {failed && (
        <p role="alert" className="w-full select-text break-all text-xs text-danger">
          {copy.tokenPageError} {url}
        </p>
      )}
    </>
  );
}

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
            data-sensitive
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
}: {
  catalog: OriaCoreMessagingCatalog;
  platform: OriaCoreMessagingPlatform;
  controller: OriaCoreMessagingController;
  copy: ChannelsCopy;
  language: AppSettings['language'];
}) {
  const [loginActive, setLoginActive] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const manualId = useId();
  const onboarding =
    typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore?.messagingOnboarding;
  const qrSetup = channelQrSetup(platform);
  const offerManualToggle = Boolean(
    onboarding &&
    qrSetup &&
    qrSetup !== 'bridge_missing' &&
    !controller.stale &&
    !platform.enabled &&
    !platform.restartGeneration &&
    !platform.fields.some((field) => field.isSet)
  );
  const [notice, setNotice] = useState('');
  const inputNodesRef = useRef<Record<string, HTMLInputElement | HTMLSelectElement>>({});
  const manualHidden = offerManualToggle && !manualOpen;
  function revealDraft() {
    const hasDraft = Object.values(inputNodesRef.current).some((node) => Boolean(node.value));
    if (hasDraft && manualHidden) setManualOpen(true);
    return hasDraft;
  }
  const inputRefCallbacksRef = useRef<
    Record<string, (node: HTMLInputElement | HTMLSelectElement | null) => void>
  >({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const pending =
    controller.pairings?.pending.filter((request) => request.platform === platform.id) ?? [];
  const approved =
    controller.pairings?.approved.filter((request) => request.platform === platform.id) ?? [];

  // Each profile/channel owns a keyed form. Clear secrets as their nodes detach.
  // A passive cleanup on channel changes can erase the next form's newly attached refs.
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
  // The WeCom bot adapter requires both credentials, although older inventories
  // only flag the Bot ID. The separate callback app uses different credentials.
  const requiredFields = fields.filter(
    ({ required, key }) => required || (platform.id === 'wecom' && /^(?:wecom_)?secret$/i.test(key))
  );
  const optionalFields = fields.filter((field) => !requiredFields.includes(field));
  const webhookFields =
    platform.id === 'feishu'
      ? optionalFields.filter(({ key }) =>
          /^(?:FEISHU_)?(?:encrypt_key|verification_token)$/i.test(key)
        )
      : [];
  const recommendedFields = optionalFields.filter(
    (field) => !field.advanced && !webhookFields.includes(field)
  );
  const advancedFields = optionalFields.filter(
    (field) => field.advanced && !webhookFields.includes(field)
  );
  const tokenPage = requiredFields.some(
    ({ key, isSet }) => !isSet && /(?:^|_)(?:bot|app)_token$/i.test(key)
  )
    ? tokenPages.get(platform.id)
    : undefined;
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
          disabled={loginActive || controller.mutating}
          inputRef={inputRef(field.key)}
          onClear={async () => {
            if (await controller.updatePlatform(submission(null, [], [field.key], [field.key]))) {
              setNotice(copy.saved);
            }
          }}
        />
      ))}
    </SettingsRowStack>
  );
  const renderTier = (label: string, fields: OriaCoreMessagingField[], extra?: ReactNode) =>
    fields.length === 0 ? null : (
      <SettingsCard role="region" aria-label={label}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-2.5">
          <h5 className="text-xs font-medium text-text-200">{label}</h5>
          {extra}
        </div>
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

      {qrSetup === 'bridge_missing' ? (
        <p className="text-xs text-text-300">{copy.whatsappUnavailable}</p>
      ) : onboarding && qrSetup ? (
        <ChannelOnboarding
          invoke={onboarding}
          profile={catalog.profile}
          platformId={qrSetup}
          copy={copy}
          disabled={controller.mutating || controller.stale}
          hasDraft={revealDraft}
          onActive={setLoginActive}
          onSaved={() => {
            setNotice(copy.loginSaved);
            void controller.refresh();
          }}
        />
      ) : null}

      {missingSdk && manualHidden ? (
        <p data-channel-sdk-notice className="text-xs text-text-300">
          {copy.sdkAfterScan}
        </p>
      ) : missingSdk ? (
        <SettingsCard data-channel-sdk-notice className="space-y-2 p-4 text-xs text-text-300">
          <p>{copy.sdkMissing(platform.dependencies!.missingPackages.join(', '))}</p>
          <Button
            variant="secondary"
            size="sm"
            data-channel-install-sdk
            disabled={loginActive || controller.mutating}
            aria-busy={controller.installing}
            onClick={async () => {
              const missing = requiredFields.find(
                ({ key, isSet }) => !isSet && !inputNodesRef.current[key]?.value.trim()
              );
              if (offerManualToggle && missing) {
                setNotice(copy.sdkSetupFirst);
                inputNodesRef.current[missing.key]?.focus();
                return;
              }
              if (
                await controller.installAndConnect(
                  submission(true, savableFieldKeys, [], savableFieldKeys)
                )
              ) {
                setNotice(copy.saved);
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
                disabled={loginActive || controller.mutating}
                kind="approve"
                onAction={async () => {
                  if (await controller.approvePairing(request)) setNotice(copy.pairingApproved);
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
                disabled={loginActive || controller.mutating}
                kind="revoke"
                onAction={async () => {
                  if (await controller.revokePairing(request)) setNotice(copy.pairingRevoked);
                }}
              />
            ))}
          </ul>
        </SettingsCard>
      ) : null}

      {offerManualToggle && (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={manualOpen}
          aria-controls={manualId}
          onClick={() => {
            setNotice('');
            setManualOpen((open) => !open);
          }}
        >
          {platform.id === 'wecom' || platform.id === 'qqbot'
            ? copy.manualBot
            : platform.id === 'feishu' || platform.id === 'dingtalk'
              ? copy.existingBot
              : platform.id === 'telegram'
                ? copy.useBotToken
                : copy.manualSetup}
          <ChevronDown aria-hidden size={14} className={manualOpen ? 'rotate-180' : ''} />
        </Button>
      )}
      <div id={manualId} hidden={manualHidden} className="space-y-4">
        {fields.length === 0 ? (
          <SettingsCard className="p-4 text-xs text-text-500">{copy.emptyFields}</SettingsCard>
        ) : (
          <div className="space-y-4">
            {renderTier(
              copy.requiredFields,
              requiredFields,
              tokenPage && (
                <TokenPageLink
                  url={tokenPage}
                  label={platform.id === 'slack' ? copy.slackApps : copy.tokenPage}
                  copy={copy}
                />
              )
            )}
            {renderTier(copy.recommendedFields, recommendedFields)}
            {renderTier(
              copy.feishuWebhook,
              webhookFields,
              <p className="w-full text-xs text-text-400">{copy.feishuWebhookHint}</p>
            )}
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
            disabled={loginActive || controller.mutating || fields.length === 0}
            data-channel-save
            onClick={async () => {
              if (
                await controller.updatePlatform(
                  submission(null, savableFieldKeys, [], savableFieldKeys)
                )
              ) {
                setNotice(copy.saved);
              }
            }}
          >
            {copy.save}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={loginActive || controller.mutating || missingSdk}
            data-channel-test
            onClick={async () => {
              if (await controller.testPlatform(platform.id)) setNotice(copy.tested);
            }}
          >
            {copy.test}
          </Button>
          {platform.restartGeneration ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={loginActive || controller.mutating || missingSdk}
              data-channel-restart
              title={copy.restartHint}
              onClick={async () => {
                if (await controller.restartPlatform(platform.id, platform.restartGeneration!)) {
                  setNotice(copy.saved);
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
            disabled={loginActive || controller.mutating || (missingSdk && !platform.enabled)}
            data-channel-toggle
            onClick={async () => {
              if (await controller.updatePlatform(submission(!platform.enabled, [], [], []))) {
                setNotice(copy.saved);
              }
            }}
          >
            {platform.enabled ? copy.disable : copy.enable}
          </Button>
        </div>
      </div>
      {controller.mutationError && !installFailed ? (
        <p role="alert" className="text-xs text-danger">
          {copy.mutationError}
        </p>
      ) : null}
      <div aria-live="polite" className="min-h-4 text-xs text-text-400">
        {notice}
      </div>
    </div>
  );
}
