import { PREVIEW_RISK_PATTERNS } from './preview-read';

// Interpolated inside the assisted isolated world, after its URL, document,
// ticket and nonce checks. Deliberately no Gmail send operation. Gmail owns
// autosave and delivery. The final ref only opens a trusted desktop review.
export const GMAIL_COMPOSE = String.raw`
  return (() => {
    ${PREVIEW_RISK_PATTERNS}
    const fail = reason => request.op === 'inspect' ? reason : null;
    const params = new URL(location.href).searchParams;
    const standalone = params.get('fs') === '1' &&
      (params.get('tf') === 'cm' || params.get('view') === 'cm') && !location.hash;
    const reopened = /^#drafts\?compose=[\w-]+$/.test(location.hash);
    if (!/^\/mail\/u\/\d+\/$/.test(location.pathname) || !(standalone || reopened))
      return fail('gmail_composer');

    const visible = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true,
      contentVisibilityAuto: true }) && el.getClientRects().length > 0;
    const all = (root, selector) => Array.from(root.querySelectorAll(selector));
    const showing = (root, selector) => all(root, selector).filter(visible);
    const safe = value => value.length <= 2000 && !sensitive.test(value) &&
      !credential.test(value) && !login.test(value) &&
      !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]|\b(?:token|pin|secret|cardholder|iban|routing number|bank account)\b|(?:\d[ -]?){13,19}|银行卡|安全码/i.test(value);
    // Do not enter a frame or read its URL or contents. Ignore only non-rendering
    // background frames. An overlay or a credential prompt stops the whole task.
    if (document.querySelector('object,embed,frame') ||
        showing(document, 'iframe').some(el => {
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1 && r.bottom > 0 && r.right > 0 &&
            r.top < innerHeight && r.left < innerWidth;
        })) return fail('embedded_content');
    if (!safe(document.title) || document.querySelector('input[type=password i], [autocomplete*="cc-" i], [autocomplete*="one-time-code" i], [autocomplete*="password" i], [data-sitekey], .g-recaptcha, .h-captcha, .cf-turnstile') ||
        showing(document, '[role=alertdialog], dialog[open]').length) return null;
    for (const el of showing(document, 'input,textarea,select,[contenteditable],[role=textbox]')) {
      const hint = ['name','aria-label','placeholder','autocomplete','title'].map(k => el.getAttribute(k)).join(' ');
      if (!safe(hint) || /otp|auth|cvv|verify|challenge|payment/i.test(hint)) return null;
    }
    for (const el of showing(document, '[role=heading],h1,h2,[role=alert]')) {
      if (!safe(el.innerText)) return null;
    }

    const subjects = showing(document, 'input[name=subjectbox]');
    const editors = showing(document, 'div[contenteditable=true][role=textbox]');
    const dialogs = showing(document, '[role=dialog]');
    if (subjects.length !== 1 || editors.length !== 1 || dialogs.length > 1)
      return fail('gmail_composer');
    const root = dialogs[0] || (standalone && document.body);
    const subject = subjects[0], editor = editors[0];
    if (!root || !root.contains(subject) || !root.contains(editor) ||
        !showing(root, '[role=button]').some(el =>
          /^(?:发送|send)(?:\s|$)/i.test(el.getAttribute('aria-label') || el.innerText.trim())))
      return fail('gmail_composer');
    const usable = el => {
      if (!el || !visible(el) || el.matches(':disabled,[readonly],[is]') ||
          el.closest('[hidden],[inert],[aria-hidden=true i],[aria-disabled=true i],[aria-readonly=true i]') ||
          getComputedStyle(el).webkitTextSecurity !== 'none') return false;
      const r = el.getBoundingClientRect();
      const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2;
      const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2;
      return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(x, y));
    };
    if (subject.type !== 'text' || !usable(subject)) return fail('gmail_subject');
    const editorLabel = editor.getAttribute('aria-label') ||
      document.getElementById(editor.getAttribute('aria-labelledby'))?.innerText || '';
    if (!usable(editor) || !/^(邮件正文|邮件内容|message body)$/i.test(editorLabel.trim()) ||
        !editor.isContentEditable || editor.parentElement.isContentEditable)
      return fail('gmail_body');
    // Gmail keeps its upload input mounted even on a new, empty draft.
    if (root.querySelector('.gmail_quote,.gmail_signature,[data-attachment-id],[download_url],[download],a[href*="view=att"]') ||
        all(root, 'input[type=file]').some(el => el.files?.length)) return fail('gmail_attachment');
    // A reopened plain draft may have a direction wrapper. Accept just one
    // line with its optional trailing break. Preserve the wrapper on input.
    let line = editor;
    for (let depth = 0; depth < 3; depth++) {
      if (line.childNodes.length !== 1 || !line.firstElementChild?.matches('div,span')) break;
      const wrap = line.firstElementChild;
      if (!visible(wrap) || wrap.getAttributeNames().some(k => k !== 'dir' && k !== 'lang') ||
          (wrap.dir && !/^(ltr|rtl|auto)$/.test(wrap.dir))) return fail('gmail_editor');
      line = wrap;
    }
    if (line.childElementCount > 1 || (line.childElementCount &&
        (!line.lastChild?.matches?.('br') || line.lastChild.attributes.length)) ||
        /[\r\n]/.test(line.textContent)) return fail('gmail_editor');

    const mail = /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
    const inputs = all(root, 'input[role=combobox],input[name=to]:not([type=hidden])').filter(el =>
      /^(?:发送至收件人|收件人|to|to recipients)$/i.test(el.getAttribute('aria-label') || '') ||
      el.name === 'to');
    const to = inputs[0];
    // Both expanded chips and Gmail's collapsed summary must identify one
    // address. Never replace a chip, pick a suggestion, or infer from the body.
    const recipient = () => {
      if (showing(root, 'input[name=cc],input[name=bcc],input[role=combobox]').some(el =>
          el !== to && !/^(?:搜索邮件|search mail)$/i.test(el.getAttribute('aria-label') || ''))) return null;
      const chips = showing(root, '[email],[data-hovercard-id],[data-email],[role=option]').filter(el =>
        !editor.contains(el) && !el.closest('[role=banner], [role=navigation]') &&
        !el.parentElement?.closest('[email],[data-hovercard-id],[data-email],[role=option]'));
      const addresses = chips.map(el => el.getAttribute('email') ||
        el.getAttribute('data-hovercard-id') || el.getAttribute('data-email') ||
        el.innerText.trim().split(/\s+/).find(v => mail.test(v)));
      if (addresses.length > 1 || (addresses.length && (!addresses[0] || !mail.test(addresses[0]))))
        return null;
      if (to?.value) return null;
      if (addresses.length === 1) return addresses[0];
      return usable(to) ? '' : null;
    };
    const address = recipient();
    if (inputs.length > 1 || (to && (!['text','email'].includes(to.type) || to.list)) ||
        address === null) return fail('gmail_recipient');
    const values = [address, subject.value, editor.textContent];
    if (values.some(value => !safe(value))) return null;
    const nodes = [root, subject, editor, line];
    const labels = ['To / 收件人', 'Subject / 主题', 'Message body / 邮件正文', 'Review only / 发送前核对（不会发送）'];
    if (request.op === 'inspect') {
      const controls = [];
      if (request.ticket) {
        const refs = new Map();
        for (const [index, label] of labels.entries()) {
          const ref = request.ticket + '.' + (index + 1);
          refs.set(ref, index);
          controls.push({ref, kind: index === 3 ? 'submit' : 'field', label});
        }
        globalThis[key] = { document, body: document.body, url, title: document.title,
          ticket: request.ticket, deadline: request.deadline, refs, nodes, to, values };
      }
      // No title, identities, addresses, drafts, mailbox text or arbitrary
      // webpage strings leave this world as part of a Gmail inspection.
      return {title: 'Gmail', text: 'Compose: To, Subject, Message body. Review only. Send manually in Gmail.', controls};
    }

    const change = request.op === 'prepare' ? request : pending;
    const index = state.refs.get(change.ref);
    if (index === undefined || nodes.some((el, i) => el !== state.nodes[i]) ||
        values.some((value, i) => value !== state.values[i])) return null;
    if (index === 3) {
      if (request.op !== 'prepare' || change.action !== 'submit_form' ||
          change.text !== undefined || values.some(value => !value.trim())) return null;
      const detail = values.map((value, i) => labels[i] + '  ' + JSON.stringify(value)).join('\n');
      if (detail.length > 3000) return null;
      return {label: 'Gmail', detail, nonce: request.nonce, reviewOnly: true};
    }
    const text = change.text;
    const el = [to, subject, editor][index];
    if (change.action !== 'fill_draft' || typeof text !== 'string' || !text.trim() ||
        !safe(text) || /[\r\n]/.test(text) ||
        (index === 0 && (!mail.test(text) || text.length > 254 ||
          (address ? address !== text : !usable(to) || to !== state.to))) ||
        (index < 2 && el && el.maxLength >= 0 && text.length > el.maxLength)) return null;
    if (request.op === 'prepare') {
      state.pending = request;
      return { label: labels[index], detail: '', nonce: request.nonce };
    }
    if (request.op !== 'commit' || Date.now() >= state.deadline) return null;
    state.refs.delete(change.ref);
    if (values[index] !== text) {
      el.focus({preventScroll:true});
      if (!usable(el) || document.activeElement !== el ||
          (index === 2 ? el.textContent : el.value) !== values[index]) return null;
      if (index === 2) {
        if (!editor.contains(line) || !visible(line)) return null;
        line.textContent = text;
      }
      else el.value = text;
      el.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:text}));
      if (index === 0) {
        // The workbench can have keyboard focus even while its preview is
        // visible. Chromium then changes activeElement on blur() without
        // firing the field's blur/focusout events. Never send a key or
        // select a suggestion. Notify the field only for missing events.
        if (to !== el || !usable(el) || el.value !== text) return null;
        const seen = new Set();
        const record = event => seen.add(event.type);
        const types = ['blur', 'focusout'];
        for (const type of types) el.addEventListener(type, record, true);
        el.blur();
        for (const type of types) el.removeEventListener(type, record, true);
        for (const type of types) {
          if (!seen.has(type) && el.isConnected && el.value === text &&
              document.activeElement !== el && !document.hasFocus())
            el.dispatchEvent(new FocusEvent(type, {bubbles: type === 'focusout'}));
        }
        if (recipient() !== text) return null;
      } else if ((index === 2 ? el.textContent : el.value) !== text) return null;
    }
    state.values[index] = text;
    globalThis[key] = state;
    return true;
  })();
`;
