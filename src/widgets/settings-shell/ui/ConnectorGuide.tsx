import { useEffect, useState } from 'react';
import { googleClient, integrations, oauthGuide } from '../model/connectorIntegrations';
import { Button } from '../../../shared/ui';

export function useWorkspaceClient(profile: string | null, active: boolean, revision: number) {
  const [attempt, retry] = useState(0);
  const [status, setStatus] = useState<'loading' | 'failed' | 'new' | 'saved' | 'partial'>(
    'loading'
  );
  useEffect(() => {
    const api = window.electronAPI?.oriaCore;
    if (!active) {
      setStatus('loading');
      return;
    }
    if (!api?.listEnvVars) {
      setStatus('new');
      return;
    }
    let live = true;
    setStatus('loading');
    void api.listEnvVars({ profile }).then(
      (data) => {
        if (!live) return;
        const count = googleClient.filter((key) => data[key]?.isSet).length;
        setStatus(count === 2 ? 'saved' : count ? 'partial' : 'new');
      },
      () => {
        if (live) setStatus('failed');
      }
    );
    return () => {
      live = false;
    };
  }, [profile, active, attempt, revision]);
  return { status, retry: () => retry((value) => value + 1) };
}

export function ConnectorGuide({
  id,
  keys,
  zh,
  workspace,
}: {
  id: string;
  keys: string[];
  zh: boolean;
  workspace: ReturnType<typeof useWorkspaceClient>;
}) {
  const guide = oauthGuide(keys);
  const info = integrations.get(id);
  if (!guide && !info) return null;
  const url = guide?.source ?? info?.source;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3 text-xs leading-relaxed text-text-300">
      {guide && (
        <>
          <p>{zh ? guide.zh : guide.en}</p>
          <p>
            {zh ? '在平台登记回调地址' : 'Register this redirect URI'}{' '}
            <code className="select-all break-all">http://127.0.0.1:27891/callback</code>
          </p>
        </>
      )}
      {guide?.google && workspace.status === 'loading' && (
        <p role="status">
          {zh ? '正在检查当前伙伴的应用配置…' : 'Checking the client for this profile…'}
        </p>
      )}
      {guide?.google && workspace.status === 'saved' && (
        <p>
          {zh
            ? '将复用当前伙伴已保存的应用凭据。更换应用请前往环境变量设置。'
            : 'Reusing this profile’s saved client. Change the client in environment settings.'}
        </p>
      )}
      {guide?.google && ['failed', 'partial'].includes(workspace.status) && (
        <div>
          <p role="alert">
            {workspace.status === 'failed'
              ? zh
                ? '无法确认已有配置。请重试，现有凭据会保留。'
                : 'Could not check the saved client. Retry to keep existing credentials.'
              : zh
                ? '已有配置不完整。请在环境变量设置中补齐客户端 ID 或密钥后重试。'
                : 'Complete the existing ID and secret in environment settings, then retry.'}
          </p>
          <Button size="sm" onClick={workspace.retry}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      )}
      {info?.packaged && (
        <p>
          {id === 'xiaohongshu'
            ? zh
              ? '完全在本地处理，不读取登录态。'
              : 'Local processing only. No account access.'
            : zh
              ? '使用 Oria 随附工具。测试仅检查工具能否加载，首次调用时才访问数据。'
              : 'Bundled tools. Tests check tool discovery only. Data access starts when you use a tool.'}
        </p>
      )}
      {info?.manualToken && (
        <p>
          {zh
            ? '令牌到期后，请在环境变量设置中更新，再重新连接。'
            : 'Update expired tokens in environment settings and reconnect.'}
        </p>
      )}
      {url && (
        <button
          type="button"
          className="self-start text-accent underline"
          onClick={() => {
            const api = window.electronAPI;
            if (api?.openExternalUrl) void api.openExternalUrl(url);
            else window.open(url, '_blank', 'noopener,noreferrer');
          }}
        >
          {zh ? '查看平台文档' : 'Platform documentation'}
        </button>
      )}
    </div>
  );
}
