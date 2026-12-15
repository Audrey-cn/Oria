# Android Omarchy 口袋 Bot-Computer / Pocket Bot-Computer

把 ARM64 安卓设备上的 [Omarchy 桌面](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/initial-install.md)接入 Oria。先验证 SSH，再按需启用 VNC。约 3 W 仅为轻载估算，请[测量实际功耗并检查锁屏后能否重连](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/always-on-home-server.md#锁屏重连测试)。

Connect Oria to [Omarchy Android](https://github.com/Audrey-cn/omarchy-android). Check SSH first, then enable VNC if needed. The 3 W figure is a light-load estimate. [Measure power and test reconnection](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/always-on-home-server.md#lock-screen-test) on your device.

## 1. 先在手机上启动桌面 / Start the desktop on the phone

按[安装指南](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/initial-install.md#新用户首次安装)装好一体 App，打开 Sway 终端。用 `cat /etc/os-release` 核对 Ubuntu，用 `omarchy-component-update status --json` 查看已安装的桌面组件。如果找不到启动器，请先阅读[组件更新说明](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/component-updates.md)。已有 Termux 源码环境的读者可以直接看第 4 节。

Follow the [installation guide](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/initial-install.md#english). In the Sway terminal, check Ubuntu with `cat /etc/os-release` and the installed component with `omarchy-component-update status --json`. If the launcher is missing, check [component updates](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/component-updates.md#english). If already using a separate Termux checkout, see section 4.

## 2. 记录供电与屏幕状态 / Record power and screen state

先在亮屏时测试。记下网络、充电状态及系统后台限制。锁屏复测时保持这些条件不变，确认屏幕确实熄灭。部分设备充电时会保持亮屏。若后台进程被暂停，请按[设备排查指南](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/always-on-home-server.md#简体中文)逐项复核。

Start with the display on. Record network, charging and background restrictions. Keep these conditions unchanged during the lock test and confirm the screen is off. Charging can keep some displays awake. If the session stalls, use the [device checklist](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/always-on-home-server.md#english).

[Redmi Note 12 Turbo 实测](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/reports/two-device-20261215.md#usb-ssh)中，Android 15 手机接电，锁定并熄屏 623 秒后仍能通过 USB 新建 SSH 连接。验收包的临时服务只监听本机。用 Oria 连接时，请在实际使用的网络上另测 SSH 和 VNC。

In the [Redmi Note 12 Turbo test](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/reports/two-device-20261215.md#usb-ssh), a plugged-in Android 15 phone accepted a fresh SSH connection over USB after 623 seconds asleep and locked. The isolated test server listened only on loopback. Check SSH and VNC separately from Oria on your own network.

## 3. 选择网络 / Choose a network

在可信局域网内可直接用手机的局域网地址。跨网时，若使用 [Android Tailscale](https://tailscale.com/docs/install/android)，让手机和 Oria 电脑加入同一网络，并确保访问策略允许选定的 SSH 端口。用手机应用显示的地址。独立的 Ubuntu 用户态 Tailscale 节点有自己的地址和登录流程。两者不能混用。

Use the phone’s address on a trusted LAN. For remote access with the Android Tailscale app, join the same tailnet on the Oria computer and allow the selected SSH port in the access policy. Use the address shown in the phone app. A userspace Tailscale node in Ubuntu has its own address and sign-in flow.

## 4. 选择连接环境 / Choose the remote environment

| 环境 / Environment                                  | 只读检查 / Status only                       | 远程画面 / Display                                          |
| --------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------- |
| 一体 App 的 Ubuntu 终端 / Ubuntu in the app         | `omarchy-pocket-server --dry-run`            | WayVNC 共享当前 Sway 桌面 / Shares the running Sway session |
| 另装 Termux 的仓库根目录 / Separate Termux checkout | `bash scripts/home-server-mode.sh --dry-run` | TigerVNC 提供独立会话 / Separate TigerVNC session           |

使用 OpenSSH 时，先按 [Omarchy 连接指南](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/always-on-home-server.md#简体中文)配置公钥和所选环境的 VNC 认证。默认 OpenSSH 端口为 `8022`，VNC 默认关闭。只用 SSH 时去掉 `--dry-run`。需要桌面时将它换成 `--with-vnc`，通过 SSH 隧道连接远端回环地址 `127.0.0.1:5901`。Android Tailscale 应用和 guest 的 `--with-tailscale` 是两条路线。后者使用 Tailscale SSH 端口 `22`，需单独登录。

For OpenSSH, follow the [connection guide](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/always-on-home-server.md#english) to set up public keys and VNC authentication. For OpenSSH alone, remove `--dry-run`. The default port is `8022`. For desktop access, replace that flag with `--with-vnc` and tunnel the remote loopback port `127.0.0.1:5901` over SSH. VNC is off by default. The separate guest `--with-tailscale` mode uses Tailscale SSH on port `22` and needs its own login.

保持启动器运行。重启手机后，重新打开相同环境，按需恢复 VPN，启动服务并在 Oria 中重新连接。看到 `RFB 003.008` 说明服务有响应，还需确认登录、画面与键盘输入。

Leave the launcher running. After a reboot, reopen the same environment, reconnect the VPN if used, restart the launcher and reconnect in Oria. An `RFB 003.008` greeting confirms a response. Check login, display and keyboard input separately.

## 5. 连接 Oria / Connect Oria

先在 Oria 所在电脑上确认主机指纹，验证 SSH 能无交互登录。打开 **连接副主机** 或 **管理副主机**，展开 **高级设置**。此路线无需部署 Docker。

Verify the host fingerprint on the Oria computer and check that SSH can sign in without interactive prompts. Open **Connect companion** or **Manage companion**, then **Advanced settings**. This route needs no Docker deployment.

| 字段 / Field                    | 填写内容 / Value                                                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 主机 / Host                     | 手机局域网或 Android Tailscale 地址。使用 guest Tailscale SSH 时选 guest 节点地址。 / Phone LAN or Android Tailscale IP. For guest Tailscale SSH use the guest node’s IP.                    |
| SSH 用户 / SSH user             | 目标环境中 `id -un` 显示的用户 / The user reported by `id -un` in the target environment                                                                                                     |
| SSH 端口 / SSH port             | 以启动器输出为准。OpenSSH 默认 `8022`，guest Tailscale SSH 用 `22`。 / Check the launcher output. OpenSSH defaults to `8022`, guest Tailscale SSH uses `22`.                                 |
| SSH 密钥路径 / SSH key path     | 可选。按需指定电脑上的私钥路径。Tailscale SSH 遵循节点策略。 / Optional local private key path. Tailscale SSH follows the tailnet policy.                                                    |
| 远程 VNC 端口 / Remote VNC port | 按手机启动器填写，默认 `5901`。若 Oria 预填 `5900`，请核对。 / Match the phone’s VNC port, normally `5901`. Check any preset of `5900`.                                                      |
| VNC 密码 / VNC password         | 仅供本次连接。按提示提供 VNC 凭据，WayVNC 可能还需要共享用户名。 / For this connection only. Enter the configured VNC credentials when prompted, including the WayVNC username if requested. |

Oria 通过 SSH 自动建立隧道，访问手机端的回环地址。桌面不可用时，先确认手机启动器已启用 `--with-vnc`，再分别核对 SSH 登录、VNC 认证、画面与键盘输入。最后进行[十分钟锁屏重连测试](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/always-on-home-server.md#锁屏重连测试)。

Oria creates the SSH tunnel to the phone’s loopback address. If the desktop is unavailable, check that the launcher is running with `--with-vnc`. Verify SSH login, VNC authentication, a visible desktop and keyboard input separately. Finish with the [ten-minute lock-screen test](https://github.com/Audrey-cn/omarchy-android/blob/main/docs/always-on-home-server.md#lock-screen-test).
