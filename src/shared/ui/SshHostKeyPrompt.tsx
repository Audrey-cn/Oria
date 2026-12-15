import { useId } from 'react';

export interface SshHostKeyPromptInfo {
  host: string;
  port: number;
  hostKeyAlias?: string;
  keyType: string;
  fingerprint: string;
  keys: ReadonlyArray<{ keyType: string; fingerprint: string }>;
}

interface SshHostKeyPromptProps {
  zh: boolean;
  hostKey: SshHostKeyPromptInfo;
  busy?: boolean;
  /** Set when the last "trust" attempt was refused (key changed in between, unreadable...). */
  failed?: boolean;
  onTrust: () => void;
  onCancel: () => void;
}

const buttonClass =
  'inline-flex min-h-8 items-center justify-center rounded-md px-3 text-xs disabled:opacity-50';

/**
 * Explicit first-connection confirmation. Trusting is the only way a fingerprint reaches the
 * Oria known_hosts file, so the primary action says exactly that.
 */
export function SshHostKeyPrompt({
  zh,
  hostKey,
  busy = false,
  failed = false,
  onTrust,
  onCancel,
}: SshHostKeyPromptProps) {
  const titleId = useId();
  const address = hostKey.port === 22 ? hostKey.host : `${hostKey.host}:${hostKey.port}`;
  const keys = hostKey.keys.length ? hostKey.keys : [hostKey];
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      data-ssh-host-key-prompt
      className="mt-2 flex flex-col gap-2 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5"
    >
      <p id={titleId} className="text-xs font-medium text-text-100">
        {zh ? `首次连接 ${address}，请确认主机指纹` : `First connection to ${address}: confirm its fingerprint`}
      </p>
      <p className="text-xs text-text-300">
        {zh
          ? '请与主机管理员或服务器控制台显示的指纹核对。只有一致时才信任，信任后 Oria 会记住并在每次连接时校验。'
          : 'Compare it with the fingerprint shown by the host administrator or server console. Trust only if they match; Oria remembers it and verifies it on every connection.'}
      </p>
      <ul className="flex flex-col gap-1">
        {keys.map((key) => (
          <li key={`${key.keyType}:${key.fingerprint}`} className="flex flex-col text-xs">
            <span className="text-text-400">{key.keyType}</span>
            <code className="break-all font-mono text-text-100 select-text">{key.fingerprint}</code>
          </li>
        ))}
      </ul>
      {failed && (
        <p role="alert" className="text-xs text-danger">
          {zh
            ? '未能信任该主机：指纹在确认期间发生了变化或无法读取。请重新测试连接。'
            : 'Could not trust this host: the fingerprint changed or could not be read. Test the connection again.'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={`${buttonClass} bg-accent text-accent-fg hover:bg-accent-hover`}
          disabled={busy}
          onClick={onTrust}
        >
          {busy ? (zh ? '正在信任…' : 'Trusting…') : zh ? '信任此主机' : 'Trust this host'}
        </button>
        <button
          type="button"
          className={`${buttonClass} border border-border text-text-300 hover:bg-control-hover`}
          disabled={busy}
          onClick={onCancel}
        >
          {zh ? '取消' : 'Cancel'}
        </button>
      </div>
    </div>
  );
}
