import type { WebContents } from 'electron';
import { isConnectorWebsite } from '../../shared/connector-websites';
import { classifySensitiveBrowserUrl, detectCaptchaOrAntiBotText } from '../browser/host-facts';

const PREVIEW_READ_WORLD = 1002;
const privateRoute =
  /(?:^|[./#?&=_-])(?:accounts?|appleid|auth(?:enticate|entication|orize)?|oauth2?(?:callback)?|callback|oidc|saml|sso|log[-_]?in|sign[-_]?(?:in|up)|password|passkey|otp|totp|[2m]fa|verification|verify|challenge|captcha|consent|checkout|payments?|pay|billing|credentials?|api[-_]?keys?|access[-_]?keys?|secrets?|tokens?)(?:[./#?&=_-]|$)/i;
const secretParameter =
  /(?:^|[?#&])(?:code|authorization_code|(?:(?:access|refresh|id)[-_]?)?token|code_verifier|client[-_]?secret|(?:access|api|private)[-_]?key|signature|state|session(?:_state)?|samlresponse|ticket)=/i;

export function isSensitivePreviewUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    url.hostname = url.hostname.replace(/\.+$/, '');
    const route = decodeURIComponent(url.pathname + url.search + url.hash);
    return Boolean(
      url.username ||
      url.password ||
      classifySensitiveBrowserUrl(url.href).blocked ||
      privateRoute.test(url.hostname) ||
      privateRoute.test(route) ||
      secretParameter.test(route) ||
      detectCaptchaOrAntiBotText(url.href)
    );
  } catch {
    return true;
  }
}

// User-approved assistance may operate on a connected website. Unattended
// preview reads must still refuse these sites, even after redirects.
export function isPrivatePreviewUrl(raw: string): boolean {
  if (isSensitivePreviewUrl(raw)) return true;
  const url = new URL(raw);
  url.hostname = url.hostname.replace(/\.+$/, '');
  return isConnectorWebsite(url.href);
}

// Never forward an exception from the document or a navigation, which may contain secrets.
export const READ_DENIED =
  'Preview unavailable for automatic reading. Share selected text manually.';

// Shared by both isolated worlds. Run in the same synchronous turn as the
// read or mutation so a page cannot swap in a sensitive UI after validation.
export const PREVIEW_RISK_PATTERNS = String.raw`
    const sensitive = /password|passcode|passkey|one[- ]time|\b(?:otp|totp|mfa|2fa|cvv|cvc)\b|(?:verification|security|login|authentication)[-_ ]?code|captcha|turnstile|verify (?:that )?you|credit card|card (?:number|details)|pay now|scan (?:this |the )?qr code to (?:sign|log)|授权登录|扫码登录|验证码|密码|口令|密钥|令牌|助记词|凭据|人机验证|安全验证|银行卡号|确认支付|立即支付/i;
    const login = /\b(?:log[ -]?in|sign[ -]?in|authenticate|authorize|grant access|allow access|checkout|payment|sign[ -]?up|grant permission)\b|登录|登入|授权|付款|支付/i;
    const credential = /(?:api|access|private|secret|signing|client|ssh)[- _]?(?:keys?|secrets?|tokens?)|(?:refresh|personal|auth|bearer|session|id)[- _]?token|credentials?|recovery (?:code|phrase)|seed phrase|-----BEGIN [^-]*PRIVATE|\b(?:bearer +|sk-|gh[pousr]_|github_pat_|AKIA|eyJ)[\w.-]{12,}|bot-check|anomaly-modal|complete the security check/i;
`;

export const PREVIEW_DOCUMENT_GUARD = String.raw`
    ${PREVIEW_RISK_PATTERNS}
    if (credential.test(title) || sensitive.test(title) || login.test(title) ||
        document.querySelector('input[type=password i], [autocomplete*="cc-" i], [autocomplete*="one-time-code" i], [autocomplete*="password" i], [data-sitekey], .g-recaptcha, .h-captcha, .cf-turnstile')) return null;
    for (const el of document.querySelectorAll('iframe, frame, form, input, textarea, select, button, [contenteditable], [role=textbox]')) {
      const hint = ['id', 'name', 'autocomplete', 'placeholder', 'aria-label', 'title', 'src', 'action', 'formaction']
        .map(key => el.getAttribute(key)).join(' ');
      if (credential.test(hint) || sensitive.test(hint) || login.test(hint) || /otp|auth|card[-_]?number|user[-_]?name|cc[-_]?num|cvv|cvc|verify|challenge|payment/i.test(hint)) return null;
      if (el.matches('iframe, frame') && !el.contentDocument) return null;
    }
    for (const el of document.querySelectorAll('h1,h2,form,[role=dialog],[role=heading]')) {
      if (login.test(el.innerText)) return null;
    }
    const body = document.body.innerText;
    if (credential.test(body) || sensitive.test(body) || (document.querySelector('input') && login.test(body)) ||
        /sign in to|log in to|allow .{1,160} to access|请登录|同意授权|授权访问/i.test(body)) return null;
`;

// One synchronous turn in an isolated world. Do not let a site replace DOM APIs
// or change the document between checking its controls and collecting text.
export async function readPreviewDocument(
  contents: WebContents,
  expectedUrl: string,
  manual: boolean
) {
  const code = String.raw`(() => {
    if (location.href !== ${JSON.stringify(expectedUrl)} || !document.body) return null;
    const title = document.title;
    if (${manual}) return { title, text: document.body.innerText };
    ${PREVIEW_DOCUMENT_GUARD}
    // Keep document pagination for ordinary previews. Exclude user-entered
    // drafts and controls, even if a contenteditable area is rendered as text.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const parts = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!node.data.trim() || el.isContentEditable ||
          el.closest('form, input, textarea, select, [role=textbox], [hidden], [aria-hidden=true], script, style, template') ||
          !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      parts.push(node.data);
    }
    return { title, text: parts.join('\n') };
  })()`;
  const page = await contents.executeJavaScriptInIsolatedWorld(PREVIEW_READ_WORLD, [{ code }]);
  if (
    !page ||
    typeof page.text !== 'string' ||
    typeof page.title !== 'string' ||
    (!manual && detectCaptchaOrAntiBotText(page.title + '\n' + page.text))
  )
    throw new Error(READ_DENIED);
  return page as { title: string; text: string };
}
