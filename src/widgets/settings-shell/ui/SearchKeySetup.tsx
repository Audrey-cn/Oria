import { useCallback, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Button } from '../../../shared/ui';
import { missingSearchKeys, type SearchConfig } from '../model/searchCredentials';

type Props = {
  config: SearchConfig;
  profile: string | null;
  disabled: boolean;
  zh: boolean;
  onSave: (write: () => Promise<{ ok: boolean } | null>) => void;
};

export function SearchKeySetup({ config, profile, disabled, zh, onSave }: Props) {
  const [key, setKey] = useState('');
  const [filled, setFilled] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement | null>(null);
  const bindInput = useCallback((node: HTMLInputElement | null) => {
    if (input.current) input.current.value = '';
    input.current = node;
    if (node) setFilled(false);
  }, []);
  const api = window.electronAPI?.oriaCore;
  const options = missingSearchKeys(config);
  const current = options.find((option) => option.key === key);
  const edit = (next: string) => {
    setKey(next);
    setFilled(false);
    setError('');
    setNotice('');
  };

  if (!api?.setEnvVar || !api.getToolsetConfig || (!options.length && !notice)) return null;

  function submit() {
    const editor = input.current;
    if (disabled || !api || !current || !editor?.value.trim()) return;
    setError('');
    onSave(async () => {
      try {
        // Recheck the target profile immediately before writing. Another window may have saved
        // a key or removed the provider while the user was getting a key from its dashboard.
        const latest = await api.getToolsetConfig({ name: config.name, profile });
        if (editor !== input.current) return null;
        if (!missingSearchKeys(latest).some((option) => option.key === key)) {
          edit('');
          setNotice(
            zh
              ? '配置已更改，已保留现有设置。'
              : 'Settings changed. Existing credentials were kept.'
          );
          return { ok: true };
        }
        const value = editor.value.trim();
        if (!value) return null;
        const result = await api.setEnvVar({ profile, key, value });
        if (!result.ok) throw new Error();
        edit('');
        setNotice(
          zh
            ? `${current.name} 密钥已保存，尚未验证连接。`
            : `${current.name} key saved. Connection untested.`
        );
        return result;
      } catch {
        // Never forward a rejected IPC payload to the UI.
        setError(
          zh ? '密钥保存失败，请刷新后重试。' : 'Could not save the key. Refresh and try again.'
        );
        return null;
      }
    });
  }

  return (
    <div className="space-y-2 border-t border-border-subtle pt-3">
      {notice && <p role="status">{notice}</p>}
      {current ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-text-100">
              {current.name} {zh ? 'API 密钥' : 'API key'}
            </span>
            <a
              className="inline-flex items-center gap-1 text-xs text-accent"
              href={current.dashboard}
              rel="noopener noreferrer"
              target="_blank"
              onClick={(event) => {
                const open = window.electronAPI?.openExternalUrl;
                if (!open) return;
                event.preventDefault();
                const fail = () =>
                  setError(zh ? '无法打开服务商页面。' : 'Could not open the provider dashboard.');
                void open(current.dashboard).then((result) => {
                  if (!result.ok) fail();
                }, fail);
              }}
            >
              {zh ? '获取密钥' : 'Get a key'} <ArrowUpRight size={13} aria-hidden />
            </a>
          </div>
          <input
            ref={bindInput}
            type="password"
            data-sensitive
            autoComplete="off"
            spellCheck={false}
            aria-label={`${current.name} ${zh ? 'API 密钥' : 'API key'}`}
            placeholder={zh ? '粘贴 API 密钥' : 'Paste your API key'}
            className="h-9 w-full rounded-md border border-border bg-control px-3 text-sm text-text-primary shadow-control focus:outline-none focus:ring-1 focus:ring-accent/15"
            disabled={disabled}
            onChange={(event) => setFilled(Boolean(event.target.value.trim()))}
          />
          <p className="text-xs">
            {zh ? '仅保存到当前配置。' : 'Saved to this profile only.'}
            {config.name === 'web'
              ? zh
                ? '自动选择的搜索服务可能随之改变。'
                : ' Automatic provider selection may change.'
              : zh
                ? 'X 搜索会优先使用此密钥，可能产生 API 费用。'
                : ' X search will prefer this key over sign-in. API charges may apply.'}
          </p>
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => edit('')} disabled={disabled}>
              {zh ? '取消' : 'Cancel'}
            </Button>
            <Button size="sm" onClick={submit} disabled={!filled || disabled}>
              {zh ? '保存密钥' : 'Save key'}
            </Button>
          </div>
        </>
      ) : options.length ? (
        <>
          <p className="font-medium text-text-100">{zh ? '添加 API 密钥' : 'Add an API key'}</p>
          <div className="flex flex-wrap gap-1.5">
            {options.map((option) => (
              <Button
                key={option.key}
                size="sm"
                variant="secondary"
                disabled={disabled}
                onClick={() => edit(option.key)}
              >
                {option.name}
                {option.optional && (zh ? '（可选）' : ' (optional)')}
              </Button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
