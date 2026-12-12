import { useEffect, useState } from 'react';
import { formatBotUserError } from '../model/botErrorFormatting';

/** Inspect the selected profile on expansion. ENV only shows passthrough names. */
export function BotRuntimeSummary({ profile, zh }: { profile: string | null; zh: boolean }) {
  const api = window.electronAPI?.oriaCoreRuntime ?? window.electronAPI?.oriaCore;
  const [rows, setRows] = useState<Array<[string, string]>>([]);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    const read = async () => {
      const inherited = zh ? '跟随运行时默认值' : 'Runtime default';
      const [workspace, advanced] = await Promise.all([
        api?.getWorkspaceConfig?.({ profile }),
        api?.getAdvancedConfig?.({ profile }),
      ]);
      const result: Array<[string, string]> = [];
      if (workspace?.values) {
        result.push(
          [zh ? '工作目录' : 'Working directory', workspace.values.terminalCwd ?? inherited],
          [
            zh ? '传递的环境变量' : 'Environment passthrough',
            workspace.values.envPassthrough?.join(', ') ?? inherited,
          ]
        );
      }
      if (advanced?.values)
        result.push(
          [zh ? '最大轮数' : 'Maximum turns', String(advanced.values.agentMaxTurns ?? inherited)],
          [
            zh ? '最大重试次数' : 'Maximum API retries',
            String(advanced.values.agentApiMaxRetries ?? inherited),
          ]
        );
      if (current) setRows(result);
    };
    setError('');
    void read().catch((cause) => {
      if (current) setError(formatBotUserError(cause, zh ? 'zh' : 'en'));
    });
    return () => {
      current = false;
    };
  }, [api, profile, retry, zh]);
  return (
    <>
      {rows.length > 0 && (
        <dl>
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value || (zh ? '无' : 'None')}</dd>
            </div>
          ))}
        </dl>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            {zh ? '重试' : 'Retry'}
          </button>
        </p>
      )}
    </>
  );
}
