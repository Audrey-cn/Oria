import type { CompanionRemoteOs, CompanionSetupGuide } from '../../shared/companion-screen';

export function companionVncSetup(
  os: CompanionRemoteOs,
  port: number,
  wslDistro?: string
): CompanionSetupGuide {
  switch (os) {
    case 'windows':
      return {
        command: `& "$env:ProgramFiles\\TigerVNC Server\\winvnc4.exe" LocalHost=1 PortNumber=${port} SecurityTypes=VncAuth`,
        instructions: [
          'On the Windows companion, install the TigerVNC Windows package with “winvnc” in its filename. Select the server component and leave automatic service startup and firewall exceptions disabled.',
          `Run the command in PowerShell in the desktop session to share. Older installs use the TigerVNC folder. In the server tray icon’s Options → Authentication, configure a VNC password, then reconnect to port ${port} in Oria.`,
        ],
        instructionsZh: [
          '在 Windows 副主机上安装文件名含有 winvnc 的 TigerVNC 安装包。选择服务端组件，关闭服务自动启动，并保持防火墙入站例外关闭。',
          `在要共享的桌面会话中打开 PowerShell 并运行命令。旧版安装目录名为 TigerVNC。在服务端托盘图标的「选项 → 身份验证」中设置 VNC 密码，然后在 Oria 中重新连接端口 ${port}。`,
        ],
      };
    case 'linux': {
      const auth = `-rfbport ${port} -SecurityTypes VncAuth -PasswordFile "$HOME/.vnc/oria-passwd"`;
      return {
        command: `if [ -n "$DISPLAY" ]; then x0vncserver -display "$DISPLAY" -localhost -interface 127.0.0.1 ${auth}; else tigervncserver -localhost yes ${auth}; fi`,
        instructions: [
          ...(wslDistro !== undefined
            ? [`Run these commands inside WSL (${wslDistro || 'default distribution'}).`]
            : []),
          'For an existing X11 desktop (such as Ubuntu, XFCE, or Omarchy), install TigerVNC x0vncserver and vncpasswd. On a headless Debian/Ubuntu or WSL host, XFCE (xfce4) is recommended (or Openbox + tint2 for minimal memory), along with tigervnc-standalone-server and tigervnc-tools.',
          'Create the password file with mkdir -p -m 700 ~/.vnc && vncpasswd ~/.vnc/oria-passwd. Run the command below in that session and reconnect in Oria.',
          `For a Wayland desktop, use a VNC server compatible with your compositor, require a password, and bind it to 127.0.0.1:${port}.`,
        ],
        instructionsZh: [
          ...(wslDistro !== undefined
            ? [`请在 WSL 发行版（${wslDistro || '默认发行版'}）中运行以下命令。`]
            : []),
          '如需共享现有 X11 桌面（如 Ubuntu、XFCE 或 Omarchy），请安装 TigerVNC 的 x0vncserver 和 vncpasswd。无显示器的 Debian/Ubuntu 或 WSL 主机推荐安装 XFCE（xfce4，轻量完整；小内存可选 Openbox + tint2），并安装 tigervnc-standalone-server 与 tigervnc-tools。',
          '运行 mkdir -p -m 700 ~/.vnc && vncpasswd ~/.vnc/oria-passwd 创建密码文件。在同一会话中运行下方命令，然后在 Oria 中重新连接。',
          `如使用 Wayland，请选择支持当前合成器的 VNC 服务，启用密码验证，并绑定到 127.0.0.1:${port}。`,
        ],
      };
    }
    case 'darwin':
      return {
        command: '',
        instructions: [
          'On the companion Mac, open System Settings → General → Sharing and enable Screen Sharing (if it shows a yellow notice that Remote Management controls it, open Remote Management instead).',
          'Click the ⓘ button next to Screen Sharing (or Remote Management) → Computer Settings… → enable “VNC viewers may control screen with password” and set a VNC password.',
          `Reconnect in Oria (port ${port}) and enter that VNC password once. OS sleep and lock-screen settings remain under your own macOS System Settings.`,
        ],
        instructionsZh: [
          '在 Mac 副主机上打开「系统设置 → 通用 → 共享」，开启「屏幕共享」（若提示“此服务正由远程管理服务控制”，则直接进入下方的「远程管理」）。',
          '点击「屏幕共享」（或「远程管理」）右侧的 ⓘ →「电脑设置…」→ 勾选「VNC 显示程序可以使用密码控制屏幕」并设置 VNC 密码。',
          `回到 Oria 重新连接（端口 ${port}）并输入一次该 VNC 密码即可（可勾选本机加密记住）。设备自身的睡眠与锁屏策略由你的 macOS 系统设置独立管理。`,
        ],
      };
    default:
      return {
        command: '',
        instructions: [
          `On the companion, configure a password-protected VNC server for the desktop you want to share. Bind it to 127.0.0.1:${port}, then reconnect in Oria.`,
        ],
        instructionsZh: [
          `请在副主机上为要共享的桌面配置启用密码验证的 VNC 服务，绑定到 127.0.0.1:${port}，然后在 Oria 中重新连接。`,
        ],
      };
  }
}
