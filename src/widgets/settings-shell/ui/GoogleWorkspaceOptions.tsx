import { useContext, useState } from 'react';
import { ConnectorBrowserContext } from '../../../shared/lib/connectorBrowser';
import { Button } from '../../../shared/ui';
import { SetupLink } from './ConnectorGuide';

export const googleWorkspaceServices = new Set([
  'gmail',
  'google-drive',
  'google-docs',
  'google-sheets',
  'google-calendar',
]);

export function GoogleSuperGuide({ zh, installed }: { zh: boolean; installed: boolean }) {
  const { prepare } = useContext(ConnectorBrowserContext);
  const [copied, setCopied] = useState<boolean>();
  const request = zh
    ? '请通过 Composio 仅连接 Google Super（googlesuper），提供授权链接或告知已有连接，暂不读取或修改数据。'
    : 'Use Composio to connect only Google Super (googlesuper). Provide the sign-in link or report an existing connection. Do not read or modify any data.';
  return (
    <div className="flex flex-col items-start gap-2 text-xs leading-relaxed text-text-300">
      <p>
        {zh
          ? '先登录 Composio，再在对话中连接 Google 账号。第三方 Composio 托管授权、处理请求并使用你的个人额度。'
          : 'Sign in to your personal Composio account, then ask in chat to connect Google Super. Review the Google account and permissions. Composio hosts the grant, processes requests and uses your personal quota.'}
      </p>
      <p>
        {zh
          ? '每次写入需确认。Google 请求的权限可能更广，请在授权页核对。'
          : 'Confirm each write. Review the permissions on Google, which may be broader.'}
      </p>
      <details>
        <summary className="cursor-pointer text-accent">
          {zh ? '查看 18 项允许的操作' : 'Review the 18 allowed actions'}
        </summary>
        <ul className="mt-1 space-y-1">
          <li>
            {zh
              ? '邮件 · 查邮件、读会话、查看、新建和发送草稿'
              : 'Gmail · Find mail, read threads, view, create and send drafts'}
          </li>
          <li>
            {zh
              ? '日历 · 查日程和忙闲、新建和修改日程'
              : 'Calendar · Find events, check availability, create and edit events'}
          </li>
          <li>
            {zh
              ? '云盘 · 查找和上传文件、新建文件夹'
              : 'Drive · Find and upload files, create folders'}
          </li>
          <li>{zh ? '文档 · 阅读、新建和编辑文档' : 'Docs · Read, create and edit documents'}</li>
          <li>
            {zh ? '表格 · 读取和修改选区、追加行' : 'Sheets · Read and edit ranges, append rows'}
          </li>
        </ul>
      </details>
      {installed && (
        <p>
          {zh
            ? '连接测试仅检查 Composio，Google 访问权限需在对话中核实。'
            : 'The test checks Composio only. Verify Google access in chat.'}
        </p>
      )}
      {installed && prepare && (
        <Button variant="secondary" size="sm" onClick={() => prepare(request)}>
          {zh ? '将 Google 授权请求填入对话' : 'Prepare Google connection request in chat'}
        </Button>
      )}
      {installed && !prepare && (
        <>
          <p className="select-text text-text-200">{request}</p>
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(request);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied
              ? zh
                ? '已复制，粘贴到对话中继续'
                : 'Copied. Paste into chat to continue'
              : zh
                ? '复制连接请求'
                : 'Copy connection request'}
          </Button>
          {copied === false && (
            <span role="alert">
              {zh ? '请手动复制上方文字。' : 'Copy the text above manually.'}
            </span>
          )}
        </>
      )}
      <SetupLink
        zh={zh}
        url="https://composio.dev/pricing/for-you"
        text={zh ? '查看个人额度与费用' : 'View personal limits and pricing'}
      />
    </div>
  );
}
