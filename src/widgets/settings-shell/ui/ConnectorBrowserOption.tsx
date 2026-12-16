import { useContext, useState } from 'react';
import { ConnectorBrowserContext, connectorWebsite } from '../../../shared/lib/connectorBrowser';
import { Button } from '../../../shared/ui';
import { SetupLink } from './ConnectorGuide';

export function ConnectorBrowserOption({
  id,
  zh,
  disabled,
}: {
  id: string;
  zh: boolean;
  disabled: boolean;
}) {
  const { open } = useContext(ConnectorBrowserContext);
  const [state, setState] = useState<'idle' | 'opening' | 'failed'>('idle');
  const url = connectorWebsite(id);
  if (!url) return null;
  return (
    <details className="text-xs leading-relaxed text-text-300">
      <summary className="cursor-pointer text-accent">
        {zh ? '连接暂不可用？使用网页版' : 'Having trouble connecting? Use the website'}
      </summary>
      <div className="mt-2 flex flex-col items-start gap-2">
        <p>
          {zh
            ? '各伙伴共用网页登录状态。请先核对账号。打开网页不会授权连接器。'
            : 'Partners share the built-in browser sign-in. Check the account. Opening the website grants no connector access.'}
        </p>
        {open && (
          <p>
            {zh
              ? '在工作台已有对话中请伙伴协助，可选“仅读取一次”或“允许读取和填写”。后者允许伙伴在当前页连续填写多个文本框，最长 3 分钟。填写可能覆盖原文，网站可能自动保存。提交需另行确认。'
              : 'In an existing Workbench chat, share the page text once or choose “Read and fill”. For up to 3 minutes, your partner can fill multiple text fields on this page and replace existing text. Drafts may auto-save. Submitting requires separate approval.'}
          </p>
        )}
        {open && (
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled || state === 'opening'}
            onClick={async () => {
              setState('opening');
              try {
                await open(id);
                setState('idle');
              } catch {
                setState('failed');
              }
            }}
          >
            {zh ? '在内置浏览器打开' : 'Open in built-in browser'}
          </Button>
        )}
        {!open || state === 'failed' ? (
          <p role="status">
            {zh
              ? '内置浏览器暂不可用。请稍后重试，或手动打开系统浏览器。'
              : 'The built-in browser is unavailable. Try again or use your system browser.'}
          </p>
        ) : null}
        <details open={!open || state === 'failed' ? true : undefined}>
          <summary className="cursor-pointer">
            {zh ? '网页打不开或无法登录？' : 'Page or sign-in unavailable?'}
          </summary>
          <SetupLink zh={zh} url={url} text={zh ? '在系统浏览器打开' : 'Open in system browser'} />
        </details>
      </div>
    </details>
  );
}
