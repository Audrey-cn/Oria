import { useEffect, useRef, useState } from 'react';
import { fieldNames, googleClient, integrations, oauthGuide } from '../model/connectorIntegrations';
import { workspaceCallback, workspaceDraft } from '../model/connectorSetup';
import { Button } from '../../../shared/ui';

// Keep presence flags only. Bind each answer to its profile, route and request.
export function useConnectorCredentials(profile: string | null, keys: string[], revision: number) {
  const [attempt, retry] = useState(0);
  const signature = keys.join(',');
  const request = JSON.stringify([profile, signature, revision, attempt]);
  const [result, setResult] = useState<{ request: string; saved: string[] | null }>();
  const api = window.electronAPI?.oriaCore;
  const active = !!signature && !!api?.listEnvVars;
  useEffect(() => {
    if (!active) {
      setResult(undefined);
      return;
    }
    let live = true;
    void api.listEnvVars({ profile }).then(
      (data) => {
        if (live)
          setResult({ request, saved: signature.split(',').filter((key) => data[key]?.isSet) });
      },
      () => {
        if (live) setResult({ request, saved: null });
      }
    );
    return () => {
      live = false;
    };
  }, [active, api, profile, signature, request]);
  const saved = !active ? [] : result?.request === request ? result.saved : undefined;
  const partial = !!saved?.length && saved.length < keys.length;
  return {
    saved: saved ?? [],
    loading: saved === undefined,
    failed: saved === null,
    partial,
    blocked: !saved,
    retry: () => retry((value) => value + 1),
  };
}

const googleSetupUrl =
  'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true';

export function SetupLink({ url, text, zh }: { url: string; text: string; zh: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        className="self-start text-accent underline"
        onClick={async () => {
          const api = window.electronAPI;
          try {
            if (api?.openExternalUrl) setFailed(!(await api.openExternalUrl(url)).ok);
            else window.open(url, '_blank', 'noopener,noreferrer');
          } catch {
            setFailed(true);
          }
        }}
      >
        {text}
      </button>
      {failed && (
        <span role="alert" className="block select-text break-all">
          {zh
            ? '无法打开网页，请复制网址到浏览器。'
            : 'Could not open the page. Copy the address to your browser.'}{' '}
          {url}
        </span>
      )}
    </>
  );
}

export function WorkspaceImport({
  zh,
  disabled,
  onDraft,
}: {
  zh: boolean;
  disabled: boolean;
  onDraft: (draft: Map<string, string>) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState(false);
  const [reading, setReading] = useState(false);
  const [imported, setImported] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2">
      <input
        hidden
        type="file"
        accept=".json,application/json"
        ref={fileInput}
        aria-label={zh ? 'Google 应用配置文件' : 'Google client file'}
        disabled={disabled}
        onChange={async (event) => {
          const input = event.currentTarget;
          const file = input.files?.[0];
          input.value = '';
          if (!file) return;
          setReading(true);
          try {
            if (file.size > 64 * 1024) throw new Error('Oversized file');
            const draft = workspaceDraft(await file.text());
            if (fileInput.current !== input || input.disabled || !input.isConnected) return;
            onDraft(draft);
            setError(false);
            setImported(true);
          } catch {
            setError(true);
          } finally {
            setReading(false);
          }
        }}
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled || reading}
        onClick={() => fileInput.current?.click()}
      >
        {zh ? '导入 Google 应用配置文件' : 'Import Google client JSON'}
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-text-300">
          {zh
            ? '请选择 Google 桌面应用 JSON，或含正确回调地址的 Web 应用 JSON。原有内容已保留。'
            : 'Choose a Google desktop client JSON or a web client with the required redirect URI. Your draft was kept.'}
        </p>
      ) : imported ? (
        <p role="status" className="text-xs text-text-300">
          {zh ? '已填入草稿。确认连接后才会保存。' : 'Draft filled. Saved only when you connect.'}
        </p>
      ) : null}
    </div>
  );
}

export function ConnectorGuide({
  id,
  keys,
  zh,
  credentials,
}: {
  id: string;
  keys: string[];
  zh: boolean;
  credentials: ReturnType<typeof useConnectorCredentials>;
}) {
  const guide = oauthGuide(keys);
  const info = integrations.get(id);
  const { saved, loading, failed, partial, retry } = credentials;
  const [copied, setCopied] = useState<boolean>();
  const callback = guide?.callback ?? workspaceCallback;
  if (loading)
    return (
      <p role="status" className="text-xs text-text-300">
        {zh ? '正在检查当前伙伴的配置…' : 'Checking this profile’s settings…'}
      </p>
    );
  if (failed)
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-sm text-text-300">
          {zh
            ? '无法确认已有配置。请重试，现有凭据会保留。'
            : 'Could not check the saved client or credentials. Retry to keep existing settings.'}
        </p>
        <Button size="sm" onClick={retry}>
          {zh ? '重试' : 'Retry'}
        </Button>
      </div>
    );
  if (guide?.google && googleClient.every((k) => saved.includes(k)))
    return (
      <p className="text-sm text-text-300">
        {zh
          ? '将使用当前伙伴已保存的 Google 应用，只为这项服务申请只读权限。'
          : 'Reusing this profile’s saved Google client. Only this service will request read access.'}
      </p>
    );
  if (!guide && !info && !saved.length) return null;
  const url = guide?.source ?? info?.source;
  const callbackRow = (
    <div className="flex flex-wrap items-center gap-2">
      <span>{zh ? '登记回调地址' : 'Register redirect URI'}</span>
      <code className="select-all break-all">{callback}</code>
      <button
        type="button"
        className="text-accent"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(callback);
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied
          ? zh
            ? '已复制'
            : 'Copied'
          : copied === false
            ? zh
              ? '复制失败，请手动选择地址'
              : 'Copy failed. Select the address manually.'
            : zh
              ? '复制'
              : 'Copy'}
      </button>
    </div>
  );
  return (
    <div className="flex flex-col gap-2 text-xs leading-relaxed text-text-300">
      {guide && !partial && (
        <>
          <p>{zh ? guide.zh : guide.en}</p>
          {guide.google ? (
            <>
              <SetupLink
                url={googleSetupUrl}
                zh={zh}
                text={zh ? '打开 Google 个人快速设置' : 'Open Google personal setup'}
              />
              <details>
                <summary className="cursor-pointer text-accent">
                  {zh ? '还没有配置文件？查看创建步骤' : 'Need a client file? Show setup steps'}
                </summary>
                <div className="mt-2 flex flex-col gap-2">
                  <p>
                    {zh
                      ? '个人账号可选择桌面应用，允许 AI 代理使用，下载 JSON 后在此导入。无需登记回调地址。'
                      : 'For a personal account, choose Desktop app, allow AI agent access and import the downloaded JSON. No redirect URI setup is needed.'}
                  </p>
                  <details>
                    <summary className="cursor-pointer">
                      {zh ? '已有 Web 应用？' : 'Already have a web app?'}
                    </summary>
                    {callbackRow}
                  </details>
                  <SetupLink
                    url={guide.source}
                    zh={zh}
                    text={zh ? '查看平台文档' : 'Platform documentation'}
                  />
                </div>
              </details>
            </>
          ) : (
            callbackRow
          )}
        </>
      )}
      {!!saved.length && (
        <p>
          {zh ? '连接时使用当前伙伴已保存的配置' : 'Use saved settings for this profile'} ·{' '}
          {saved.map((k) => (zh ? (fieldNames.get(k) ?? k) : k)).join(' / ')}
        </p>
      )}
      {partial && (
        <p>
          {zh
            ? '只需补齐同一应用或账号的缺失项。'
            : 'Complete the missing fields for the same app or account.'}
        </p>
      )}
      {info?.packaged && (
        <p>
          {id === 'xiaohongshu'
            ? zh
              ? '完全在本地处理，不读取登录态。'
              : 'Local processing only. No account access.'
            : zh
              ? '测试仅检查本机工具加载。首次调用时才访问数据。'
              : 'Tests check local tool discovery. Data access starts when you use a tool.'}
        </p>
      )}
      {info?.manualToken && (
        <p>
          {zh
            ? '令牌到期后，请在环境变量设置中更新，再重新连接。'
            : 'Update expired tokens in environment settings and reconnect.'}
        </p>
      )}
      {id === 'asana' && guide && (
        <SetupLink
          url="https://app.asana.com/0/my-apps"
          zh={zh}
          text={zh ? '打开 Asana 开发者控制台' : 'Open Asana developer console'}
        />
      )}
      {id === 'reddit' && (
        <p>
          {zh
            ? '请填获批应用的联系用户名。已有只读令牌时，请向应用所有者确认该用户名。'
            : 'Use the approved app owner’s contact username. Confirm it with the owner if they gave you the read token.'}
        </p>
      )}
      {url && !guide?.google && (
        <SetupLink url={url} zh={zh} text={zh ? '查看平台文档' : 'Platform documentation'} />
      )}
    </div>
  );
}
