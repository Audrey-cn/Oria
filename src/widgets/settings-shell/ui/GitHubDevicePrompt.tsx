import { useState } from 'react';
import { Button } from '../../../shared/ui';

export function GitHubDevicePrompt({
  code,
  zh,
  cancel,
  signal,
}: {
  code: string;
  zh: boolean;
  cancel: () => void;
  signal: AbortSignal;
}) {
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState('');
  async function open() {
    if (opening || signal.aborted) return;
    setOpening(true);
    setNotice('');
    try {
      try {
        await navigator.clipboard.writeText(code);
      } catch {
        setNotice(
          zh ? '无法自动复制，请手动输入上方短码。' : 'Copy failed. Enter the code above manually.'
        );
      }
      if (signal.aborted) return;
      const result = await window.electronAPI?.openExternalUrl?.('https://github.com/login/device');
      if (!result?.ok) throw new Error();
    } catch {
      setNotice(
        zh
          ? '请手动打开 https://github.com/login/device'
          : 'Open https://github.com/login/device manually.'
      );
    } finally {
      setOpening(false);
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-text-300">
        {zh
          ? '在 GitHub 输入下面的短码，核对应用和权限后确认。请勿分享短码。'
          : 'Enter this code on GitHub, then check the app and permissions. Do not share this code.'}
      </p>
      <code data-sensitive className="select-all font-mono text-xl tracking-widest text-text-100">
        {code}
      </code>
      <Button variant="primary" disabled={opening} onClick={() => void open()}>
        {zh ? '复制短码并打开 GitHub' : 'Copy code and open GitHub'}
      </Button>
      {notice && (
        <p role="status" className="select-text text-xs text-text-300">
          {notice}
        </p>
      )}
      <Button variant="ghost" onClick={cancel}>
        {zh ? '取消授权' : 'Cancel authorization'}
      </Button>
    </div>
  );
}
