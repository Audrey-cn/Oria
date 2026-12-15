import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import { GMAIL_COMPOSE } from './gmail-compose';
import { isSensitivePreviewUrl, PREVIEW_DOCUMENT_GUARD } from './preview-read';

const ASSISTED_WORLD = 1003;
const DENIED = 'Browser assistance unavailable. Complete this action manually.';

// Only closed, data-free categories may cross the isolated-world boundary on
// failure. Never include site text, field names or an exception from the page.
export class AssistedInspectionError extends Error {
  constructor(
    readonly reason:
      | 'embedded_content'
      | 'page_protected'
      | 'read_unavailable'
      | 'gmail_composer'
      | 'gmail_recipient'
      | 'gmail_subject'
      | 'gmail_body'
      | 'gmail_attachment'
      | 'gmail_editor'
  ) {
    super(DENIED);
  }
}

interface Inspection {
  title: string;
  text: string;
  controls: Array<{ ref: string; kind: 'field' | 'submit'; label: string }>;
}

interface Review {
  label: string;
  detail: string;
  nonce: string;
  reviewOnly?: boolean;
}

type Request =
  | { op: 'inspect'; ticket?: string; previousTicket?: string; deadline?: number }
  | {
      op: 'prepare';
      action: 'fill_draft' | 'submit_form';
      ref: string;
      text?: string;
      nonce: string;
    }
  | { op: 'commit'; nonce: string }
  | { op: 'clear' };

// Keep DOM references and review state in an isolated world, never in page
// attributes. Each operation runs synchronously, including the final recheck.
// Only the last line supplies data, as JSON. The script has no bundle closures.
const script = String.raw`((url, request) => {
  const key = Symbol.for('oria.assisted.document');
  const state = globalThis[key];
  const pending = state?.pending;
  if (request.op === 'prepare' && state) state.pending = null;
  else delete globalThis[key]; // consume before any check or side effect
  if (request.op === 'clear') return true;
  const inactive = request.op === 'inspect' ? 'inactive' : null;
  if (location.href !== url || !document.body || window !== window.top) return inactive;
  if (request.op !== 'inspect' || request.previousTicket) {
    if (state?.document !== document || state.body !== document.body || state.url !== url ||
        state.title !== document.title || Date.now() >= state.deadline ||
        (request.previousTicket && request.previousTicket !== state.ticket)) return inactive;
  }
  if (request.op === 'commit' && (!pending || pending.nonce !== request.nonce)) return null;

  // Gmail never falls through to arbitrary text extraction or native POST.
  if (location.origin === 'https://mail.google.com') {
    ${GMAIL_COMPOSE}
  }
  // Reject embedded documents before examining any frame or collecting text.
  if (document.querySelector('frame, iframe, object, embed'))
    return request.op === 'inspect' ? 'embedded_content' : null;
  const title = document.title;
  ${PREVIEW_DOCUMENT_GUARD}
  const unsafe = s => credential.test(s) || sensitive.test(s) || login.test(s) ||
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]|\b(?:token|pin|secret|cardholder|iban|routing number|bank account)\b|(?:\d[ -]?){13,19}|银行卡|安全码/i.test(s);
  if (unsafe(title) || login.test(body)) return null;
  const critical = /delete|remove|destroy|revoke|reset|withdraw|transfer|purchase|order|checkout|billing|subscribe|grant|consent|permission|支付|删除|转账|购买|下单|订阅|权限/i;
  const visibility = { opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true };
  function available(el) {
    if (!el.isConnected || el.ownerDocument !== document || el.matches(':disabled, [readonly], [is]') ||
        el.closest('[hidden], [inert], [aria-hidden=true i], [aria-disabled=true i], [aria-readonly=true i]') ||
        !el.checkVisibility(visibility)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.left < 0 || r.top < 0 ||
        r.right > innerWidth || r.bottom > innerHeight) return false;
    return [[.5,.5], [.2,.2], [.2,.8], [.8,.2], [.8,.8]].every(([x,y]) =>
      el.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)));
  }

  // Even a wrapping <label> can contain a draft. Never use its full textContent.
  function readable(root, limit, skipForms) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let text = '';
    for (let n = walker.nextNode(); n && text.length < limit; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!n.data.trim() || el.isContentEditable ||
          el.closest('input, textarea, select, output, [contenteditable], [role=textbox], [hidden], [inert], [aria-hidden=true i], script, style, template') ||
          (skipForms && el.closest('form')) || !el.checkVisibility(visibility)) continue;
      text += (text ? '\n' : '') + n.data.trim().slice(0, limit - text.length);
    }
    return text.slice(0, limit);
  }

  function field(el) {
    if (!available(el) || el.parentElement?.isContentEditable || el.labels?.length > 1 ||
        getComputedStyle(el).webkitTextSecurity !== 'none') return null;
    const native = el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement && el.type === 'text' && !el.list);
    if (!native && !(el instanceof HTMLDivElement && el.isContentEditable &&
        /^(true|plaintext-only|)$/i.test(el.getAttribute('contenteditable')) &&
        (!el.childElementCount || el.innerHTML === '<br>'))) return null;
    const labelledBy = el.getAttribute('aria-labelledby');
    const source = labelledBy && document.getElementById(labelledBy);
    if (labelledBy && (!source || !source.checkVisibility(visibility))) return null;
    const label = (source ? readable(source, 101, false) :
      el.labels?.length === 1 && readable(el.labels[0], 101, false) ||
      el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim();
    const name = el.getAttribute('name') || '';
    const hint = [label, name, el.id, el.getAttribute('autocomplete'), el.title,
      el.getAttribute('aria-label'), el.getAttribute('placeholder')].join(' ');
    if (!/[\p{L}]/u.test(label) || label.length > 100 || /[\n\t]/.test(label) ||
        unsafe(hint) || critical.test(hint) || /(?:password|token|secret|pin|card|captcha|auth|payment|passcode)/i.test(name)) return null;
    const value = native ? el.value : el.textContent;
    if (value.length > 2000 || unsafe(value)) return null;
    return { el, label, name, value, native };
  }

  function submission(el) {
    if (!(el instanceof HTMLButtonElement) || el.type !== 'submit' || !available(el) ||
        el.matches('[formaction],[formmethod],[formtarget],[formenctype],[formnovalidate],[form],[command],[popovertarget]') ||
        el.hasAttribute('name') || el.childElementCount || el.hasAttribute('aria-labelledby')) return null;
    const label = el.innerText.trim();
    const form = el.form;
    if (!/^(?:send|submit|save|reply|发送|提交|保存|回复)$/i.test(label) ||
        (el.hasAttribute('aria-label') && el.getAttribute('aria-label') !== label) ||
        !form || form.method !== 'post' || form.enctype !== 'application/x-www-form-urlencoded' ||
        form.noValidate || (form.target && form.target !== '_self') ||
        document.querySelector('base[target]') || !form.getAttribute('action') ||
        form.querySelector('[contenteditable], [role=textbox]:not(input,textarea)') ||
        critical.test([title, location.pathname, form.innerText, form.id, form.name,
          form.getAttribute('aria-label'), el.id, el.title, el.value].join(' '))) return null;
    const destination = new URL(form.action);
    if (destination.origin !== location.origin || destination.href !== destination.origin + destination.pathname ||
        !/^\/(?:api\/)?(?:send|submit|save|reply|messages?|comments?|feedback|drafts?)\/?$/i.test(destination.pathname)) return null;
    // Only simple native forms. FormData would itself fire a page event, so
    // enumerate the actual associated controls without creating a submission.
    const fields = [];
    // A control named "elements" shadows form.elements even in an isolated world.
    const controls = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements').get.call(form);
    if (controls.length > 13) return null;
    for (const item of controls) {
      if (item === el) continue;
      if (!form.contains(item) || item.matches('[dirname], [form], [wrap=hard i]')) return null;
      const f = field(item);
      // A required field can start empty. Check validity again before review and dispatch.
      if (!f?.native || !/^[a-z][\w.-]{0,63}$/i.test(f.name) ||
          (request.op !== 'inspect' && !item.validity.valid)) return null;
      fields.push(f);
    }
    if (!fields.length) return null;
    const detail = ['POST ' + destination.href,
      ...fields.map(f => f.label + ' (' + f.name + ') = ' + JSON.stringify(f.value))].join('\n');
    if (detail.length > 3000) return null;
    return { label, detail, fields, destination: destination.href };
  }

  function capture(el) {
    const submit = el instanceof HTMLButtonElement;
    const result = submit ? submission(el) : field(el);
    if (!result) return null;
    const form = el.form || el.closest('form');
    const nodes = [el, form, ...(submit ? result.fields.map(f => f.el) : [])];
    const attrs = nodes.map(n => n && n.getAttributeNames().map(k => [k, n.getAttribute(k)]));
    const signature = JSON.stringify([title, attrs, result.label, result.destination,
      submit && result.fields.map(f => [f.label, f.name])]);
    const values = submit ? result.fields.map(f => f.value) : [result.value];
    return { nodes, signature, values, kind: submit ? 'submit' : 'field', result };
  }

  if (request.op === 'inspect') {
    const text = readable(document.body, 12000, true);
    if (unsafe(text)) return null;
    const controls = [];
    if (!request.ticket) return { title: title.slice(0, 200), text, controls };
    const refs = new Map();
    for (const el of document.querySelectorAll('input[type=text i], input:not([type]), textarea, div[contenteditable], button')) {
      const entry = capture(el);
      if (!entry) continue;
      const ref = request.ticket + '.' + (refs.size + 1);
      refs.set(ref, { nodes: entry.nodes, signature: entry.signature, values: entry.values });
      controls.push({ ref, kind: entry.kind, label: entry.result.label });
      if (controls.length === 32) break;
    }
    globalThis[key] = { document, body: document.body, url, title, refs,
      ticket: request.ticket, deadline: request.deadline };
    return { title: title.slice(0, 200), text, controls };
  }

  const change = request.op === 'prepare' ? request : pending;
  const previous = state.refs.get(change.ref);
  if (!previous) return null;
  const el = previous.nodes[0];
  const current = capture(el);
  if (!current || current.signature !== previous.signature ||
      current.values.some((value, i) => value !== previous.values[i]) ||
      current.nodes.length !== previous.nodes.length ||
      current.nodes.some((node, i) => node !== previous.nodes[i])) return null;
  const { kind, result } = current;
  let detail;
  if (change.action === 'fill_draft' && kind === 'field') {
    const text = change.text;
    if (typeof text !== 'string' || !text.trim() || text.length > 2000 || unsafe(text) ||
        (el instanceof HTMLInputElement && text.includes('\n')) ||
        (result.native && el.maxLength >= 0 && text.length > el.maxLength)) return null;
    detail = '';
  } else if (change.action === 'submit_form' && kind === 'submit' && change.text === undefined) {
    detail = result.detail;
  } else return null;
  if (detail.length > 3000) return null;
  if (request.op === 'prepare') {
    state.pending = request;
    return { label: result.label, detail, nonce: request.nonce };
  }
  if (request.op !== 'commit' || Date.now() >= state.deadline) return null;
  if (kind === 'submit') {
    HTMLFormElement.prototype.requestSubmit.call(el.form, el);
  } else {
    // Consume this field only. Update the submit snapshot with exactly our
    // intended value, never with changes made by the site or another actor.
    state.refs.delete(change.ref);
    for (const entry of state.refs.values()) {
      const index = entry.nodes.indexOf(el, 2);
      if (index >= 2) entry.values[index - 2] = change.text;
    }
    if (result.native) el.value = change.text;
    else el.textContent = change.text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: change.text }));
    if ((result.native ? el.value : el.textContent) !== change.text) return null;
    globalThis[key] = state;
  }
  return true;
})`;

async function run<T>(contents: WebContents, url: string, request: Request): Promise<T> {
  if (request.op !== 'clear' && isSensitivePreviewUrl(url)) throw new Error(DENIED);
  const code = `${script}(${JSON.stringify(url)}, ${JSON.stringify(request)})`;
  let result: unknown;
  try {
    result = await contents.executeJavaScriptInIsolatedWorld(ASSISTED_WORLD, [{ code }]);
  } catch {
    // Never expose script exceptions, page content or navigation errors.
    if (request.op === 'inspect') throw new AssistedInspectionError('read_unavailable');
    throw new Error(DENIED);
  }
  if (request.op === 'inspect') {
    if (result === 'inactive') throw new Error(DENIED);
    if (
      result === 'embedded_content' ||
      result === 'gmail_composer' ||
      result === 'gmail_recipient' ||
      result === 'gmail_subject' ||
      result === 'gmail_body' ||
      result === 'gmail_attachment' ||
      result === 'gmail_editor'
    )
      throw new AssistedInspectionError(result);
    if (result === null) throw new AssistedInspectionError('page_protected');
    if (!result || typeof result !== 'object')
      throw new AssistedInspectionError('read_unavailable');
  }
  if (result) return result as T;
  throw new Error(DENIED);
}

export async function inspectAssistedDocument(
  contents: WebContents,
  expectedUrl: string,
  access?: { ticket: string; deadline: number; previousTicket?: string }
): Promise<Inspection> {
  return run(contents, expectedUrl, { op: 'inspect', ...access });
}

export async function prepareAssistedChange(
  contents: WebContents,
  expectedUrl: string,
  action: 'fill_draft' | 'submit_form',
  ref: string,
  text?: string
): Promise<Review> {
  return run(contents, expectedUrl, { op: 'prepare', action, ref, text, nonce: randomUUID() });
}

export async function commitAssistedChange(
  contents: WebContents,
  expectedUrl: string,
  nonce: string
): Promise<void> {
  await run(contents, expectedUrl, { op: 'commit', nonce });
}

export async function clearAssistedDocument(contents: WebContents): Promise<void> {
  await run(contents, '', { op: 'clear' });
}
