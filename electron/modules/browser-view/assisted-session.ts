import { randomUUID } from 'node:crypto';
import electron, { type BrowserWindow, type WebContents } from 'electron';
import { isConnectorWebsite } from '../../shared/connector-websites';
import type {
  BrowserAssistanceRequest,
  BrowserAssistanceTarget,
} from '../../shared/browser-assistance';
import { isSensitivePreviewUrl } from './preview-read';
import {
  AssistedInspectionError,
  clearAssistedDocument,
  commitAssistedChange,
  inspectAssistedDocument,
  prepareAssistedChange,
} from './assisted-document';

type Page = {
  owner: WebContents;
  parent: BrowserWindow;
  contents: WebContents;
  generation: number;
  identity: string;
  current: () => boolean;
};
type Grant = {
  identity: string;
  requestId: string;
  session: string;
  scope: string;
  url: string;
  generation: number;
  ticket: string;
  deadline: number;
  expires: ReturnType<typeof setTimeout>;
};
type Pending = {
  request: BrowserAssistanceRequest;
  contents: WebContents;
  abort: AbortController;
};

const draftMinutes = 3;
const grants = new WeakMap<WebContents, Grant>();
const prompts = new WeakMap<WebContents, Pending>();
// Replayed gateway events (even in another window hosting the same chat)
// must not re-open the native prompt or issue a second change.
const used = new Map<string, number>();
type Failure = AssistedInspectionError['reason'] | 'not_approved' | 'inactive' | 'uncertain';
const result = (reason: Failure, error: string) =>
  JSON.stringify({ success: false, reason, error });
const denied = result(
  'not_approved',
  'No approval for this action. Stop. Do not retry or change routes.'
);
const stale = result(
  'inactive',
  'Page or approval unavailable. Stop and ask the user to continue manually.'
);
const uncertain = result(
  'uncertain',
  'The page may have changed. Verify the result with the user. Never repeat the action automatically.'
);

function forget(contents: WebContents) {
  const grant = grants.get(contents);
  if (grant) clearTimeout(grant.expires);
  grants.delete(contents);
}

export function revokePage(owner: WebContents, contents: WebContents) {
  const pending = prompts.get(owner);
  if (pending?.contents === contents) pending.abort.abort();
  if (grants.has(contents)) {
    forget(contents);
    if (!contents.isDestroyed()) void clearAssistedDocument(contents).catch(() => {});
  }
}

export function cancelPageRequest(
  owner: WebContents,
  target: BrowserAssistanceTarget,
  contents?: WebContents
) {
  const grant = contents && grants.get(contents);
  if (
    contents &&
    grant &&
    grant.session === target.sessionId &&
    grant.scope === target.scopeId &&
    grant.requestId === target.requestId
  ) {
    revokePage(owner, contents);
    return;
  }
  const pending = prompts.get(owner);
  if (
    pending &&
    pending.request.requestId === target.requestId &&
    pending.request.scopeId === target.scopeId &&
    pending.request.sessionId === target.sessionId
  ) {
    pending.abort.abort();
  }
}

function allowedPage(url: URL) {
  return (
    url.protocol === 'https:' &&
    !url.port &&
    isConnectorWebsite(url.href) &&
    !isSensitivePreviewUrl(url.href)
  );
}

// Only the trusted desktop dialog can opt into filling. Neither the model
// nor the page can request an approval level, renew a grant or approve submit.
async function ask(page: Page, pending: Pending, url: URL, details?: string) {
  const zh = electron.app.getLocale().toLowerCase().startsWith('zh');
  const submit = pending.request.operation.action === 'submit_form';
  const gmail = url.origin === 'https://mail.google.com';
  const verb =
    gmail && submit
      ? zh
        ? '发送前核对 Gmail 草稿'
        : 'Review Gmail draft before sending'
      : submit
        ? zh
          ? '确认提交一次'
          : 'Submit once'
        : zh
          ? '允许当前伙伴协助此页？'
          : 'Allow this partner to help on this page?';
  const explanation = gmail
    ? submit
      ? zh
        ? '请核对以下三个字段。Oria 不会发送邮件。如需发送，请回到 Gmail 检查发件账号、所有收件人和附件，再手动发送。'
        : 'Review these three fields. Oria will not send mail. Check the sender, all recipients and attachments in Gmail before sending manually.'
      : zh
        ? `伙伴只会获得写信页的字段名称。允许填写后，伙伴可在 ${draftMinutes} 分钟内填写收件人、主题、正文，可能覆盖原文。Gmail 会自动保存。切换或关闭标签页即可结束授权。发送由你在 Gmail 手动完成。`
        : `Only compose field labels are shared. Read and fill lets this partner fill or replace the recipient, subject and body for ${draftMinutes} minutes. Gmail may auto-save. Switch or close the tab to end access. Only you can send in Gmail.`
    : submit
      ? zh
        ? '提交可能立即发送消息或更改数据。请核对当前账号、对象和完整内容。'
        : 'Submitting may send a message or change data immediately. Check the account, destination and full contents.'
      : zh
        ? `仅读取一次会将本页文字交给当前对话，可能包括屏幕外的内容。\n\n允许读取和填写后，伙伴可在 ${draftMinutes} 分钟内反复读取本页、连续填写或覆盖文字。网站可能自动保存。发送或提交前会再次确认。切换或关闭标签页即可结束授权。`
        : `Read once shares page text with this chat, including text below the fold.\n\nRead and fill lets this partner read this page and fill or replace text for ${draftMinutes} minutes. The site may auto-save. Sending or submitting requires another confirmation. Switch or close the tab to end access.`;
  // Never place page-controlled text in the dialog title or buttons.
  if (
    submit &&
    (!details || details.length > 3200 || /[\u202a-\u202e\u2066-\u2069]/u.test(details))
  )
    return 0;
  const cancel = zh ? '取消' : 'Cancel';
  const answer = await electron.dialog.showMessageBox(page.parent, {
    type: submit ? 'warning' : 'question',
    title: zh ? 'Oria · 内置浏览器' : 'Oria · Built-in browser',
    message: verb + ' · ' + url.hostname,
    detail: [explanation, details].filter(Boolean).join('\n\n'),
    buttons: submit
      ? [cancel, gmail ? (zh ? '返回 Gmail' : 'Back to Gmail') : verb]
      : [cancel, zh ? '仅读取一次' : 'Read once', zh ? '允许读取和填写' : 'Read and fill'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal: pending.abort.signal,
  });
  return pending.abort.signal.aborted ? 0 : answer.response;
}

export async function assistPage(page: Page, request: BrowserAssistanceRequest): Promise<string> {
  const { owner, contents, generation } = page;
  const { sessionId, scopeId, operation, requestId } = request;
  const prefix = `oria-core-preview:${sessionId}:`;
  if (
    !scopeId.startsWith(prefix) ||
    scopeId.length === prefix.length ||
    sessionId === 'connector-site' ||
    prompts.has(owner) ||
    !page.current()
  )
    return stale;
  const url = new URL(contents.getURL());
  if (!allowedPage(url) || new URL(request.expectedUrl).href !== url.href) return stale;

  const key = JSON.stringify([sessionId, requestId]);
  const now = Date.now();
  for (const [id, expiry] of used) {
    if (expiry > now) break;
    used.delete(id);
  }
  if (used.has(key) || used.size >= 4096) return stale;
  used.set(key, now + 10 * 60_000);
  const pending = { request, contents, abort: new AbortController() };
  prompts.set(owner, pending);
  const timer = setTimeout(() => pending.abort.abort(), 75_000);
  let grant = grants.get(contents);
  const valid = () =>
    !pending.abort.signal.aborted &&
    page.current() &&
    contents.getURL() === url.href &&
    (!grant || (grants.get(contents) === grant && Date.now() < grant.deadline));
  let dispatched = false;
  let retain = false;
  try {
    if (
      grant &&
      (grant.identity !== page.identity ||
        grant.session !== sessionId ||
        grant.scope !== scopeId ||
        grant.url !== url.href ||
        grant.generation !== generation ||
        !valid())
    )
      return stale;
    if (operation.action === 'inspect_page') {
      if (!grant) {
        const answer = await ask(page, pending, url);
        if (!valid()) return stale;
        if (answer === 1) {
          const snapshot = await inspectAssistedDocument(contents, url.href);
          return valid() ? JSON.stringify({ ...snapshot, controls: [], success: true }) : stale;
        }
        if (answer !== 2) return denied;
        const duration = draftMinutes * 60_000;
        grant = {
          identity: page.identity,
          requestId,
          session: sessionId,
          scope: scopeId,
          url: url.href,
          generation,
          ticket: '',
          deadline: Date.now() + duration,
          expires: setTimeout(() => revokePage(owner, contents), duration),
        };
        grants.set(contents, grant);
      }
      // A fresh read rotates the refs but never extends the original deadline.
      const ticket = randomUUID();
      const snapshot = await inspectAssistedDocument(contents, url.href, {
        ticket,
        deadline: grant.deadline,
        previousTicket: grant.ticket || undefined,
      });
      if (!valid()) return stale;
      grant.ticket = ticket;
      grant.requestId = requestId;
      retain = true;
      return JSON.stringify({ ...snapshot, success: true });
    }
    if (!grant || !operation.ref.startsWith(grant.ticket + '.')) return stale;
    const change = await prepareAssistedChange(
      contents,
      url.href,
      operation.action,
      operation.ref,
      operation.action === 'fill_draft' ? operation.text : undefined
    );
    if (!valid()) return stale;
    if (operation.action === 'submit_form') {
      const gmail = url.origin === 'https://mail.google.com';
      if (gmail !== (change.reviewOnly === true)) return stale;
      if ((await ask(page, pending, url, change.label + '\n' + change.detail)) !== 1) return denied;
      if (!valid()) return stale;
      if (gmail) {
        // Validate the same fields after the dialog, without ever entering the
        // commit path. Only a person in Gmail can send the draft.
        const checked = await prepareAssistedChange(
          contents,
          url.href,
          operation.action,
          operation.ref
        );
        if (!valid() || !checked.reviewOnly || checked.detail !== change.detail) return stale;
        return JSON.stringify({
          success: true,
          action: operation.action,
          status: 'reviewed',
          deliveryConfirmed: false,
        });
      }
    }
    dispatched = true;
    await commitAssistedChange(contents, url.href, change.nonce);
    if (!valid()) return uncertain;
    grant.requestId = requestId;
    retain = operation.action === 'fill_draft';
    // A DOM action is not proof that a remote service saved or delivered anything.
    return JSON.stringify({
      success: true,
      action: operation.action,
      status: 'dispatched',
      deliveryConfirmed: false,
    });
  } catch (error) {
    if (operation.action === 'inspect_page' && error instanceof AssistedInspectionError && valid())
      return result(error.reason, 'Page could not be read after approval. Stop. Do not retry.');
    return dispatched ? uncertain : stale;
  } finally {
    clearTimeout(timer);
    if (!retain) {
      forget(contents);
      if (!contents.isDestroyed()) void clearAssistedDocument(contents).catch(() => {});
    }
    prompts.delete(owner);
  }
}
