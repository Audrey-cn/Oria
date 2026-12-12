import { useEffect, useMemo, useState } from 'react';
import { Boxes, Globe, KeyRound, ShieldCheck } from 'lucide-react';
import { ConnectorBrandIcon, Modal } from '../../../shared/ui';
import {
  applyMcpSecrets,
  buildMcpServerEntry,
  findMcpTemplate,
  type McpSecretField,
  type McpServerConfigDraft,
  type McpSourceTemplate,
} from '../model/mcpTemplates';
import type { McpSourceParseResult } from '../model/parseMcpSourceCommand';
import { installMcpSource } from '../model/mcpSourceInstall';

type Locale = 'zh' | 'en';

interface McpSourcePanelProps {
  isOpen: boolean;
  result: McpSourceParseResult | null;
  language: string;
  onClose: () => void;
  /** Called after a source is successfully written to mcpServers. */
  onAdded?: (name: string) => void;
}

const copy = {
  zh: {
    title: '添加 MCP 数据源',
    chooseSource: '选择要连接的数据源',
    none: '无法识别该数据源命令。试试 /source filesystem ~/项目、/source github，或直接粘贴一个 https:// 地址。',
    nameLabel: '名称',
    namePlaceholder: '数据源名称',
    transportLabel: '连接方式',
    commandLabel: '启动命令',
    urlLabel: '服务地址',
    argRequired: '请填写后再继续',
    secretsHint: '敏感凭据使用系统安全存储加密，不会发给模型。',
    oauthHint: '通过 OAuth 授权连接，无需手动粘贴令牌。',
    useTokenInstead: '改用令牌手动连接',
    useOauthInstead: '改用 OAuth 授权',
    add: '添加数据源',
    addAndAuth: '添加并授权',
    addWithToken: '用令牌添加',
    cancel: '取消',
    adding: '正在添加…',
    unavailable: '仅在桌面端可写入 MCP 配置。',
    success: '数据源已添加',
    pickHint: '检测到多个可能的数据源，请选择一个：',
  },
  en: {
    title: 'Add an MCP source',
    chooseSource: 'Choose a source to connect',
    none: 'Could not recognize that source command. Try /source filesystem ~/project, /source github, or paste an https:// URL.',
    nameLabel: 'Name',
    namePlaceholder: 'Source name',
    transportLabel: 'Transport',
    commandLabel: 'Launch command',
    urlLabel: 'Server URL',
    argRequired: 'Fill this in to continue',
    secretsHint: 'Credentials stay on this machine and are never sent to the model.',
    oauthHint: 'Connect through an OAuth flow — no token to paste.',
    useTokenInstead: 'Use a token manually instead',
    useOauthInstead: 'Use OAuth instead',
    add: 'Add source',
    addAndAuth: 'Add & authorize',
    addWithToken: 'Add with token',
    cancel: 'Cancel',
    adding: 'Adding…',
    unavailable: 'MCP config can only be written in the desktop app.',
    success: 'Source added',
    pickHint: 'Several sources matched — pick one:',
  },
} as const;

function transportLabel(t: McpServerConfigDraft['type']): string {
  if (t === 'stdio') return 'stdio';
  if (t === 'sse') return 'SSE';
  return 'Streamable HTTP';
}

function commandPreview(config: McpServerConfigDraft): string {
  if (config.type === 'stdio') {
    return [config.command, ...(config.args ?? [])].filter(Boolean).join(' ');
  }
  return config.url ?? '';
}

const CUSTOM_TEMPLATE = findMcpTemplate('custom');

export function McpSourcePanel({
  isOpen,
  result,
  language,
  onClose,
  onAdded,
}: McpSourcePanelProps) {
  const locale: Locale = language?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  const t = copy[locale];
  const mcpApi = typeof window !== 'undefined' ? window.electronAPI?.mcp : undefined;

  // Explicit pick when the command was ambiguous; otherwise the template is
  // derived from the parse result below. Edit overrides default to `null`
  // (untouched) so the displayed values fall back to the parse result without
  // depending on an effect having run — correct on the very first render / SSR.
  const [pickedTemplate, setPickedTemplate] = useState<McpSourceTemplate | null>(null);
  const [nameEdit, setNameEdit] = useState<string | null>(null);
  const [argEdit, setArgEdit] = useState<string | null>(null);
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const [manualToken, setManualToken] = useState(false);
  const [status, setStatus] = useState<'idle' | 'submitting' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');

  // Derive the template + initial arg from the incoming parse result.
  const initial = useMemo((): { template: McpSourceTemplate | null; arg: string } => {
    if (!result) return { template: null, arg: '' };
    if (result.kind === 'template') return { template: result.template, arg: result.arg ?? '' };
    if (result.kind === 'custom-url') return { template: CUSTOM_TEMPLATE ?? null, arg: result.url };
    return { template: null, arg: '' };
  }, [result]);

  // Clear edit overrides whenever the panel opens with a new result.
  useEffect(() => {
    if (!isOpen) return;
    setPickedTemplate(null);
    setNameEdit(null);
    setArgEdit(null);
    setSecretValues({});
    setManualToken(false);
    setStatus('idle');
    setErrorMsg('');
  }, [isOpen, initial]);

  const template = pickedTemplate ?? initial.template;
  const arg = argEdit ?? initial.arg;
  const suggestions = result?.kind === 'ambiguous' ? result.suggestions : [];

  const entry = useMemo(() => {
    if (!template) return null;
    return buildMcpServerEntry(template, {
      arg: arg.trim() || undefined,
      name: nameEdit?.trim() || undefined,
    });
  }, [template, arg, nameEdit]);

  if (!isOpen) return null;

  const argRequired = Boolean(template?.arg?.required);
  const argMissing = argRequired && !arg.trim();
  const usingOauth = Boolean(entry?.oauth) && !manualToken;
  const secretsToCollect: McpSecretField[] = usingOauth ? [] : (entry?.pendingSecrets ?? []);
  const secretsMissing = secretsToCollect.some((s) => !secretValues[s.key]?.trim());

  const canSubmit =
    Boolean(mcpApi?.removeServer) &&
    Boolean(entry) &&
    !argMissing &&
    !secretsMissing &&
    status !== 'submitting';

  const handleConfirm = async () => {
    if (!entry || !mcpApi) return;
    setStatus('submitting');
    setErrorMsg('');

    // Inject user-supplied secrets into env / headers (never the agent).
    const config = applyMcpSecrets(entry.config, secretsToCollect, secretValues);

    try {
      await installMcpSource({ name: entry.name, config }, usingOauth, mcpApi);
      onAdded?.(entry.name);
      onClose();
    } catch (err) {
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.title} size="md">
      {!template ? (
        suggestions.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-text-400">{t.pickHint}</p>
            <div className="flex flex-col gap-1">
              {suggestions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setPickedTemplate(s)}
                  className="surface-floating flex items-start gap-3 rounded-lg border border-border-default p-3 text-left transition-colors hover:bg-control-hover"
                >
                  <ConnectorBrandIcon
                    id={s.id}
                    name={s.label}
                    size={18}
                    className="mt-0.5"
                    fallback={
                      <Boxes className="mt-0.5 h-4 w-4 shrink-0 text-text-400" aria-hidden />
                    }
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-text-100">{s.label}</span>
                    <span className="block truncate text-xs text-text-500">{s.description}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-sm text-text-400">{t.none}</p>
        )
      ) : (
        <div className="flex flex-col gap-4">
          <div className="surface-floating rounded-lg border border-border-default p-3">
            <div className="flex items-center gap-2">
              <ConnectorBrandIcon
                id={template.id}
                name={template.label}
                size={18}
                fallback={
                  entry?.config.type === 'stdio' ? (
                    <Boxes className="h-4 w-4 text-text-400" aria-hidden />
                  ) : (
                    <Globe className="h-4 w-4 text-text-400" aria-hidden />
                  )
                }
              />
              <span className="text-sm font-medium text-text-100">{template.label}</span>
              <span className="rounded border border-border-subtle px-1.5 py-0.5 text-[11px] text-text-500">
                {transportLabel(entry?.config.type ?? template.transport)}
              </span>
            </div>
            <p className="mt-1 text-xs text-text-500">{template.description}</p>
          </div>

          {/* Server name */}
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text-400">{t.nameLabel}</span>
            <input
              value={nameEdit ?? entry?.name ?? ''}
              onChange={(e) => setNameEdit(e.target.value)}
              placeholder={t.namePlaceholder}
              className="h-9 rounded-md border border-border-subtle bg-bg-100 px-3 text-sm text-text-100 outline-none transition-colors placeholder:text-text-500 focus:border-border-strong"
            />
          </label>

          {/* Required positional argument (folder path / URL) */}
          {template.arg ? (
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-text-400">
                {template.id === 'custom' ? t.urlLabel : template.arg.label}
              </span>
              <input
                value={arg}
                onChange={(e) => setArgEdit(e.target.value)}
                placeholder={template.arg.example}
                className={`h-9 rounded-md border bg-bg-100 px-3 text-sm text-text-100 outline-none transition-colors placeholder:text-text-500 focus:border-border-strong ${
                  argMissing ? 'border-danger/50' : 'border-border-subtle'
                }`}
              />
              {argMissing ? <span className="text-[11px] text-danger">{t.argRequired}</span> : null}
            </label>
          ) : null}

          {/* Launch command / URL preview */}
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text-400">
              {entry?.config.type === 'stdio' ? t.commandLabel : t.urlLabel}
            </span>
            <code className="block truncate rounded-md border border-border-subtle bg-control/20 px-3 py-2 text-xs text-text-300">
              {commandPreview(entry?.config ?? template.build({ arg: arg.trim() || undefined }))}
            </code>
          </div>

          {/* OAuth note */}
          {usingOauth ? (
            <div className="flex items-start gap-2 rounded-lg border border-border-default surface-floating p-3">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" />
              <p className="text-xs text-text-400">{t.oauthHint}</p>
            </div>
          ) : null}

          {/* Secret inputs (env / headers) */}
          {secretsToCollect.length > 0 ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5 text-xs text-text-500">
                <KeyRound className="h-3.5 w-3.5" />
                <span>{t.secretsHint}</span>
              </div>
              {secretsToCollect.map((secret) => (
                <label key={secret.key} className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-text-400">{secret.label}</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={secretValues[secret.key] ?? ''}
                    onChange={(e) =>
                      setSecretValues((cur) => ({ ...cur, [secret.key]: e.target.value }))
                    }
                    placeholder={secret.placeholder}
                    className="h-9 rounded-md border border-border-subtle bg-bg-100 px-3 text-sm text-text-100 outline-none transition-colors placeholder:text-text-500 focus:border-border-strong"
                  />
                </label>
              ))}
            </div>
          ) : null}

          {/* OAuth <-> token toggle (templates that support both, e.g. GitHub) */}
          {entry?.oauth && entry.pendingSecrets.length > 0 ? (
            <button
              type="button"
              onClick={() => setManualToken((v) => !v)}
              className="self-start text-xs text-accent hover:text-accent-hover"
            >
              {manualToken ? t.useOauthInstead : t.useTokenInstead}
            </button>
          ) : null}

          {!mcpApi ? <p className="text-xs text-warning">{t.unavailable}</p> : null}
          {status === 'error' ? <p className="text-xs text-danger">{errorMsg}</p> : null}
        </div>
      )}

      <div className="mt-5 flex items-center justify-end gap-2 border-t border-border-subtle pt-4">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-9 items-center rounded-md border border-border-subtle bg-bg-100 px-3.5 text-sm font-medium text-text-200 transition-colors hover:bg-control-hover hover:text-text-100"
        >
          {t.cancel}
        </button>
        {template ? (
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void handleConfirm()}
            className="inline-flex h-9 items-center rounded-md bg-text-100 px-3.5 text-sm font-medium text-app shadow-control transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {status === 'submitting'
              ? t.adding
              : usingOauth
                ? t.addAndAuth
                : secretsToCollect.length > 0
                  ? t.addWithToken
                  : t.add}
          </button>
        ) : null}
      </div>
    </Modal>
  );
}
