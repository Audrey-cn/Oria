import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Clipboard,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  ShieldCheck,
} from 'lucide-react';

import type { SecretVaultEntrySummary, SecretVaultScope } from '../../types/secret-vault';
import { getSecretProvider } from '../lib/secretProviderCatalog';
import './VaultSecretCard.css';

export interface VaultSecretCardProps {
  envVar: string;
  profile?: string | null;
  projectPath?: string | null;
  language: string;
  vaultSupported?: boolean;
  onRespond: (answer: string | false | { vaultEnvVar: string }) => Promise<void>;
  onSealed?: (summary: SecretVaultEntrySummary) => void;
}

interface SealedVaultReceiptProps {
  summary: SecretVaultEntrySummary;
  language: string;
  onRevoked?: () => void;
}

const labels = {
  zh: {
    dashboard: '获取 Key',
    looking: '正在检查密钥库…',
    global: '存入全局钥匙串',
    project: '当前项目',
    session: '仅本次会话',
    scope: '保存范围',
    projectUnavailable: '打开项目后可用',
    shadowed: '撤销较小范围的密钥后可用',
    sending: '正在提交授权…',
    memory: '仅保存在内存中 · 模型上下文不可见',
    secure: '端到端写入系统钥匙串 · 模型上下文不可见',
    existing: '系统钥匙串中已存有',
    existingSession: '内存中已存有',
    paste: '粘贴并清空剪贴板',
    reveal: '显示密钥',
    hide: '隐藏密钥',
    empty: '在此输入密钥',
    key: '密钥',
    request: '密钥请求',
    matching: '前缀匹配',
    unusual: '前缀与常见格式不同，仍可继续',
    all: '允许所有 Bot 自动复用此密钥（免再次确认）',
    allow: '一键授权此 Bot 使用',
    store: '保存并授权',
    change: '更换新密钥…',
    keep: '使用已保存的密钥',
    deny: '拒绝',
    denied: '已拒绝提供密钥',
    retry: '重试提交',
    ready: '密钥已保存，可重新提交授权。',
    direct: '直接提交',
    directNote: '密钥将直接交给当前请求，不存入 Oria 密钥库。',
    unavailable: '密钥库当前不可用。',
    unsupported: '更新桌面运行时后即可使用密钥库。',
    invalid: '请求包含无效的环境变量名。',
    sent: '已向当前请求提交密钥',
    retryLookup: '重新检查密钥库',
    lookupError: '暂时无法读取密钥库，请重试。',
    storeError: '保存失败，请重试。',
    deliveryError: '提交失败，请重试。',
    authorizeError: '授权失败，请重试。',
    pasteError: '无法读取剪贴板，请手动粘贴。',
    clearError: '已粘贴。请手动清空剪贴板。',
    linkError: '无法打开服务商页面。',
    sealed: '已由系统钥匙串加密托管',
    inMemory: '已临时保存在内存中',
    revoke: '撤销',
    revokeSaved: '撤销已保存的密钥',
    revoked: '已从密钥库移除',
    revokeError: '撤销失败，请重试。',
    stale: '密钥记录已更新，请使用最新回执。',
  },
  en: {
    dashboard: 'Get a key',
    looking: 'Checking the vault…',
    global: 'Global keychain',
    project: 'This project',
    session: 'This session',
    scope: 'Save for',
    projectUnavailable: 'Open a project to use this scope',
    shadowed: 'Revoke the narrower key to use this scope',
    sending: 'Sending authorization…',
    memory: 'Held in memory · Hidden from model context',
    secure: 'Encrypted with the system keychain · Hidden from model context',
    existing: 'The system keychain already has',
    existingSession: 'Session memory already has',
    paste: 'Paste and clear clipboard',
    reveal: 'Show key',
    hide: 'Hide key',
    empty: 'Enter your key',
    key: 'Secret key',
    request: 'Credential request',
    matching: 'Prefix matches',
    unusual: 'Unusual prefix. You can still continue.',
    all: 'Allow all bots to reuse this key without asking',
    allow: 'Authorize this bot',
    store: 'Save and authorize',
    change: 'Use a new key…',
    keep: 'Use the saved key',
    deny: 'Decline',
    denied: 'Key request declined',
    retry: 'Retry submission',
    ready: 'The key is saved. Retry sending the authorization.',
    direct: 'Send directly',
    directNote: 'The current request receives this key directly. The Oria vault will not save it.',
    unavailable: 'The vault is unavailable.',
    unsupported: 'Update the desktop runtime to use the vault.',
    invalid: 'This request contains an invalid environment variable name.',
    sent: 'Key sent to the current request',
    retryLookup: 'Check the vault again',
    lookupError: 'Could not read the vault. Try again.',
    storeError: 'Could not save the key. Try again.',
    deliveryError: 'Could not submit. Try again.',
    authorizeError: 'Could not authorize this bot. Try again.',
    pasteError: 'Clipboard unavailable. Paste the key manually.',
    clearError: 'Pasted. Please clear your clipboard manually.',
    linkError: 'Could not open the provider dashboard.',
    sealed: 'Encrypted with the system keychain',
    inMemory: 'Held in session memory',
    revoke: 'Revoke',
    revokeSaved: 'Revoke saved key',
    revoked: 'Removed from the vault',
    revokeError: 'Could not revoke the key. Try again.',
    stale: 'The key has changed. Use the latest receipt.',
  },
} as const;
const textFor = (language: string) => labels[language.startsWith('zh') ? 'zh' : 'en'];

const scopeOrder = ['session', 'project', 'global'] as const;

function target(summary: SecretVaultEntrySummary) {
  return {
    envVar: summary.envVar,
    scope: summary.scope,
    projectPath: summary.projectPath ?? null,
    expectedUpdatedAt: summary.updatedAt,
  };
}

function maskedHint(summary: SecretVaultEntrySummary) {
  return /^••••[\s\S]{4}$/u.test(summary.maskedHint) ? summary.maskedHint : '••••••••';
}

export function SealedVaultReceipt({ summary, language, onRevoked }: SealedVaultReceiptProps) {
  const t = textFor(language);
  const [state, setState] = useState<'sealed' | 'revoking' | 'revoked' | 'stale' | 'error'>(
    'sealed'
  );
  const processing = useRef(false);
  async function revoke() {
    if (processing.current) return;
    processing.current = true;
    setState('revoking');
    try {
      const vault = window.electronAPI?.vault;
      if (!vault) throw new Error('Vault is unavailable');
      await vault.revokeSecret(target(summary));
      setState('revoked');
      onRevoked?.();
    } catch (error) {
      setState(
        error instanceof Error && error.message.includes('Vault entry has changed.')
          ? 'stale'
          : 'error'
      );
    } finally {
      processing.current = false;
    }
  }

  return (
    <div className="vault-receipt" data-vault-receipt data-state={state}>
      <div className="vault-receipt-line" role="status">
        <LockKeyhole size={14} aria-hidden="true" />
        <code>{summary.envVar}</code>
        {state !== 'revoked' && <code className="vault-hint">{maskedHint(summary)}</code>}
        <span>
          {state === 'revoked' ? t.revoked : summary.scope === 'session' ? t.inMemory : t.sealed}
        </span>
      </div>
      {state !== 'revoked' && state !== 'stale' && (
        <button
          type="button"
          className="vault-link"
          disabled={state === 'revoking'}
          onClick={() => void revoke()}
        >
          {t.revoke}
        </button>
      )}
      {state === 'error' && <p role="alert">{t.revokeError}</p>}
      {state === 'stale' && <p role="status">{t.stale}</p>}
    </div>
  );
}

type Phase =
  | 'loading'
  | 'unsupported'
  | 'invalid'
  | 'lookupError'
  | 'entry'
  | 'reuse'
  | 'auto'
  | 'retry'
  | 'direct'
  | 'sealed'
  | 'sent'
  | 'declined';
type Notice =
  | 'storeError'
  | 'deliveryError'
  | 'authorizeError'
  | 'pasteError'
  | 'clearError'
  | 'linkError'
  | 'revokeError';

export function VaultSecretCard(props: VaultSecretCardProps) {
  return (
    <VaultPrompt
      key={JSON.stringify([props.envVar, props.profile, props.projectPath, props.vaultSupported])}
      {...props}
    />
  );
}

function VaultPrompt({
  envVar,
  profile = null,
  projectPath = null,
  vaultSupported = true,
  language,
  onRespond,
  onSealed,
}: VaultSecretCardProps) {
  const t = textFor(language);
  const id = useId();
  const vault = window.electronAPI?.vault;
  const provider = getSecretProvider(envVar);
  const [phase, setPhase] = useState<Phase>('loading');
  const [summary, setSummary] = useState<SecretVaultEntrySummary | null>(null);
  const [scope, setScope] = useState<SecretVaultScope>('global');
  const [autoTrust, setAutoTrust] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [hasValue, setHasValue] = useState(false);
  const [prefixMatches, setPrefixMatches] = useState<boolean | null>(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const processing = useRef(false);

  useEffect(() => {
    let current = true;
    async function lookup() {
      try {
        if (!vault) {
          setPhase('direct');
          return;
        }
        if (!vaultSupported || !/^[A-Z][A-Z0-9_]{0,127}$/.test(envVar)) {
          setPhase(vaultSupported ? 'invalid' : 'unsupported');
          return;
        }
        const { summary: entry, alreadyAuthorized } = await vault.lookupSecret({
          envVar,
          profile,
          projectPath,
        });
        if (!current) return;
        setSummary(entry);
        if (entry) {
          setAutoTrust(entry.autoTrustAllBots);
          setPhase(
            entry.scope === 'global' &&
              entry.autoTrustAllBots &&
              entry.trustedBots.includes('*') &&
              alreadyAuthorized
              ? 'auto'
              : 'reuse'
          );
        } else {
          setPhase('entry');
        }
      } catch {
        if (current) setPhase('lookupError');
      }
    }
    void lookup();
    return () => {
      current = false;
    };
  }, [envVar, profile, projectPath, vault, vaultSupported, lookupAttempt]);

  const run = useCallback(async (action: () => Promise<void>, error: Notice) => {
    if (processing.current) return;
    processing.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch {
      setNotice(error);
    } finally {
      setBusy(false);
      processing.current = false;
    }
  }, []);

  const deliver = useCallback(
    async (entry: SecretVaultEntrySummary) => {
      // The grant is already saved. A failed delivery retries with metadata only.
      setSummary(entry);
      setPhase('retry');
      try {
        await onRespond({ vaultEnvVar: envVar });
      } catch {
        setNotice('deliveryError');
        return;
      }
      setPhase('sealed');
      onSealed?.(entry);
    },
    [envVar, onRespond, onSealed]
  );

  useEffect(() => {
    if (phase === 'auto' && summary) void run(() => deliver(summary), 'deliveryError');
  }, [phase, summary, run, deliver]);

  function updateIndicators(value: string) {
    setHasValue(Boolean(value));
    setPrefixMatches(
      value && provider?.prefixes
        ? provider.prefixes.some((prefix) => value.startsWith(prefix))
        : null
    );
  }

  function clearInput() {
    if (field.current) field.current.value = '';
    updateIndicators('');
    setVisible(false);
  }

  function submit() {
    if (phase === 'retry' && summary) return run(() => deliver(summary), 'deliveryError');
    if (phase === 'reuse' && summary && vault) {
      return run(async () => {
        const entry = await vault.authorizeBot({
          ...target(summary),
          profile,
          autoTrustAllBots: summary.scope === 'global' && autoTrust,
        });
        await deliver(entry);
      }, 'authorizeError');
    }
    const value = field.current?.value;
    if (!value) return;
    setVisible(false);
    if (phase === 'direct') {
      return run(async () => {
        await onRespond(value);
        clearInput();
        setPhase('sent');
      }, 'deliveryError');
    }
    if (phase === 'entry' && vault) {
      return run(async () => {
        const entry = await vault.storeSecret({
          envVar,
          value,
          scope,
          profile,
          projectPath,
          autoTrustAllBots: scope === 'global' && autoTrust,
        });
        clearInput();
        await deliver(entry);
      }, 'storeError');
    }
  }

  async function paste() {
    const text = await navigator.clipboard.readText();
    if (!text || !field.current) return;
    field.current.value = text;
    updateIndicators(text);
    setVisible(false);
    try {
      await navigator.clipboard.writeText('');
    } catch {
      setNotice('clearError');
    }
  }

  if (phase === 'sealed' && summary)
    return <SealedVaultReceipt summary={summary} language={language} />;
  if (phase === 'declined' || phase === 'sent')
    return (
      <p className="vault-receipt" role="status">
        <Check size={14} aria-hidden="true" />
        {phase === 'sent' ? t.sent : t.denied}
      </p>
    );

  const entering = phase === 'entry' || phase === 'direct';
  const blocked = phase === 'lookupError' || phase === 'unsupported' || phase === 'invalid';
  const loading = phase === 'loading' || phase === 'auto';
  const security = (phase === 'entry' ? scope : summary?.scope) === 'session' ? t.memory : t.secure;
  const showTrust =
    (phase === 'entry' && scope === 'global') || (phase === 'reuse' && summary?.scope === 'global');
  const submitText =
    phase === 'retry'
      ? t.retry
      : phase === 'reuse'
        ? t.allow
        : phase === 'direct'
          ? t.direct
          : t.store;

  return (
    <section
      className="vault-card"
      data-vault-secret-card
      data-state={phase}
      aria-labelledby={id + '-title'}
      aria-busy={busy || loading}
    >
      <header className="vault-card-head">
        <span className="vault-icon">
          <KeyRound size={18} aria-hidden="true" />
        </span>
        <div className="vault-heading">
          <p>{provider?.name ?? t.key}</p>
          <h4 id={id + '-title'}>
            <code>{phase === 'invalid' ? t.request : envVar || t.request}</code>
          </h4>
        </div>
        {provider && (
          <a
            className="vault-link vault-dashboard"
            href={provider.dashboard}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              const open = window.electronAPI?.openExternalUrl;
              if (!open) return;
              event.preventDefault();
              void open(provider.dashboard).then(
                (result) => {
                  if (!result.ok) setNotice('linkError');
                },
                () => setNotice('linkError')
              );
            }}
          >
            {t.dashboard}
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        )}
      </header>
      {loading ? (
        <p className="vault-note" role="status">
          {t.looking}
        </p>
      ) : (
        <form
          className="vault-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {phase === 'direct' && (
            <p className="vault-note">
              {t.unavailable} {t.directNote}
            </p>
          )}
          {blocked && (
            <p className="vault-error" role="alert">
              {t[phase]}
            </p>
          )}
          {phase === 'reuse' && summary && (
            <p className="vault-existing">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>
                {summary.scope === 'session' ? t.existingSession : t.existing} <code>{envVar}</code>{' '}
                (<code>{maskedHint(summary)}</code>)
              </span>
            </p>
          )}
          {phase === 'retry' && (
            <p className="vault-note" role="status">
              {busy ? t.sending : t.ready}
            </p>
          )}
          {entering && (
            <>
              <div className="vault-input-row">
                <input
                  id={id + '-value'}
                  aria-label={t.key}
                  placeholder={t.empty}
                  data-sensitive
                  type={visible ? 'text' : 'password'}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  ref={field}
                  disabled={busy}
                  onChange={(event) => updateIndicators(event.target.value)}
                />
                <button
                  className="vault-eye"
                  aria-label={visible ? t.hide : t.reveal}
                  aria-pressed={visible}
                  type="button"
                  disabled={busy}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <div className="vault-input-tools">
                <button
                  type="button"
                  className="vault-link"
                  disabled={busy}
                  onClick={() => void run(paste, 'pasteError')}
                >
                  <Clipboard size={13} aria-hidden="true" />
                  {t.paste}
                </button>
                {prefixMatches !== null && (
                  <span
                    className={'vault-prefix ' + (prefixMatches ? 'matches' : '')}
                    role="status"
                  >
                    {prefixMatches && <Check size={12} aria-hidden="true" />}
                    {prefixMatches ? t.matching : t.unusual}
                  </span>
                )}
              </div>
            </>
          )}
          {phase === 'entry' && (
            <fieldset className="vault-scopes" disabled={busy}>
              <legend>{t.scope}</legend>
              {scopeOrder.map((choice) => {
                const shadowed =
                  summary && scopeOrder.indexOf(choice) > scopeOrder.indexOf(summary.scope);
                const unavailable = choice === 'project' && !projectPath;
                return (
                  <label
                    key={choice}
                    title={
                      unavailable
                        ? t.projectUnavailable
                        : shadowed
                          ? t.shadowed
                          : choice === 'project'
                            ? projectPath || undefined
                            : undefined
                    }
                  >
                    <input
                      type="radio"
                      name={id + '-scope'}
                      value={choice}
                      checked={scope === choice}
                      disabled={Boolean(shadowed || unavailable)}
                      onChange={() => {
                        setScope(choice);
                        setAutoTrust(false);
                      }}
                    />
                    <span>{t[choice]}</span>
                  </label>
                );
              })}
            </fieldset>
          )}
          {showTrust && (
            <label className="vault-trust">
              <input
                type="checkbox"
                checked={autoTrust}
                disabled={busy}
                onChange={(event) => setAutoTrust(event.target.checked)}
              />
              {t.all}
            </label>
          )}
          <div className="vault-actions">
            {!blocked && (
              <button
                type="submit"
                className="vault-primary"
                disabled={busy || (entering && !hasValue)}
              >
                {submitText}
              </button>
            )}
            <button
              type="button"
              className="vault-secondary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await onRespond(false);
                  clearInput();
                  setPhase('declined');
                }, 'deliveryError')
              }
            >
              {t.deny}
            </button>
            {phase === 'retry' && summary && vault && !busy && (
              <button
                className="vault-link"
                type="button"
                onClick={() =>
                  void run(async () => {
                    await vault.revokeSecret(target(summary));
                    setSummary(null);
                    setAutoTrust(false);
                    setPhase('loading');
                    setLookupAttempt((count) => count + 1);
                  }, 'revokeError')
                }
              >
                {t.revokeSaved}
              </button>
            )}
            {phase === 'reuse' && summary && (
              <button
                type="button"
                className="vault-link"
                disabled={busy}
                onClick={() => {
                  setScope(summary.scope);
                  setAutoTrust(false);
                  setNotice(null);
                  setPhase('entry');
                }}
              >
                {t.change}
              </button>
            )}
            {phase === 'entry' && summary && (
              <button
                type="button"
                className="vault-link"
                disabled={busy}
                onClick={() => {
                  clearInput();
                  setAutoTrust(summary.autoTrustAllBots);
                  setNotice(null);
                  setPhase('reuse');
                }}
              >
                {t.keep}
              </button>
            )}
          </div>
          {(phase === 'lookupError' || notice === 'authorizeError' || notice === 'revokeError') && (
            <button
              type="button"
              className="vault-link"
              disabled={busy}
              onClick={() => {
                clearInput();
                setPhase('loading');
                setNotice(null);
                setLookupAttempt((i) => i + 1);
              }}
            >
              {t.retryLookup}
            </button>
          )}
        </form>
      )}
      {notice && (
        <p className="vault-error" role="alert">
          {t[notice]}
        </p>
      )}
      {!loading && phase !== 'direct' && !blocked && (
        <footer className="vault-footer">
          <LockKeyhole size={12} aria-hidden="true" />
          {security}
        </footer>
      )}
    </section>
  );
}
