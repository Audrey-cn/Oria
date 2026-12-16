import type { WebContents } from 'electron';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';
import {
  commitAssistedChange,
  inspectAssistedDocument,
  prepareAssistedChange,
} from '../../electron/modules/browser-view/assisted-document';

const origin = 'https://mail.google.com/mail/u/0/';
const compose = origin + '?fs=1&tf=cm';
const address = 'draft@example.invalid';
const close: (() => void)[] = [];
afterEach(() => {
  for (const dispose of close.splice(0)) dispose();
});

// Test the actual isolated script, with deterministic layout. The offline
// Electron smoke also runs the same code against real Chromium hit testing.
function fixture(url = compose) {
  const { window: w } = new JSDOM(
    `
    <title>Private account</title>
    <section>Private mailbox</section>
    <div role="dialog">
      <input type="text" role="combobox" aria-label="To recipients">
      <input name="subjectbox" value="Private subject">
      <div contenteditable="true" role="textbox" aria-label="Message Body">Private text</div>
      <div role="button" aria-label="Send"></div>
    </div>`,
    { url, runScripts: 'outside-only' }
  );
  close.push(() => w.close());
  const doc = w.document;
  const element = w.HTMLElement.prototype;
  Object.defineProperties(element, {
    innerText: {
      get() {
        return this.textContent;
      },
    },
    isContentEditable: {
      get() {
        return this.getAttribute('contenteditable') === 'true';
      },
    },
    checkVisibility: {
      value() {
        return !this.hidden;
      },
    },
    getClientRects: {
      value() {
        return [this.getBoundingClientRect()];
      },
    },
    getBoundingClientRect: {
      value() {
        const top = Array.from(doc.querySelectorAll('*')).indexOf(this) * 20;
        return { top, left: 0, right: 100, bottom: top + 20, width: 100, height: 20 };
      },
    },
  });
  doc.elementFromPoint = (_, y) => doc.querySelectorAll('*')[Math.floor(y / 20)] ?? null;
  w.getComputedStyle = (() => ({
    webkitTextSecurity: 'none',
  })) as unknown as typeof w.getComputedStyle;
  const contents = {
    executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: { code: string }[]) =>
      w.eval(code),
  } as unknown as WebContents;
  const inspect = () =>
    inspectAssistedDocument(contents, url, { ticket: 'ticket', deadline: Date.now() + 60_000 });
  const field = (n: number, text: string) =>
    prepareAssistedChange(contents, url, 'fill_draft', 'ticket.' + n, text);
  const review = () => prepareAssistedChange(contents, url, 'submit_form', 'ticket.4');
  const commit = (nonce: string) => commitAssistedChange(contents, url, nonce);
  const to = doc.querySelector('input')!;
  const editor = doc.querySelector<HTMLElement>('[contenteditable]')!;
  return { doc, to, editor, inspect, field, review, commit };
}

describe('Gmail compose-only access', () => {
  it.each(['#inbox', '#drafts', '#inbox?compose=abc', '?tf=cm', '#drafts?compose=a,b'])(
    'does not extract mail from %s even with matching controls',
    async (route) => {
      const { inspect } = fixture(origin + route);
      await expect(inspect()).rejects.toMatchObject({ reason: 'gmail_composer' });
    }
  );
  it('shares only fixed control names and never permits a review nonce to dispatch', async () => {
    const { to, inspect, review, commit, field, doc } = fixture(origin + '#drafts?compose=abc');
    to.insertAdjacentHTML('beforebegin', '<span email="' + address + '">Name</span>');
    const snapshot = await inspect();
    expect(JSON.stringify(snapshot)).not.toMatch(/Private|@/);
    expect(snapshot.controls.map((c) => c.kind)).toEqual(['field', 'field', 'field', 'submit']);
    await expect(field(1, 'other@example.invalid')).rejects.toThrow();
    const checked = await review();
    expect(checked.reviewOnly).toBe(true);
    expect(checked.detail).toContain(address);
    const events: string[] = [];
    for (const type of ['submit', 'click', 'keydown'])
      doc.addEventListener(type, () => events.push(type));
    await expect(commit(checked.nonce)).rejects.toThrow();
    expect(events).toEqual([]);
  });
  it('preserves a plain Gmail direction wrapper and ignores the empty uploader', async () => {
    const { editor, inspect, field, commit, to } = fixture();
    editor.innerHTML = '<div dir="ltr">Prior line<br></div>';
    to.insertAdjacentHTML('afterend', '<input type="file"><input type="hidden" name="to">');
    const wrapper = editor.firstElementChild;
    await inspect();
    await commit((await field(3, 'Replacement')).nonce);
    expect(editor.firstElementChild).toBe(wrapper);
    expect(wrapper?.textContent).toBe('Replacement');
  });
  it.each([
    ['<div hidden>Hidden text</div>', 'gmail_editor'],
    ['<div>First</div><div>Second</div>', 'gmail_editor'],
    ['<span style="display:none">Hidden</span>', 'gmail_editor'],
    ['<div class="gmail_signature">Do not touch</div>', 'gmail_attachment'],
    ['<a download href="#">File</a>', 'gmail_attachment'],
  ])('rejects non-plain content %s', async (html, reason) => {
    const { editor, inspect } = fixture();
    editor.innerHTML = html;
    await expect(inspect()).rejects.toMatchObject({ reason });
  });
  it('cannot treat unaccepted text as a recipient', async () => {
    const { inspect, field, commit, to, review } = fixture();
    await inspect();
    await expect(commit((await field(1, address)).nonce)).rejects.toThrow();
    expect(to.value).toBe(address);
    await expect(review()).rejects.toThrow();
  });
  it('refuses hidden or rich content and substituted editors', async () => {
    const { editor, inspect, field, commit } = fixture();
    editor.innerHTML = '<a href="#">Signature</a>';
    await expect(inspect()).rejects.toMatchObject({ reason: 'gmail_editor' });
    editor.textContent = '';
    await inspect();
    const request = await field(3, 'Good morning');
    editor.replaceWith(editor.cloneNode(true));
    await expect(commit(request.nonce)).rejects.toThrow();
  });
  it('refuses a changed draft, multiple addresses, or unsafe field input before mutation', async () => {
    const { editor, inspect, field, to } = fixture();
    await inspect();
    await expect(field(1, 'a@example.test,b@example.test')).rejects.toThrow();
    await expect(field(2, 'password: a')).rejects.toThrow();
    editor.textContent = 'User edit';
    await expect(field(3, 'New')).rejects.toThrow();
    expect(editor.textContent).toBe('User edit');
    expect(to.value).toBe('');
  });
});
