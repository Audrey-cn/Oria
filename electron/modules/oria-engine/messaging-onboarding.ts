import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { shell } from 'electron';
import qrcode from 'qrcode-generator';
import {
  checkOnboardingInput,
  checkOnboardingResult,
  type MessagingOnboardingInput,
  type MessagingOnboardingResult,
} from './messaging-onboarding-contract';
import type { OriaCoreSupervisorPort } from './service-types';

interface Session {
  scope: { profile: string; platform: MessagingOnboardingInput['platformId']; key: string };
  attempt: string;
  expiresAt: number;
  timer: NodeJS.Timeout;
  url?: string;
  qr?: string;
  ready: boolean;
}

const links: Record<MessagingOnboardingInput['platformId'], RegExp> = {
  dingtalk:
    /^https:\/\/open-dev\.dingtalk\.com\/openapp\/registration\/openClaw\?user_code=[A-Za-z0-9_-]{4,128}(?:&source=(?:openClaw|DING_DWS_CLAW))?$/,
  wecom:
    /^https:\/\/work\.weixin\.qq\.com\/ai\/qc\/c\?s=[A-Za-z0-9_-]{4,128}(?:&hide_more_btn=(?:true|1))?(?:&for_native=(?:true|1))?$/,
  qqbot:
    /^https:\/\/q\.qq\.com\/qqbot\/openclaw\/connect\.html\?task_id=[A-Za-z0-9_-]{1,256}&_wv=2&source=oria$/,
  feishu:
    /^https:\/\/open\.(?:feishu\.cn|larksuite\.com)\/page\/(?:openclaw|launcher)\?user_code=[A-Za-z0-9_-]{4,64}$/,
  telegram:
    /^https:\/\/t\.me\/newbot\/[A-Za-z0-9_]{2,29}[Bb][Oo][Tt]\/[A-Za-z0-9_]{2,29}[Bb][Oo][Tt](?:\?name=[A-Za-z0-9%+_.-]{1,180})?$/,
  whatsapp: /^[a-zA-Z0-9+/_=@-]{8,512}(?:,[a-zA-Z0-9+/_=-]{1,128}){3,5}$/,
  weixin: /^https:\/\/liteapp\.weixin\.qq\.com\/[a-zA-Z0-9_/?&=+%.-]{1,768}$/,
};

// The SDK registration page otherwise lets users reconfigure an existing app
// and preselects the platform's general-purpose permission template.
export function feishuCreationPage(url: string) {
  if (!links.feishu.test(url)) throw new Error('Invalid registration page');
  const addons = {
    preset: false,
    scopes: { tenant: ['im:message.p2p_msg:readonly', 'im:message:send_as_bot'] },
    events: { items: { tenant: ['im.message.receive_v1'] } },
    callbacks: { items: ['card.action.trigger'] },
  };
  const query = new URLSearchParams({
    source: 'oria',
    name: 'Oria',
    createOnly: 'true',
    addons: gzipSync(JSON.stringify(addons)).toString('base64url'),
  });
  return `${url}&${query}`;
}

function image(url: string) {
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  return code.createDataURL(4);
}

export function createMessagingOnboarding(supervisor: OriaCoreSupervisorPort) {
  const sessions = new Map<number, Session>();
  const cancel = (ownerId: number, nextProfile?: string) => {
    const session = sessions.get(ownerId);
    if (!session || session.scope.profile === nextProfile) return;
    sessions.delete(ownerId);
    clearTimeout(session.timer);
    void supervisor
      .request('messaging.onboarding', { ...session.scope, action: 'cancel' })
      .catch(() => {});
  };

  async function run(
    ownerId: number,
    input: MessagingOnboardingInput
  ): Promise<MessagingOnboardingResult> {
    const { profile, platformId, attempt, action } = checkOnboardingInput(input);
    const blank = { attempt, expiresAt: 0, qr: '', identity: '' };
    const invalid = new Error('Channel setup could not be completed');
    const requested = profile ?? 'default';
    let session = sessions.get(ownerId);
    if (action === 'start') {
      cancel(ownerId);
      session = {
        scope: { profile: requested, platform: platformId, key: randomBytes(16).toString('hex') },
        attempt,
        expiresAt: Date.now() + 180000,
        ready: false,
        timer: setTimeout(() => cancel(ownerId), 180000),
      };
      session.timer.unref();
      sessions.set(ownerId, session);
    }
    if (
      !session ||
      session.scope.profile !== requested ||
      session.scope.platform !== platformId ||
      session.attempt !== attempt
    ) {
      throw invalid;
    }
    if (action === 'cancel') {
      cancel(ownerId);
      return { ...blank, status: 'cancelled' };
    }
    if (session.expiresAt <= Date.now()) {
      cancel(ownerId);
      return { ...blank, status: 'expired' };
    }
    if (action === 'open') {
      if (!session.url || !session.qr || platformId !== 'telegram') throw invalid;
      const qr = session.qr;
      try {
        await shell.openExternal(session.url);
      } catch {
        throw invalid;
      }
      if (sessions.get(ownerId) !== session) throw invalid;
      return { ...blank, status: 'waiting', qr, expiresAt: session.expiresAt };
    }
    if (action === 'apply' && !session.ready) throw invalid;
    try {
      const raw = await supervisor.request<Record<string, unknown>>('messaging.onboarding', {
        ...session.scope,
        action,
      });
      if (sessions.get(ownerId) !== session) {
        // A cold start can complete after a profile switch or window close.
        if (action === 'start')
          void supervisor
            .request('messaging.onboarding', { ...session.scope, action: 'cancel' })
            .catch(() => {});
        throw invalid;
      }
      if (raw.profile !== requested || raw.platform !== platformId || raw.key !== session.scope.key)
        throw invalid;
      const status = raw.status;
      if (
        status === 'expired' ||
        status === 'failed' ||
        status === 'saved' ||
        (status === 'bridge_missing' && platformId === 'whatsapp' && action === 'start')
      ) {
        if (
          status === 'saved' &&
          (action !== 'apply' ||
            typeof raw.generation !== 'string' ||
            !/^[0-9a-f]{16}$/.test(raw.generation))
        )
          throw invalid;
        sessions.delete(ownerId);
        clearTimeout(session.timer);
        return { ...blank, status };
      }
      if (
        action === 'apply' ||
        (status !== 'starting' &&
          status !== 'waiting' &&
          status !== 'scanned' &&
          status !== 'ready') ||
        typeof raw.remaining_ms !== 'number' ||
        !Number.isInteger(raw.remaining_ms) ||
        raw.remaining_ms < 0 ||
        typeof raw.identity !== 'string' ||
        typeof raw.url !== 'string'
      )
        throw invalid;
      session.expiresAt = Math.min(session.expiresAt, Date.now() + raw.remaining_ms);
      if (status === 'waiting') {
        if (!links[platformId].test(raw.url)) throw invalid;
        if (session.url !== raw.url) {
          if (session.url && platformId !== 'whatsapp') throw invalid;
          session.url = raw.url;
          session.qr = image(platformId === 'feishu' ? feishuCreationPage(raw.url) : raw.url);
        }
      } else {
        session.url = session.qr = undefined;
      }
      session.ready = status === 'ready';
      return checkOnboardingResult(input, {
        attempt,
        status,
        expiresAt: session.expiresAt,
        qr: session.qr ?? '',
        identity: raw.identity,
      });
    } catch {
      if (sessions.get(ownerId) === session) cancel(ownerId);
      throw invalid;
    }
  }
  function dispose() {
    for (const session of sessions.values()) clearTimeout(session.timer);
    sessions.clear(); // Called as the backing gateway process shuts down.
  }
  return { run, cancel, dispose };
}
