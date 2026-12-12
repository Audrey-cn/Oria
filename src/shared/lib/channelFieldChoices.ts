// The channel inventory exposes isSet, never the stored value. An empty choice
// must remain a no-op; clearing a field is a separate, explicit action.
type Choice = readonly [value: string, zh: string, en: string];
const booleanChoices: Choice[] = [
  ['true', '开启', 'On'],
  ['false', '关闭', 'Off'],
];
const choices = new Map<string, readonly Choice[]>([
  [
    'FEISHU_DOMAIN',
    [
      ['feishu', '飞书（国内版）', 'Feishu (China)'],
      ['lark', 'Lark（国际版）', 'Lark (International)'],
    ],
  ],
  [
    'BUZZ_TRANSPORT',
    [
      ['auto', '自动', 'Automatic'],
      ['websocket', 'WebSocket', 'WebSocket'],
      ['poll', '轮询', 'Polling'],
    ],
  ],
  [
    'WHATSAPP_MODE',
    [
      ['bot', '机器人账号', 'Bot account'],
      ['self-chat', '给自己发消息', 'Self-chat'],
    ],
  ],
  ...[
    'QQ_SANDBOX',
    'QQ_MARKDOWN_SUPPORT',
    'BUZZ_REPLY_IN_THREAD',
    'PHOTON_TELEMETRY',
    'PHOTON_SIDECAR_AUTOSTART',
    'PHOTON_READ_RECEIPTS',
    'PHOTON_REQUIRE_MENTION',
    'PHOTON_MARKDOWN',
    'PHOTON_REACTIONS',
    'SIGNAL_REQUIRE_MENTION',
    'SIGNAL_IGNORE_STORIES',
    'NTFY_MARKDOWN',
  ].map((key) => [key, booleanChoices] as const),
]);

export function channelFieldChoices(
  key: string,
  isSet: boolean,
  language: string,
  platform?: string
) {
  const prefix = platform === 'qqbot' ? 'QQ' : platform?.toUpperCase();
  const name = prefix
    ? key.startsWith(prefix + '_')
      ? key
      : prefix + '_' + key.toUpperCase()
    : key;
  const list = choices.get(name);
  if (!list) return;
  const zh = language === 'zh';
  const keep = isSet
    ? zh
      ? '保持原设置'
      : 'Keep existing setting'
    : zh
      ? '使用默认值'
      : 'Use default';
  return [
    { value: '', label: keep },
    ...list.map(([value, cn, en]) => ({ value, label: zh ? cn : en })),
  ];
}
