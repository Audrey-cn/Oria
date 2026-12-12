# Android Omarchy 口袋 Bot-Computer / Pocket Bot-Computer

把闲置的 ARM64 Android 手机或平板变成 Oria 的常驻远程电脑：运行 [Audrey-cn/omarchy-android](https://github.com/Audrey-cn/omarchy-android)，通过 SSH 隧道访问本机 VNC，无需 Docker。目标是约 **3 W、静音、内置电池 UPS、24×7**；功耗和持续在线能力取决于设备、负载及 OEM 后台策略，请实测。

Reuse an idle ARM64 Android phone or tablet running Omarchy Android as an always-on Oria computer. SSH tunnels carry loopback VNC; Docker is unnecessary. Aim for **~3 W, silent operation, battery-backed UPS and 24/7 availability**. Measure actual power and uptime on your device; these are targets, not guarantees.

## 1. 硬件与供电 / Hardware and power

- **8 GB RAM** 适合轻量浏览器和终端；**16 GB** 更适合多标签页和开发工具。先按上游安装指南完成 Omarchy 并确认桌面可用。 / Use 8 GB for light browser/terminal work, or 16 GB for more tabs and developer tools. Install Omarchy using the upstream guide and confirm its desktop works first.
- 使用可靠电源、保持通风；支持时启用 **80% 充电上限或旁路供电**。电池可跨越短时断电，但不能保证网络不断；请测试拔电恢复。 / Use a reliable charger and ventilation; enable an **80% charge limit or bypass charging** if supported. Test unplugging and reconnecting power; battery backup does not preserve your router's connectivity.

## 2. 防休眠 OEM 清单 / OEM anti-sleep checklist

对 Omarchy Android、Termux（若使用）和 Tailscale 逐项检查；不同品牌设置名可能不同。 / Apply these to Omarchy Android, Termux (if used), and Tailscale; OEM labels vary.

- 开发者选项 → **充电时保持唤醒**。 / Developer options → **Stay awake while plugged in**.
- 最近任务中锁定应用，不被一键清理。 / Lock apps in Recents so “clear all” leaves them running.
- 电池 → **不受限制**，关闭该应用的省电优化。 / Battery → **Unrestricted**; disable app battery optimization.
- 开启自启动、后台运行及所需的全部权限（包括通知、网络、VPN 授权）。 / Enable auto-start, background activity, and all required permissions, including notifications, network access, and VPN consent.
- Termux 可执行 `termux-wake-lock`；重启后重新检查服务与 OEM 设置。 / In Termux, use `termux-wake-lock` when available; recheck services and OEM settings after reboot.

可选：Android 12+ 若后台子进程被 Phantom Process Killer 杀掉，在已授权 USB 调试的电脑上执行，并重新检查当前值： / Optional: if Android 12+ kills background child processes, run from an authorized ADB computer and verify:

```sh
adb shell device_config put activity_manager max_phantom_processes 2147483647
adb shell device_config get activity_manager max_phantom_processes
```

部分较新系统还支持 `adb shell settings put global settings_enable_monitor_phantom_procs false`。支持情况和持久性取决于 ROM；这不替代上述清单。参考 [Termux 项目的讨论](https://github.com/termux/termux-app/issues/3506)。 / Some newer systems also support that settings command. ROM support and persistence vary; this does not replace the checklist. See the linked Termux discussion.

## 3. Tailscale 零配置联网 / Zero-config networking

在手机安装 [Android Tailscale 应用](https://tailscale.com/docs/install/android)，允许 VPN，连接后让 Oria 所在电脑加入同一 tailnet；访问策略需允许该电脑连接手机的 SSH 端口。无需路由器端口映射。在 Android 应用中复制手机的 `100.x.y.z` 地址；同一 LAN 也可直接用手机的局域网 IP。

Install the Android Tailscale app, approve its VPN, and join the Oria computer to the same tailnet. Allow the phone's SSH port in tailnet access policies. No router port forwarding is needed. Copy the phone's `100.x.y.z` address from the app, or use its LAN IP locally.

可选：Termux/proot 中若已配置可访问自身 tailscaled 的 CLI，可运行： / Optional: if a Termux/proot CLI can reach its own configured tailscaled, run:

```sh
tailscale ip -4
```

[CLI 文档](https://tailscale.com/docs/reference/tailscale-cli)说明 `-4` 仅返回 IPv4。Android VPN 应用和 Linux CLI 不共享 daemon；只装 Android 应用时，Oria 的 CLI 探测可能为空，手填应用显示的 IP 即可。无 root 的 proot 运行独立 daemon 通常需 userspace networking，普通 SSH 监听不会自动经其代理对外开放；优先使用 Android 应用。

The CLI's `-4` flag returns IPv4 only. The Android VPN app does not share a daemon with a Linux CLI. An empty CLI probe is expected for app-only setups: enter the app's IP manually. A separate rootless proot daemon generally needs userspace networking and explicit inbound forwarding for SSH; prefer the Android app.

## 4. 家庭服务器模式 / Home server mode

在 **omarchy-android 的仓库目录**、该版本要求的 Termux/宿主环境中运行（不是 Oria 仓库）： / From the **omarchy-android checkout**, in the Termux/host environment required by that version (not the Oria checkout):

```sh
cd /path/to/omarchy-android
test -f scripts/home-server-mode.sh && bash scripts/home-server-mode.sh
```

使用提供此脚本的分支/版本；如果文件不存在，先核对上游分支与说明。本文未验证其当前发布可用性或命令行参数。服务器模式应提供纯黑、低亮 OLED 状态屏、`sshd` 以及仅监听 **127.0.0.1:5901** 的 VNC。保持状态屏前台，先确认服务实际启动；OLED 黑色像素可降低屏幕耗电，LCD 不具备同样效果。

Use a branch/version that includes this script; if absent, check upstream branch instructions. Its current release availability and CLI options have not been verified here. Server mode should provide a pure-black, dim OLED status screen, `sshd`, and VNC listening only on **127.0.0.1:5901**. Keep the status screen foreground and verify services actually start. Black OLED pixels reduce display power; LCD behavior differs.

在运行服务的环境中用 `ss -ltn` 检查监听地址；SSH 用户和端口以启动输出为准（Termux 常用 8022，Linux sshd 常用 22）。SSH 登录的环境必须能访问该 VNC loopback。为 SSH 配置公钥，并设置 VNC 密码；不要把 5901 暴露到公网或 `0.0.0.0`。

Check listeners with `ss -ltn` in the service environment. Use the reported SSH user/port (commonly 8022 for Termux, 22 for Linux sshd). The SSH login environment must reach that VNC loopback. Configure an SSH public key and a VNC password; keep port 5901 off public interfaces.

## 5. 连接 Oria / Connect Oria

在 Oria 的 **SSH Host Settings / SSH 主机设置** 中添加设备；Bot-Computer 设备窗口的高级设置可填写连接信息： / Add the device in **SSH Host Settings**; connection fields are available in the Bot-Computer device dialog's advanced settings:

| 字段 / Field    | 值 / Value                                                            |
| --------------- | --------------------------------------------------------------------- |
| Host            | 手机 LAN IP 或 Tailscale IP / Phone LAN or Tailscale IP               |
| SSH user        | 服务实际用户 / Actual SSH service user                                |
| SSH port        | 启动输出中的端口 / Port reported at startup                           |
| SSH key         | Oria 电脑上对应的私钥路径 / Matching private key on the Oria computer |
| Remote VNC port | `5901`                                                                |
| VNC password    | 服务端配置的密码 / Password configured on the server                  |

保存并连接。Oria 经 SSH 转发远端 `127.0.0.1:5901`；Host 填手机 IP，不能填 Oria 自己的 `127.0.0.1`。探测识别 Android Omarchy 后会建议 `android-omarchy-direct`，Docker 部署入口显示直接连接指引；不会为手机创建 Docker 容器。

Save and connect. Oria tunnels the remote `127.0.0.1:5901` through SSH. Host must be the phone's IP, not Oria's own loopback. When detected, Android Omarchy recommends `android-omarchy-direct`; Docker deployment shows direct-connection guidance.

连不上时依次检查：Tailscale 在线及策略 → SSH 用户/端口/密钥 → SSH 环境可达的 loopback VNC → OEM 后台限制。试一次拔电、网络切换及重启后的重连，再作为常驻设备使用。 / Troubleshoot in order: Tailscale connectivity/policy → SSH user/port/key → VNC loopback reachable from SSH → OEM background restrictions. Test reconnection after unplugging, switching networks, and rebooting before relying on unattended operation.
