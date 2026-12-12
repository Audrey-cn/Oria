import { useEffect, useState } from 'react';
import { Button, SettingsCard, SettingsSection } from '../../../shared/ui';
import omarchyAndroidIcon from '../../../resources/omarchy-android-icon.webp';

const commands = [
  'git clone https://github.com/Audrey-cn/omarchy-android.git && cd omarchy-android && ./install.sh',
  './scripts/home-server-mode.sh --with-vnc',
  'adb shell "/system/bin/device_config put activity_manager max_phantom_processes 2147483647"',
];

export function PocketServerSettingsSection({
  language,
  onGuide,
}: {
  language: 'zh' | 'en';
  onGuide?: (prompt: string) => void;
}) {
  const zh = language === 'zh';
  const [copied, setCopied] = useState<number | null>(null);
  const [copyError, setCopyError] = useState(false);
  useEffect(() => {
    if (copied === null) return;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const steps = zh
    ? [
        [
          '安装 Omarchy Android',
          '支持独立 App com.omarchy.android，或使用 Termux + Ubuntu ARM64。',
        ],
        [
          '手机防休眠必做清单',
          '开发者选项开启「充电时不锁定屏幕」；在最近任务中后台加锁；电池优化设为「无限制」，允许自启动并授予全权限。建议开启 80% 充电保护或使用旁路供电。',
        ],
        ['开启 Tailscale 异地/局域网组网', '无需公网 IP，Tailscale 自动分配 100.x.y.z 内网地址。'],
        [
          '启动常驻模式',
          '运行 ./scripts/home-server-mode.sh --with-vnc，进入纯黑低亮防烧屏状态页；在 Oria 中连接 SSH 和 127.0.0.1:5901 桌面。',
        ],
      ]
    : [
        [
          'Install Omarchy Android',
          'Use the standalone com.omarchy.android app or Termux + Ubuntu ARM64.',
        ],
        [
          'Prevent the phone from sleeping',
          'Enable Stay awake while charging in Developer options, lock the app in recent tasks, set battery usage to Unrestricted, allow autostart and grant all permissions. Consider 80% charge protection or bypass power.',
        ],
        [
          'Connect with Tailscale',
          'Join devices over a LAN or remotely without a public IP; Tailscale assigns a private 100.x.y.z address.',
        ],
        [
          'Start always-on mode',
          'Run ./scripts/home-server-mode.sh --with-vnc for a black, dim burn-in protection status screen; connect SSH and the 127.0.0.1:5901 desktop in Oria.',
        ],
      ];
  const guides = zh
    ? [
        '请引导我通过局域网或 Tailscale 为一台全新的 Android Omarchy 设备首次配置 SSH。先询问设备、用户名和网络情况，检查现有密钥与配置，指导安装公钥、验证主机指纹及连接，保留已有配置，并逐步排查连接问题。',
        '我已通过 SSH 连接口袋服务器。请引导我配置仅绑定 127.0.0.1:5901 的 VNC 桌面与 SSH 隧道，并配置 Tailscale 组网。先检查现有服务和配置，说明拟议变更，验证桌面和网络连接，保留已有配置。',
      ]
    : [
        'Guide me through first-time SSH pairing with a fresh Android Omarchy device over LAN or Tailscale. Ask about the device, username and network; inspect existing keys and configuration, guide public key installation, verify the host fingerprint and connection, preserve existing settings, and troubleshoot step by step.',
        'I already have SSH access to my pocket server. Guide me through configuring a VNC desktop bound only to 127.0.0.1:5901 and an SSH tunnel, plus Tailscale networking. Inspect existing services and configuration, explain proposed changes, verify desktop and network access, and preserve existing settings.',
      ];
  return (
    <div data-settings-view="pocket-server" className="flex flex-col gap-6">
      <SettingsSection>
        <SettingsCard className="flex flex-col gap-3 p-4">
          <div className="flex items-center gap-3">
            <img src={omarchyAndroidIcon} alt="Omarchy Android" className="h-12 w-12 rounded-xl" />
            <div>
              <h2 className="text-base font-medium text-text-100">Omarchy Android</h2>
              <p className="text-sm text-text-400">
                {zh
                  ? '旧安卓手机 / 平板变身 3W 静音 24×7 AI 口袋服务器'
                  : 'Turn an old Android phone or tablet into a silent 3W, 24×7 AI pocket server'}
              </p>
            </div>
          </div>
          <p className="text-sm text-text-300">
            {zh
              ? '独立移动开发机器，与 Oria Bot-Computer 协同，让你的 Bot 随时连接并使用远程桌面。'
              : 'A standalone mobile development machine for Oria Bot-Computer: give your Bot persistent access to a remote desktop.'}
          </p>
          <Button
            variant="ghost"
            className="self-start"
            onClick={() => {
              const url = 'https://github.com/Audrey-cn/omarchy-android';
              if (window.electronAPI?.openExternalUrl) void window.electronAPI.openExternalUrl(url);
              else window.open(url, '_blank', 'noopener,noreferrer');
            }}
          >
            {zh ? '在 GitHub 查看项目 ↗' : 'View project on GitHub ↗'}
          </Button>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection
        title={zh ? '四步设置与防休眠清单' : 'Four-step setup and keep-awake checklist'}
      >
        <SettingsCard className="p-4">
          <ol className="flex list-decimal flex-col gap-4 pl-5">
            {steps.map(([title, body]) => (
              <li key={title} className="text-sm text-text-300">
                <h3 className="font-medium text-text-100">{title}</h3>
                <p className="mt-1 leading-6">{body}</p>
              </li>
            ))}
          </ol>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={zh ? '快捷命令与 Agent 引导' : 'Commands and agent guidance'}>
        <SettingsCard className="flex flex-col gap-4 p-4">
          {commands.map((command, index) => (
            <div key={command} className="flex flex-col gap-2">
              <h3 className="text-sm font-medium text-text-100">
                {
                  (zh
                    ? [
                        'Termux 安装命令',
                        '常驻口袋服务器启动命令',
                        'Android 12+ 关闭幽灵进程查杀 (ADB)',
                      ]
                    : [
                        'Install in Termux',
                        'Start pocket server mode',
                        'Disable phantom process killing on Android 12+ (ADB)',
                      ])[index]
                }
              </h3>
              <code className="overflow-x-auto rounded-lg bg-control p-3 text-xs text-text-200">
                {command}
              </code>
              <Button
                variant="secondary"
                className="self-start"
                onClick={() => {
                  setCopyError(false);
                  void navigator.clipboard.writeText(command).then(
                    () => setCopied(index),
                    () => {
                      setCopied(null);
                      setCopyError(true);
                    }
                  );
                }}
              >
                {copied === index ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}
              </Button>
            </div>
          ))}
          {copyError && (
            <p role="alert" className="text-sm text-text-400">
              {zh
                ? '复制失败，请手动复制命令。'
                : 'Copy failed; select the command and copy it manually.'}
            </p>
          )}
          {onGuide && (
            <div className="flex flex-wrap gap-2">
              {guides.map((prompt, index) => (
                <Button key={prompt} variant="secondary" onClick={() => onGuide(prompt)}>
                  {
                    (zh
                      ? ['让 Oria 引导首次打通 SSH', '已连 SSH？让 Bot 打通桌面与 Tailscale']
                      : [
                          'Let Oria guide first-time SSH setup',
                          'Already connected? Set up desktop and Tailscale',
                        ])[index]
                  }
                </Button>
              ))}
            </div>
          )}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection
        title={
          zh
            ? '原生客户端兼容信息 (com.omarchy.android)'
            : 'Native client compatibility (com.omarchy.android)'
        }
      >
        <SettingsCard className="flex flex-col gap-2 p-4 text-sm text-text-300">
          <p>{zh ? '包名' : 'Package ID'}: com.omarchy.android</p>
          <p>{zh ? '默认 SSH 端口' : 'Default SSH port'}: 8022</p>
          <p>VNC: 127.0.0.1:5901</p>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
