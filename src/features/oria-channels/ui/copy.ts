export const channelsCopy = {
  en: {
    title: 'Message channels',
    titleDesc:
      'Connect messaging platforms to the selected Agent. Credentials are stored by the Oria Core runtime and never shown in plain text.',
    agent: 'Agent',
    agentDefault: 'Default Agent',
    refresh: 'Refresh',
    loading: 'Loading channels…',
    unavailable: 'Could not load channels. The Oria Core runtime may be offline.',
    stale: 'Showing the last available channel inventory.',
    pendingSummary: (count: number) => `${count} pending pairing request${count === 1 ? '' : 's'}`,
    groupConnected: 'Connected',
    groupConfiguredOffline: 'Configured offline',
    groupAvailable: 'Available',
    searchPlaceholder: 'Search channels…',
    searchEmpty: 'No matching channels',
    advancedChannels: 'More advanced channels',
    stateLabel: 'State',
    stateConnected: 'Connected',
    stateDisabled: 'Disabled',
    // Runtime state values are gateway-derived snake_case ids; localize the
    // known set instead of leaking raw strings into the UI (mirrors the
    // gateway state ladder in messaging_management.py).
    stateText: {
      connected: 'Connected',
      not_configured: 'Not configured',
      pending_restart: 'Restart pending',
      gateway_stopped: 'Gateway stopped',
      startup_failed: 'Startup failed',
      disabled: 'Disabled',
      fatal: 'Fatal',
    } as Record<string, string>,
    needsSetup: 'Needs setup',
    gatewayStopped: 'Gateway stopped',
    requiredFields: 'Required',
    feishuStart: 'Scan to create a bot',
    existingBot: 'Use an existing app',
    manualBot: 'Enter bot credentials',
    botStart: 'Scan to connect a bot',
    botFailed:
      'Could not connect. Check the app on the platform before retrying. If you already created one, enter its credentials below.',
    dingtalkLogin:
      'Scan in DingTalk. The registration page may say OpenClaw. Check the organization and permissions before confirming. Creating a bot may require an admin. Canceling here won’t undo changes in DingTalk.',
    wecomLogin:
      'Scan in WeCom to set up an AI bot. Confirm the organization and permissions. Canceling here won’t remove a created bot. Keep the QR code private.',
    qqbotLogin:
      'Scan in QQ to create or link a QQ bot. Check the account before confirming. Canceling in Oria won’t undo the link in QQ.',
    botConfirm: (id: string, platform: 'qqbot' | 'dingtalk' | 'wecom') => {
      const [bot, owner] = id.split('/');
      if (platform === 'qqbot' && owner)
        return `Confirm QQ bot ${bot} and user ${owner}. Only that user can send direct messages. Group chats are disabled.`;
      const name = { qqbot: 'QQ bot', dingtalk: 'DingTalk app', wecom: 'WeCom bot' }[platform];
      return `Confirm ${name} ${bot}. Approve pairing requests before accepting direct messages. Group chats are disabled.`;
    },
    feishuLogin:
      'Confirming in Feishu or Lark creates a new bot app in your organization. Admin approval may be required. Canceling in Oria won’t delete the app. This connects messaging only. Document access requires separate authorization.',
    feishuConfirm: (id: string) => {
      const [domain, app, owner] = id.split('/');
      return `Check the ${domain === 'lark' ? 'Lark' : 'Feishu'} app ${app} and creator ${owner}. Only this creator can send direct messages. Group chats are disabled.`;
    },
    telegramLogin: 'Scan with Telegram to create a bot through a third-party hosted setup service (internet required).',
    useBotToken: 'Already have a bot? Use a token',
    manualSetup: 'Manual setup',
    qrSetup: 'Scan QR',
    weixinLogin:
      'Scan with your personal WeChat account to authorize Tencent iLink. Your existing access rules will stay in effect.',
    whatsappLogin:
      'For a new personal account, start the local Baileys bridge and scan in WhatsApp → Linked devices. Scanning links a device with access to your messages. Only self-chat is enabled after saving. If you cancel or setup fails after scanning, unlink the device on your phone.',
    whatsappMissing:
      'The WhatsApp bridge is unavailable. Install or repair Oria Core with bundled or managed Node.js 20+, the WhatsApp dependencies and aiohttp, then try again.',
    whatsappUnavailable:
      'QR setup is unavailable. Install or repair Oria Core with the WhatsApp bridge, then refresh.',
    whatsappError:
      'Pairing failed. Check your connection and existing WhatsApp sessions. QR setup requires an unconfigured channel.',
    whatsappVerifying: 'Device linked. Verifying the saved keys…',
    whatsappConfirm: (id: string) =>
      `Confirm WhatsApp +${id}. Only this number will be allowed to message itself.`,
    loginStart: 'Get QR code',
    loginRetry: 'Try again',
    loginPreparing: 'Preparing a temporary QR code…',
    loginQr: 'Temporary sign-in QR code',
    loginScan: 'Scan and confirm on your phone. Keep this code private.',
    loginScanned: 'Scanned. Confirm on your phone.',
    loginConfirm: (id: string, telegram: boolean) =>
      telegram
        ? `Telegram user ${id} created this bot. An existing allowlist stays in place. Otherwise, this user is added.`
        : `Confirm WeChat bot ${id}. New accounts use approval for direct messages and have groups disabled by default.`,
    loginSave: 'Save and enable',
    loginSaved: 'Saved. Install any missing components and restart the channel to connect.',
    loginCancel: 'Cancel',
    loginExpired: 'Setup expired. Request a fresh code.',
    loginError: 'Setup failed. Refresh the channel, retry, or use the manual fields below.',
    loginDraft: 'Save or clear your manual entries before starting a new setup.',
    sdkAfterScan: 'After you scan and save, you’ll be asked to install a component to connect.',
    loginOpen: 'Open Telegram',
    loginOpenError: 'Could not open Telegram. Scan the code with your phone.',
    tokenPage: 'Get a bot token',
    slackApps: 'Open Slack apps',
    tokenPageError: 'Could not open the page. Copy this address to your browser.',
    feishuWebhook: 'Webhook verification and encryption',
    feishuWebhookHint:
      'The default WebSocket connection needs neither field. For webhooks, enter an Encrypt Key or Verification Token.',
    recommendedFields: 'Recommended',
    advancedFields: 'Advanced',
    showAdvanced: 'Show advanced fields',
    hideAdvanced: 'Hide advanced fields',
    configuredValue: 'A value is already configured.',
    clearField: (label: string) => `Clear ${label}`,
    save: 'Save channel',
    saved: 'Channel updated.',
    sdkMissing: (packages: string) => `This channel needs these components: ${packages}.`,
    sdkSetupFirst: 'Fill in the required credentials before installing components.',
    installAndConnect: 'Install SDK & Connect',
    installingSdk: 'Installing SDK…',
    installError: 'Could not install channel components. Please retry.',
    test: 'Test channel',
    tested: 'Channel test passed.',
    restart: 'Restart channel',
    restartHint: 'A restart is required for saved credentials to take effect.',
    enable: 'Enable',
    disable: 'Disable',
    pendingPairingsSection: 'Pending pairings',
    approvedPairingsSection: 'Approved users',
    pairingApprove: 'Approve',
    pairingRevoke: 'Revoke',
    pairingApproved: 'Pairing approved.',
    pairingRevoked: 'Pairing revoked.',
    mutationError: 'Channel operation failed.',
    emptyFields: 'This platform has no configurable fields.',
    noPlatformSelected: 'Select a channel to configure it.',
  },
  zh: {
    title: '消息频道',
    titleDesc: '为当前 Agent 接入消息平台。凭据由 Oria Core 运行时保存，不会以明文展示。',
    agent: '代理',
    agentDefault: '默认代理',
    refresh: '刷新',
    loading: '正在加载频道…',
    unavailable: '无法加载频道，Oria Core 运行时可能未运行。',
    stale: '正在显示上次可用的频道清单。',
    pendingSummary: (count: number) => `${count} 个待处理的配对请求`,
    groupConnected: '已连接',
    groupConfiguredOffline: '已配置但离线',
    groupAvailable: '可用',
    searchPlaceholder: '搜索频道…',
    searchEmpty: '没有匹配的频道',
    advancedChannels: '更多高级渠道',
    stateLabel: '状态',
    stateConnected: '已连接',
    stateDisabled: '已停用',
    stateText: {
      connected: '已连接',
      not_configured: '未配置',
      pending_restart: '待重启生效',
      gateway_stopped: '网关未运行',
      startup_failed: '启动失败',
      disabled: '已停用',
      fatal: '错误',
    } as Record<string, string>,
    needsSetup: '需要设置',
    gatewayStopped: '网关未运行',
    requiredFields: '必填',
    feishuStart: '扫码创建机器人',
    existingBot: '使用已有应用',
    manualBot: '填写已有机器人凭据',
    botStart: '扫码连接机器人',
    botFailed: '连接未完成。请先到平台核对是否已创建机器人。已有机器人可在下方填写凭据。',
    dingtalkLogin:
      '用钉钉扫码。注册页可能显示 OpenClaw，请核对组织和权限。创建机器人可能需要管理员审批，在 Oria 取消不会撤销平台上的操作。',
    wecomLogin:
      '用企业微信扫码设置智能机器人，请核对企业和权限。取消不会删除已创建的机器人。请勿分享二维码。',
    qqbotLogin: '用 QQ 扫码创建或绑定机器人，确认前请核对账号。在 Oria 取消不会解除 QQ 端的绑定。',
    botConfirm: (id: string, platform: 'qqbot' | 'dingtalk' | 'wecom') => {
      const [bot, owner] = id.split('/');
      if (platform === 'qqbot' && owner)
        return `请核对 QQ 机器人 ${bot} 和扫码用户 ${owner}。保存后只允许该用户私信，群聊关闭。`;
      const name = { qqbot: 'QQ 机器人', dingtalk: '钉钉应用', wecom: '企业微信机器人' }[platform];
      return `请核对${name} ${bot}。保存后，私信须先批准配对请求，群聊关闭。`;
    },
    feishuLogin:
      '在飞书或 Lark 扫码确认后，会在组织内新建机器人应用，可能需要管理员审批。在 Oria 取消不会删除已创建的应用。这里只接入消息，文档访问需另外授权。',
    feishuConfirm: (id: string) => {
      const [domain, app, owner] = id.split('/');
      return `请核对${domain === 'lark' ? ' Lark' : '飞书'}应用 ${app} 和创建者 ${owner}。保存后只允许该创建者私信机器人，群聊关闭。`;
    },
    telegramLogin: '使用 Telegram 扫码，通过第三方托管的设置服务创建机器人（需联网）。',
    useBotToken: '已有机器人？使用令牌',
    manualSetup: '手动设置',
    qrSetup: '扫码',
    weixinLogin: '使用个人微信扫码授权腾讯 iLink，保留已有访问设置。',
    whatsappLogin:
      '仅用于首次绑定个人账号。获取二维码会启动本机 Baileys 网桥。请在 WhatsApp 的「已关联设备」中扫码，关联后设备可读取消息。保存后只响应发给自己的消息。扫码后若取消或失败，请在手机上移除该设备。',
    whatsappMissing:
      'WhatsApp 网桥不可用。请安装或修复包含内置或托管 Node.js 20+、WhatsApp 网桥依赖和 aiohttp 的 Oria Core，再重试。',
    whatsappUnavailable: '暂时无法扫码。请安装或修复包含 WhatsApp 网桥的 Oria Core，然后刷新。',
    whatsappError: '配对未完成。请检查网络及已有的 WhatsApp 会话。扫码仅适用于尚未配置的频道。',
    whatsappVerifying: '设备已关联，正在核对密钥…',
    whatsappConfirm: (id: string) => `请核对 WhatsApp 号码 +${id}。保存后仅允许该号码与自己对话。`,
    loginStart: '获取二维码',
    loginRetry: '重试',
    loginPreparing: '正在获取临时二维码…',
    loginQr: '临时授权二维码',
    loginScan: '请扫码并在手机上确认。请勿分享二维码。',
    loginScanned: '已扫码，请在手机上确认。',
    loginConfirm: (id: string, telegram: boolean) =>
      telegram
        ? `创建机器人的 Telegram 用户 ID 为 ${id}。保存时保留已有允许名单，若尚未设置则添加该用户。`
        : `请核对微信机器人账号 ${id}。新账号默认需要审批私信，群聊默认关闭。`,
    loginSave: '保存并启用',
    loginSaved: '已保存。请补齐缺少的组件并重启频道以连接。',
    loginCancel: '取消',
    loginExpired: '授权已过期，请重新获取二维码。',
    loginError: '授权未完成。请刷新频道后重试，或在下方手动设置。',
    loginDraft: '有未保存的手动设置，请先保存或清空输入。',
    sdkAfterScan: '扫码保存后，还需确认安装频道组件才能连接。',
    loginOpen: '打开 Telegram',
    loginOpenError: '无法打开 Telegram，请使用手机扫码。',
    tokenPage: '获取机器人令牌',
    slackApps: '打开 Slack 应用管理',
    tokenPageError: '无法打开网页，请复制网址到浏览器。',
    feishuWebhook: 'Webhook 验签与加密',
    feishuWebhookHint:
      '默认使用 WebSocket 长连接，可跳过本项。使用 Webhook 时需填写 Encrypt Key 或 Verification Token。',
    recommendedFields: '推荐',
    advancedFields: '高级',
    showAdvanced: '展开高级字段',
    hideAdvanced: '收起高级字段',
    configuredValue: '已有已配置的值。',
    clearField: (label: string) => `清除${label}`,
    save: '保存频道',
    saved: '频道已更新。',
    sdkMissing: (packages: string) => `该频道需要安装以下组件：${packages}。`,
    sdkSetupFirst: '请先填好必填的凭据，再安装组件。',
    installAndConnect: '安装组件并连接',
    installingSdk: '正在安装组件…',
    installError: '频道组件安装失败，请重试。',
    test: '测试频道',
    tested: '频道测试通过。',
    restart: '重启频道',
    restartHint: '需要重启后新凭据才会生效。',
    enable: '启用',
    disable: '停用',
    pendingPairingsSection: '待处理配对',
    approvedPairingsSection: '已批准用户',
    pairingApprove: '批准',
    pairingRevoke: '撤销',
    pairingApproved: '配对已批准。',
    pairingRevoked: '配对已撤销。',
    mutationError: '频道操作失败。',
    emptyFields: '该平台没有可配置的字段。',
    noPlatformSelected: '选择一个频道进行配置。',
  },
} as const;

export type ChannelsCopy = (typeof channelsCopy)[keyof typeof channelsCopy];
