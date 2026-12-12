import { Loader2, Pencil, RefreshCw, Trash2, TriangleAlert, Zap } from 'lucide-react';
import { useState, type MouseEvent, type RefObject } from 'react';

import { Button } from '../../../shared/ui';
import { tLang } from '@/shared/i18n';
import { ProviderBrandGlyph } from '@/shared/ui/ProviderBrandGlyph';
import { isUnavailableCatalogStandIn } from '@/shared/lib/oria-core/modelCatalogIdentity';
import { visibleProviderModels } from '@/shared/lib/modelDiscoveryFilter';
import {
  readModelCuration,
  useModelCurationRevision,
  writeModelCuration,
} from '@/shared/lib/modelCurationPreferences';
import { DiscoveredModelCurator } from './DiscoveredModelCurator';
import {
  MAIN_PROFILE_VALUE,
  type OriaCoreModelCenterController,
  type PublicOriaCoreModelProvider,
} from './OriaCoreModelCenterHelpers';
import { OAuthConnect } from './OriaCoreModelProviderDialogs';
import {
  authKindLabel,
  providerHealth,
  type ProviderTestState,
} from './OriaCoreModelProviderParts';

interface OriaCoreModelProviderCardProps {
  provider: PublicOriaCoreModelProvider;
  expanded: boolean;
  test: ProviderTestState | undefined;
  language: 'en' | 'zh';
  controller: OriaCoreModelCenterController;
  selectedProfile: string | null;
  destructiveDisabled: boolean;
  apiKeyRef: RefObject<HTMLInputElement | null>;
  oauthCode: string;
  setOauthCode(value: string): void;
  onSelect(provider: PublicOriaCoreModelProvider): void;
  onTest(provider: PublicOriaCoreModelProvider): void;
  onEdit(provider: PublicOriaCoreModelProvider): void;
  onDelete(provider: PublicOriaCoreModelProvider, event: MouseEvent<HTMLButtonElement>): void;
  onSaveKey(provider: PublicOriaCoreModelProvider): void;
  onStartOAuth(provider: PublicOriaCoreModelProvider): Promise<void>;
  setLocalError(error: string): void;
}

export function OriaCoreModelProviderCard({
  provider,
  expanded,
  test,
  language,
  controller,
  selectedProfile,
  destructiveDisabled,
  apiKeyRef,
  oauthCode,
  setOauthCode,
  onSelect,
  onTest,
  onEdit,
  onDelete,
  onSaveKey,
  onStartOAuth,
  setLocalError,
}: OriaCoreModelProviderCardProps) {
  useModelCurationRevision();
  const curation = readModelCuration(provider.slug);
  const visible = visibleProviderModels(provider, curation.enabled);
  const health = providerHealth(provider, test, language);
  const connected =
    provider.available &&
    ((provider.authKind !== 'api_key' && provider.authKind !== 'oauth') || provider.authenticated);
  const connectionLabel = test
    ? health.label
    : connected
      ? language === 'zh'
        ? '已连接'
        : 'Connected'
      : language === 'zh'
        ? '未连接'
        : 'Not connected';
  const testing = test?.phase === 'testing';
  return (
    <div className="overflow-hidden rounded-lg border border-[var(--oria-border-hairline)] bg-control/30">
      <Button
        variant="ghost"
        data-provider-option={provider.slug}
        aria-expanded={expanded}
        aria-controls={`oria-core-provider-panel-${provider.slug}`}
        onClick={() => onSelect(provider)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelect(provider);
          }
        }}
        className="h-auto! min-h-14 w-full justify-start! gap-3 rounded-none! px-4! py-3 text-left focus-visible:outline-offset-[-2px]! motion-reduce:transition-none"
      >
        <ProviderBrandGlyph
          provider={provider.slug}
          name={provider.name}
          className="text-text-400"
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-100">
          {provider.name}
        </span>
        <span className="shrink-0 text-[11px] text-text-500">
          {visible.length} {tLang(language, 'oriaCoreModelCenter.modelsCount')}
        </span>
        <span
          role="img"
          aria-label={connectionLabel}
          title={health.detail ?? connectionLabel}
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${test || !connected ? health.dot : 'bg-success'}`}
        />
      </Button>
      <div
        id={`oria-core-provider-panel-${provider.slug}`}
        aria-hidden={!expanded}
        inert={!expanded}
        className={`grid transition-[grid-template-rows,visibility] duration-200 motion-reduce:transition-none ${expanded ? 'visible grid-rows-[1fr]' : 'invisible grid-rows-[0fr]'}`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="mx-4 border-t border-[var(--oria-border-hairline)] py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-text-500">
                <span>{authKindLabel(provider, language)}</span>
                <span
                  data-model-provider-health-dot={provider.slug}
                  aria-hidden
                  className={`h-1.5 w-1.5 rounded-full ${health.dot}`}
                />
                <span
                  data-model-provider-health={provider.slug}
                  title={health.detail ?? undefined}
                  className={
                    health.tone === 'danger'
                      ? 'text-danger'
                      : health.tone === 'warning'
                        ? 'text-warning'
                        : ''
                  }
                >
                  {health.label}
                </span>
                {provider.warning ? (
                  <span
                    data-model-provider-catalog-warning={provider.slug}
                    title={provider.warning}
                  >
                    <TriangleAlert size={12} className="text-warning" />
                  </span>
                ) : null}
              </div>
              {provider.slug !== 'moa' ? (
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                  {provider.authKind === 'local' ? (
                    <Button
                      variant="icon"
                      size="sm"
                      data-model-center-local-refresh
                      title={tLang(language, 'oriaCoreModelCenter.refreshLocal')}
                      disabled={destructiveDisabled}
                      onClick={() => void controller.refresh({ force: true })}
                    >
                      <RefreshCw size={13} />
                    </Button>
                  ) : null}
                  {provider.configured ? (
                    <>
                      <Button
                        variant="icon"
                        size="sm"
                        data-model-center-test-configured-provider={provider.slug}
                        disabled={destructiveDisabled || testing}
                        title={tLang(language, 'oriaCoreModelCenter.testConnection')}
                        onClick={(e) => {
                          e.stopPropagation();
                          onTest(provider);
                        }}
                      >
                        {testing ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Zap size={13} />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-model-center-edit-provider={provider.slug}
                        title={tLang(language, 'oriaCoreModelCenter.edit')}
                        disabled={destructiveDisabled}
                        onClick={(e) => {
                          e.stopPropagation();
                          onEdit(provider);
                        }}
                      >
                        <Pencil size={12} />
                        {tLang(language, 'oriaCoreModelCenter.edit')}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        data-testid="model-center-disconnect"
                        data-model-center-delete-provider={provider.slug}
                        data-model-center-disconnect={provider.userDefined ? undefined : true}
                        title={tLang(language, 'oriaCoreModelCenter.delete')}
                        disabled={destructiveDisabled}
                        onClick={(event) => {
                          event.stopPropagation();
                          onDelete(provider, event);
                        }}
                      >
                        <Trash2 size={12} />
                        {tLang(language, 'oriaCoreModelCenter.delete')}
                      </Button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
            {expanded && provider.authKind === 'api_key' ? (
              <div className="mt-4 flex flex-wrap items-end gap-2">
                <label className="min-w-0 flex-1 space-y-1.5 text-xs text-text-400">
                  <span>{tLang(language, 'oriaCoreModelCenter.apiKey')}</span>
                  <input
                    key={`${selectedProfile ?? MAIN_PROFILE_VALUE}:${provider.slug}`}
                    ref={apiKeyRef}
                    data-model-center-api-key
                    type="password"
                    autoComplete="off"
                    placeholder={tLang(
                      language,
                      provider.configured
                        ? 'oriaCoreModelCenter.replaceKeyHint'
                        : 'oriaCoreModelCenter.apiKey'
                    )}
                    className="h-9 w-full rounded-md border border-border bg-control px-3 text-xs text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                  />
                </label>
                <Button
                  data-model-center-save-key
                  variant="secondary"
                  size="sm"
                  disabled={destructiveDisabled}
                  onClick={() => onSaveKey(provider)}
                >
                  {tLang(language, 'oriaCoreModelCenter.saveConnection')}
                </Button>
              </div>
            ) : null}
            {expanded && provider.authKind === 'oauth' ? (
              <div className="mt-4">
                <OAuthConnect
                  provider={provider}
                  controller={controller}
                  language={language}
                  oauthCode={oauthCode}
                  setOauthCode={setOauthCode}
                  attempt={
                    controller.mutation.authProvider === provider.slug
                      ? controller.mutation.authAttempt
                      : null
                  }
                  onStart={onStartOAuth}
                  setLocalError={setLocalError}
                />
              </div>
            ) : null}
            {expanded && provider.configured ? (
              <InlineModelCurator
                key={`${provider.slug}:${JSON.stringify(provider.customConfig?.models)}`}
                provider={provider}
                controller={controller}
                language={language}
                disabled={destructiveDisabled}
                onError={setLocalError}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function InlineModelCurator({
  provider,
  controller,
  language,
  disabled,
  onError,
}: {
  provider: PublicOriaCoreModelProvider;
  controller: OriaCoreModelCenterController;
  language: 'en' | 'zh';
  disabled: boolean;
  onError(error: string): void;
}) {
  const curation = readModelCuration(provider.slug);
  const config = provider.customConfig;
  const catalogModels = provider.models.filter(
    (model) => model.provider === provider.slug && !isUnavailableCatalogStandIn(model)
  );
  const candidates = catalogModels.map(({ model, featured }) => ({ id: model, featured }));
  const [changed, setChanged] = useState<string[] | null>(null);
  const checked =
    changed ?? visibleProviderModels(provider, curation.enabled).map((model) => model.model);
  const save = async () => {
    onError('');
    try {
      if (config) {
        const defaultModel = checked.includes(config.defaultModel)
          ? config.defaultModel
          : checked[0];
        if (!defaultModel) return;
        await controller.upsertCustomModelProvider({
          provider: provider.slug,
          name: provider.name,
          baseUrl: config.baseUrl,
          apiMode: config.apiMode,
          defaultModel,
          models: checked,
          discovery: false,
        });
        writeModelCuration(provider.slug, {
          ...curation,
          enabled: undefined,
          discovered: [
            ...new Map(
              [...candidates, ...(curation.discovered ?? [])].map((entry) => [entry.id, entry])
            ).values(),
          ],
        });
      } else {
        writeModelCuration(provider.slug, { ...curation, enabled: checked });
      }
      setChanged(null);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return (
    <div className="mt-4 space-y-2" data-settings-editor-pane="details">
      <DiscoveredModelCurator
        models={[...candidates, ...(curation.discovered ?? [])]}
        checked={checked}
        language={language}
        disabled={disabled}
        onChange={setChanged}
      />
      {changed ? (
        <Button
          size="sm"
          disabled={disabled || (Boolean(config) && !checked.length)}
          onClick={() => void save()}
        >
          {language === 'zh' ? '保存模型选择' : 'Save model selection'}
        </Button>
      ) : null}
    </div>
  );
}
