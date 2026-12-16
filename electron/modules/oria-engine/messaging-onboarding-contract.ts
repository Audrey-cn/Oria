export const registrationChannels = ['feishu', 'dingtalk', 'wecom', 'qqbot'] as const;
export const onboardingChannels = [
  'telegram',
  'weixin',
  'whatsapp',
  ...registrationChannels,
] as const;
const botId = /^[a-zA-Z0-9_-]{4,128}$/;
const identityPatterns: Record<MessagingOnboardingInput['platformId'], RegExp> = {
  feishu: /^(?:feishu|lark)\/cli_[a-zA-Z0-9_-]{8,64}\/ou_[a-zA-Z0-9_-]{8,96}$/,
  dingtalk: botId,
  wecom: botId,
  qqbot: /^[1-9][0-9]{0,19}(?:\/[A-Za-z0-9_-]{1,128})?$/,
  whatsapp: /^[1-9][0-9]{5,14}$/,
  telegram: /^[1-9][0-9]{0,19}$/,
  weixin: /^[A-Za-z0-9_-]{1,100}(?:@[A-Za-z0-9_.-]{1,40})?$/,
};

/** Only the short-lived QR image and the account to confirm cross into the view. */
export interface MessagingOnboardingInput {
  profile: string | null;
  platformId: (typeof onboardingChannels)[number];
  attempt: string;
  action: 'start' | 'status' | 'cancel' | 'apply' | 'open';
}

export interface MessagingOnboardingResult {
  attempt: string;
  status:
    | 'starting'
    | 'waiting'
    | 'scanned'
    | 'ready'
    | 'saved'
    | 'failed'
    | 'bridge_missing'
    | 'expired'
    | 'cancelled';
  qr: string;
  identity: string;
  expiresAt: number;
}

export function checkOnboardingInput(input: MessagingOnboardingInput) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'action,attempt,platformId,profile' ||
    (input.profile !== null &&
      (typeof input.profile !== 'string' ||
        input.profile === 'default' ||
        !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(input.profile))) ||
    !onboardingChannels.includes(input.platformId) ||
    typeof input.attempt !== 'string' ||
    !/^[0-9a-f]{32}$/.test(input.attempt) ||
    !['start', 'status', 'cancel', 'apply', 'open'].includes(input.action) ||
    (input.action === 'open' && input.platformId !== 'telegram')
  )
    throw new Error('Invalid channel setup input');
  return input;
}

export function checkOnboardingResult(
  input: MessagingOnboardingInput,
  result: MessagingOnboardingResult
) {
  const { attempt, status, qr, identity, expiresAt } = result;
  const identityPattern = identityPatterns[input.platformId];
  if (
    Object.keys(result).sort().join() !== 'attempt,expiresAt,identity,qr,status' ||
    attempt !== input.attempt ||
    ![
      'starting',
      'waiting',
      'scanned',
      'ready',
      'saved',
      'failed',
      'bridge_missing',
      'expired',
      'cancelled',
    ].includes(status) ||
    (status === 'bridge_missing' &&
      (input.platformId !== 'whatsapp' || input.action !== 'start')) ||
    (status === 'saved' && input.action !== 'apply') ||
    typeof qr !== 'string' ||
    qr.length > 256000 ||
    (status === 'waiting' ? !/^data:image\/gif;base64,[a-zA-Z0-9+/]+=*$/.test(qr) : qr !== '') ||
    typeof identity !== 'string' ||
    (status === 'ready' ? !identityPattern.test(identity) : identity !== '') ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt < 0 ||
    expiresAt > Date.now() + 181000
  )
    throw new Error('Invalid channel setup response');
  return { attempt, status, qr, identity, expiresAt };
}
