import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { Button, SettingsCard } from '../../../shared/ui';

interface Props {
  zh: boolean;
  hasConfiguredHosts: boolean;
  onGuide?: (prompt: string) => void;
}

const installCommand =
  'git clone https://github.com/Audrey-cn/omarchy-android.git && cd omarchy-android && ./install.sh';
const probeCommand =
  'uname -a; (getconf _PHYS_PAGES && getconf PAGE_SIZE) 2>/dev/null; docker --version 2>/dev/null';
const chip =
  'rounded-full! aria-pressed:border-accent/50 aria-pressed:bg-accent/10 aria-pressed:text-text-100';

export function BotComputerQuickStartCards({ zh, hasConfiguredHosts, onGuide }: Props) {
  const [open, setOpen] = useState(!hasConfiguredHosts);
  const userToggled = useRef(false);
  useEffect(() => {
    if (!userToggled.current) setOpen(!hasConfiguredHosts);
  }, [hasConfiguredHosts]);
  const [guideOpen, setGuideOpen] = useState(false);
  const [style, setStyle] = useState<'gnome-clean' | 'omarchy'>('gnome-clean');
  const [profiles, setProfiles] = useState<string[]>([]);
  const [copied, setCopied] = useState<'probe' | 'install' | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const startGuide = (prompt: string) => {
    if (onGuide) onGuide(prompt);
    else window.dispatchEvent(new CustomEvent('oria:start-task', { detail: { prompt } }));
  };
  const copy = async (text: string, kind: 'probe' | 'install') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      setCopyFailed(false);
    } catch {
      setCopied(null);
      setCopyFailed(true);
    }
  };
  const profileOptions = [
    ['browser', zh ? '浏览器' : 'Browser'],
    ['devtools', zh ? '开发工具' : 'Dev tools'],
    ['docs-rpe', zh ? '文档与表格' : 'Docs & Tables'],
    ['always-on', zh ? '常驻保活' : 'Always on'],
  ];

  return (
    <section
      className="flex min-w-0 flex-col gap-3"
      aria-label={zh ? 'Bot Computer 快速部署' : 'Bot Computer quick start'}
    >
      <SettingsCard>
        <Button
          variant="ghost"
          className="h-auto! min-h-14 w-full justify-between! rounded-none! px-4! py-3 text-left focus-visible:outline-offset-[-2px]!"
          aria-expanded={open}
          onClick={() => {
            userToggled.current = true;
            setOpen(!open);
          }}
        >
          {zh ? '快速部署 Bot Computer' : 'Deploy a Bot Computer'}
          <ChevronDown size={16} aria-hidden="true" className={open ? 'rotate-180' : ''} />
        </Button>
      </SettingsCard>
      {open && (
        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
          <SettingsCard className="flex min-w-0 flex-col gap-4 p-4">
            <div>
              <h3 className="text-sm font-medium text-text-100">
                {zh ? '部署 Docker 纯净环境' : 'Deploy Clean Docker Environment'}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-text-400">
                {zh
                  ? 'Win / Mac / Linux 通用 · 自动探测配置与内存 · 容器隔离不碰主机'
                  : 'Windows / Mac / Linux · Detect configuration and memory · Isolated container'}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-xs text-text-400">{zh ? '桌面风格' : 'Desktop style'}</span>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="subtle"
                  size="sm"
                  className={chip}
                  aria-pressed={style === 'gnome-clean'}
                  onClick={() => setStyle('gnome-clean')}
                >
                  {zh ? 'GNOME 极简风' : 'GNOME clean'}
                </Button>
                <Button
                  variant="subtle"
                  size="sm"
                  className={chip}
                  aria-pressed={style === 'omarchy'}
                  onClick={() => setStyle('omarchy')}
                >
                  {zh ? 'Omarchy 极客风' : 'Omarchy'}
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-xs text-text-400">
                {zh ? '轻量配置' : 'Lightweight profiles'}
              </span>
              <div className="flex flex-wrap gap-2">
                {profileOptions.map(([id, label]) => (
                  <Button
                    key={id}
                    variant="subtle"
                    size="sm"
                    className={chip}
                    aria-pressed={profiles.includes(id)}
                    onClick={() =>
                      setProfiles((current) =>
                        current.includes(id)
                          ? current.filter((item) => item !== id)
                          : [...current, id]
                      )
                    }
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="mt-auto flex flex-wrap gap-2">
              <Button
                variant="primary"
                onClick={() =>
                  startGuide(
                    zh
                      ? `请引导我部署 Docker Bot-Computer。先探测宿主机系统、Docker 配置和可用内存，解释部署方案并在操作前征得确认。桌面风格：${style}；配置 profiles：${profiles.join(', ') || 'none'}。完成后帮我配置 SSH 和桌面连接。`
                      : `Guide me through the Docker Bot-Computer flow. First inspect the host OS, Docker configuration and available memory, explain the plan and ask before making changes. Desktop style: ${style}; profiles: ${profiles.join(', ') || 'none'}. Then help configure SSH and desktop access.`
                  )
                }
              >
                {zh ? '让 Oria 引导部署' : 'Let Oria guide deployment'}
              </Button>
              <Button variant="secondary" onClick={() => void copy(probeCommand, 'probe')}>
                {copied === 'probe'
                  ? zh
                    ? '已复制'
                    : 'Copied'
                  : zh
                    ? '复制宿主机探测命令'
                    : 'Copy host probe command'}
              </Button>
            </div>
          </SettingsCard>
          <SettingsCard className="flex min-w-0 flex-col gap-4 p-4">
            <div>
              <h3 className="text-sm font-medium text-text-100">
                {zh ? '部署旧手机口袋服务器' : 'Old Android Pocket Server'}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-text-400">
                {zh
                  ? '闲置 8G/16G 安卓手机或平板 · 约 3W 静音插电 · 自带电池可短时供电'
                  : 'Spare 8 GB / 16 GB Android phone or tablet · Quiet, around 3 W plugged in · Battery backup'}
              </p>
            </div>
            <Button
              variant="secondary"
              className="self-start"
              aria-expanded={guideOpen}
              onClick={() => setGuideOpen(!guideOpen)}
            >
              {zh ? '查看 4 步离线指南' : 'View 4-step offline guide'}{' '}
              <ChevronDown
                className={`ml-1 transition-transform ${guideOpen ? 'rotate-180' : ''}`}
                size={14}
                aria-hidden="true"
              />
            </Button>
            {guideOpen && (
              <ol className="flex list-decimal flex-col gap-3 pl-5 text-xs leading-relaxed text-text-300">
                <li>
                  <strong>{zh ? '安装 Android Omarchy' : 'Install Android Omarchy'}</strong>
                  <p>
                    {zh
                      ? '在 Termux 中准备 Ubuntu ARM64，复制并运行安装命令：'
                      : 'In Termux, set up Ubuntu ARM64 with the install command:'}
                  </p>
                  <code className="block break-all text-text-400">{installCommand}</code>
                  <Button
                    variant="secondary"
                    className="mt-2"
                    onClick={() => void copy(installCommand, 'install')}
                  >
                    {copied === 'install'
                      ? zh
                        ? '已复制'
                        : 'Copied'
                      : zh
                        ? '复制安装命令'
                        : 'Copy install command'}
                  </Button>
                </li>
                <li>
                  <strong>{zh ? '手机防休眠必做设置' : 'Keep the phone awake'}</strong>
                  <p>
                    {zh
                      ? '开发者选项开启充电常亮、后台加锁、电池优化设为无限制、开启所需权限；建议开启 80% 充电保护。'
                      : 'Enable stay awake while charging in developer options, lock the app in the background, set battery use to unrestricted and grant required permissions. Consider 80% charge protection.'}
                  </p>
                </li>
                <li>
                  <strong>
                    {zh ? '开启 Tailscale 异地/局域网组网' : 'Connect with Tailscale'}
                  </strong>
                  <p>
                    {zh
                      ? '无需公网 IP，获取 100.x 内网地址。'
                      : 'Connect remotely or locally without a public IP; obtain the 100.x private address.'}
                  </p>
                </li>
                <li>
                  <strong>
                    {zh ? '进入常驻模式并连接 Oria' : 'Start server mode and connect Oria'}
                  </strong>
                  <p>
                    {zh
                      ? '运行 ./scripts/home-server-mode.sh --with-vnc 进入纯黑低亮常驻屏；在 Oria 填入 IP 直连 SSH，并使用 127.0.0.1:5901 连接桌面。'
                      : 'Run ./scripts/home-server-mode.sh --with-vnc for a black low-brightness screen. Enter the IP in Oria for SSH and use 127.0.0.1:5901 for the desktop.'}
                  </p>
                </li>
              </ol>
            )}
            <div className="mt-auto flex flex-wrap gap-2">
              <Button
                variant="primary"
                onClick={() =>
                  startGuide(
                    zh
                      ? '请引导我将旧安卓手机配置为 Android Omarchy 口袋服务器，检查防休眠设置，使用 Tailscale 组网，并帮助我在 Oria 中配置 SSH 和桌面连接。操作前先说明并征求确认。'
                      : 'Help me connect an old Android phone as an Android Omarchy pocket server. Check its anti-sleep settings, connect it with Tailscale, and configure SSH and desktop access in Oria. Explain changes and ask before applying them.'
                  )
                }
              >
                {zh ? '让 Oria 帮我接入' : 'Let Oria connect it'}
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  window.electronAPI?.openExternalUrl
                    ? void window.electronAPI.openExternalUrl(
                        'https://github.com/Audrey-cn/omarchy-android'
                      )
                    : void window.open(
                        'https://github.com/Audrey-cn/omarchy-android',
                        '_blank',
                        'noopener,noreferrer'
                      )
                }
              >
                GitHub <ExternalLink className="ml-1" size={12} aria-hidden="true" />
              </Button>
            </div>
          </SettingsCard>
        </div>
      )}
      {copyFailed && (
        <p role="alert" className="text-xs text-warning">
          {zh ? '复制失败，请手动复制命令。' : 'Copy failed. Please copy the command manually.'}
        </p>
      )}
    </section>
  );
}
