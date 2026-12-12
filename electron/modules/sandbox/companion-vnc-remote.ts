import { wslGuard } from '../ssh/target';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { validWslDistro, type CompanionRemoteOs } from '../../shared/companion-screen';

export type RemoteVncAction = 'wake' | 'bootstrap' | 'credential';

// VncAuth stores one DES block with a fixed key. Repeating the DES key in
// 3DES ECB gives the same block and works with Node's default OpenSSL provider.
const vncKey = Buffer.from('e84ad660c4721ae0'.repeat(3), 'hex');
export function newRemoteVncCredential() {
  const password = randomBytes(6).toString('base64url');
  const cipher = createCipheriv('des-ede3', vncKey, null).setAutoPadding(false);
  return {
    password,
    encoded: Buffer.concat([cipher.update(password), cipher.final()]).toString('hex'),
  };
}

const tigerKey = String.raw`SOFTWARE\TigerVNC\WinVNC4`;
const tiger32Key = String.raw`SOFTWARE\WOW6432Node\TigerVNC\WinVNC4`;
const serviceKey = String.raw`SYSTEM\CurrentControlSet\Services\TigerVNC`;

function windowsCredentialCommand() {
  // One SSH round trip. Each native query runs even when the other registry view
  // is absent. Only the view belonging to the running service may supply a key.
  const queries = [
    'set ProgramFiles',
    'set ProgramW6432',
    'sc.exe query TigerVNC',
    `reg.exe query HKLM\\${serviceKey} /v ImagePath`,
    `reg.exe query HKLM\\${tigerKey}`,
    `reg.exe query HKLM\\${tiger32Key}`,
    'exit /b 0',
  ];
  return { args: ['cmd.exe', '/d', '/c', '"' + queries.join('&') + '"'] };
}

function nativeWindowsCredential(output: string) {
  // sc.exe localizes its labels. A Win32 service type (10/20, optionally
  // interactive) is followed by its numeric state; SERVICE_RUNNING is 4.
  const service = output.split('HKEY_LOCAL_MACHINE\\', 1)[0];
  if (
    !/^[ \t]*[^:\r\n]+:[ \t]*(?:10|20|110|120)[ \t]+[^\r\n]+\r?\n[ \t]*[^:\r\n]+:[ \t]*4[ \t]+\S+/m.test(
      service
    )
  )
    return;
  const lines = output.split(/\r?\n/).map((line) => line.trim());
  const roots = new Map<string, string>();
  const sections = new Map<string, Map<string, string>>();
  let section: Map<string, string> | undefined;
  for (const line of lines) {
    const root = /^(ProgramFiles(?:\(x86\))?|ProgramW6432)=(.+)$/i.exec(line);
    if (root) roots.set(root[1].toLowerCase(), root[2].toLowerCase());
    if (line.startsWith('HKEY_LOCAL_MACHINE\\')) {
      section = new Map();
      sections.set(line.slice('HKEY_LOCAL_MACHINE\\'.length).toLowerCase(), section);
    } else {
      const value = /^(\w+)\s+(REG_\w+)\s+(.+)$/i.exec(line);
      if (value) section?.set(value[1].toLowerCase(), value[2] + ' ' + value[3]);
    }
  }
  const image = sections.get(serviceKey.toLowerCase())?.get('imagepath');
  const path = /^REG_(?:EXPAND_)?SZ (?:"([^"]+)"|([^"]+?))\s+-service$/i.exec(image ?? '');
  if (!path) return;
  const binary = (path[1] ?? path[2]).toLowerCase();
  for (const [variable, root] of roots) {
    if (
      !['tigervnc', 'tigervnc server'].some((dir) => binary === root + '\\' + dir + '\\winvnc4.exe')
    )
      continue;
    const key = variable === 'programfiles(x86)' ? tiger32Key : tigerKey;
    const config = sections.get(key.toLowerCase());
    if (
      config?.get('oriamanaged') !== 'REG_DWORD 0x1' ||
      config.get('localhost') !== 'REG_DWORD 0x1' ||
      config.get('portnumber')?.toLowerCase() !== 'reg_dword 0x170c' ||
      !/^REG_SZ (?:VncAuth|TLSVnc|X509Vnc)(?:,(?:VncAuth|TLSVnc|X509Vnc))*$/i.test(
        config.get('securitytypes') ?? ''
      )
    )
      return;
    return /^REG_BINARY ([0-9a-f]{16})$/i.exec(config.get('password') ?? '')?.[1];
  }
}

export function readRemoteVncCredential(output: string): string | undefined {
  const encoded = output.includes('HKEY_LOCAL_MACHINE\\')
    ? nativeWindowsCredential(output)
    : /^ORIA_VNC_CREDENTIAL=([0-9a-f]{16})\s*$/im.exec(output)?.[1];
  if (!encoded) return;
  const decipher = createDecipheriv('des-ede3', vncKey, null).setAutoPadding(false);
  const password = Buffer.concat([
    decipher.update(Buffer.from(encoded, 'hex')),
    decipher.final(),
  ]).toString('latin1');
  if (/^[A-Za-z0-9_-]{8}$/.test(password)) return password;
}

const linuxCommon = (port: number, wsl: boolean) => String.raw`
set -eu
umask 077
dir="$HOME/.local/share/oria/companion-vnc${port === 5900 ? '' : '-' + port}"
owned_dir() { [ -d "$dir" ] && [ ! -L "$dir" ] && [ "$(stat -c '%u:%a' "$dir")" = "$(id -u):700" ]; }
detach_run() {
  if command -v setsid >/dev/null 2>&1; then
    setsid "$@" </dev/null >/dev/null 2>&1 &
  else
    nohup "$@" </dev/null >/dev/null 2>&1 &
  fi
}
start_x11vnc() {
  display="$(env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE x11vnc -norc -finddpy 2>/dev/null | sed -n 's/^DISPLAY=\(:[0-9][0-9]*\)$/\1/p' | head -n 1)"
  if [ -n "$display" ]; then
    set -- -display "$display" -auth guess "$@"
  else
    ${
      wsl
        ? `command -v Xvfb >/dev/null || return 1
    if [ ! -S /tmp/.X11-unix/X98 ]; then
      rm -f /tmp/.X98-lock 2>/dev/null || true
      detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE Xvfb :98 -screen 0 1280x800x24 -nolisten tcp
      sleep 0.6
      if command -v xfwm4 >/dev/null && command -v xfce4-panel >/dev/null; then
        detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE GDK_CORE_DEVICE_EVENTS=1 XDG_CURRENT_DESKTOP=XFCE DISPLAY=:98 xfwm4 --compositor=off
        if command -v xfsettingsd >/dev/null; then
          detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE GDK_CORE_DEVICE_EVENTS=1 XDG_CURRENT_DESKTOP=XFCE DISPLAY=:98 xfsettingsd
        fi
        if command -v xfdesktop >/dev/null; then
          detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE GDK_CORE_DEVICE_EVENTS=1 XDG_CURRENT_DESKTOP=XFCE DISPLAY=:98 xfdesktop
        fi
        detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE GDK_CORE_DEVICE_EVENTS=1 XDG_CURRENT_DESKTOP=XFCE DISPLAY=:98 xfce4-panel
        sleep 1.0
      elif command -v startxfce4 >/dev/null; then
        if command -v dbus-launch >/dev/null; then
          detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE XDG_CURRENT_DESKTOP=XFCE DISPLAY=:98 dbus-launch --exit-with-session startxfce4
        else
          detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE XDG_CURRENT_DESKTOP=XFCE DISPLAY=:98 startxfce4
        fi
        sleep 1.0
      else
        if command -v openbox >/dev/null; then
          detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE DISPLAY=:98 openbox
          sleep 0.3
        fi
        if command -v xsetroot >/dev/null; then
          DISPLAY=:98 xsetroot -solid '#1d222b' || true
        fi
        if command -v tint2 >/dev/null; then
          detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE DISPLAY=:98 tint2
        fi
      fi
    fi
    set -- -display :98 "$@"`
        : 'return 1'
    }
  fi
  detach_run env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE x11vnc -norc -localhost -listen 127.0.0.1 -noipv6 \
    -rfbport ${port} "$@" -forever -shared
  sleep 0.6
}
port_free() {
  listeners="$(ss -H -ltn 'sport = :${port}')" || return 1
  [ -z "$listeners" ]
}
`;

const linuxWake = (port: number) => String.raw`
port_free || exit 1
for file in "$HOME/.config/tigervnc/passwd" "$HOME/.vnc/passwd"; do
  [ -f "$file" ] && [ "$(stat -Lc '%u:%a:%s' "$file")" = "$(id -u):600:8" ] || continue
  if command -v x11vnc >/dev/null && start_x11vnc -rfbauth "$file"; then exit 0; fi
  server="$(command -v tigervncserver || true)"
  if [ -z "$server" ] && vncserver -version 2>&1 | grep -qi TigerVNC; then server=vncserver; fi
  if [ -n "$server" ]; then
    "$server" -localhost yes -interface 127.0.0.1 -rfbport ${port} \
      -SecurityTypes VncAuth -PasswordFile "$file" </dev/null && exit 0
  fi
done
config="$HOME/.config/wayvnc/config"
if command -v wayvnc >/dev/null && [ -r "$config" ] && [ "$(grep -E '^[[:space:]]*enable_auth[[:space:]]*=' "$config" | tr -d '[:space:]')" = enable_auth=true ]; then
  XDG_RUNTIME_DIR="$(printenv XDG_RUNTIME_DIR || true)"
  [ -n "$XDG_RUNTIME_DIR" ] || XDG_RUNTIME_DIR="/run/user/$(id -u)"
  export XDG_RUNTIME_DIR
  for socket in "$XDG_RUNTIME_DIR"/wayland-*; do
    [ -S "$socket" ] || continue
    WAYLAND_DISPLAY="$(basename "$socket")" nohup wayvnc -C "$config" -- 127.0.0.1 ${port} </dev/null >/dev/null 2>&1 &
    pid=$!
    sleep 1
    if kill -0 "$pid" 2>/dev/null; then exit 0; fi
  done
fi
exit 1
`;

const linuxBootstrap = (port: number, wsl: boolean) => String.raw`
fail() { printf 'ORIA_VNC_FAILURE=%s\n' "$1" >&2; exit 1; }
IFS= read -r secret
case "$secret" in *[!A-Za-z0-9_-]*|'') exit 1 ;; esac
[ "$(printf %s "$secret" | wc -c)" -eq 8 ]
port_free
as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo -n "$@"; fi
}
if ! command -v x11vnc >/dev/null${wsl ? ' || ! command -v Xvfb >/dev/null' : ''}; then
  if command -v apt-get >/dev/null; then
    if ! as_root env DEBIAN_FRONTEND=noninteractive apt-get -y -q install x11vnc${wsl ? ' xvfb' : ''} >/dev/null; then
      as_root apt-get -q update >/dev/null || fail download
      as_root env DEBIAN_FRONTEND=noninteractive apt-get -y -q install x11vnc${wsl ? ' xvfb' : ''} >/dev/null || fail download
    fi
  elif command -v dnf >/dev/null; then
    as_root dnf -y install x11vnc${wsl ? ' xorg-x11-server-Xvfb' : ''} >/dev/null || fail download
  elif command -v pacman >/dev/null; then
    as_root pacman --noconfirm -S --needed x11vnc${wsl ? ' xorg-server-xvfb' : ''} >/dev/null || fail download
  elif command -v zypper >/dev/null; then
    as_root zypper --non-interactive install x11vnc${wsl ? ' xorg-x11-server-Xvfb' : ''} >/dev/null || fail download
  else
    exit 1
  fi
fi
port_free
[ -e "$dir" ] || mkdir -p -m 700 "$dir" || fail permission
owned_dir || fail permission
tmp="$(mktemp "$dir/passwd.XXXXXXXX")"
trap 'rm -f "$tmp"' EXIT
# x11vnc accepts a private plaintext password file via -passwdfile.
# Save it for subsequent wake/reconnect through the same SSH account.
printf '%s\n' "$secret" >"$tmp"
mv -f "$tmp" "$dir/credential"
start_x11vnc -passwdfile "$dir/credential" || fail desktop
[ "$(ss -H -ltn 'sport = :${port}' | awk '{ print $4 }')" = '127.0.0.1:${port}' ]
printf '%s\n' ORIA_VNC_READY
`;

const linuxManaged = String.raw`
owned_credential() {
  owned_dir && [ -f "$dir/credential" ] && [ ! -L "$dir/credential" ] &&
    [ "$(stat -c '%u:%a:%s' "$dir/credential")" = "$(id -u):600:9" ]
}
`;

const windowsCommon = String.raw`
$ErrorActionPreference = 'Stop'
$x86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
$paths = @($env:ProgramW6432, $env:ProgramFiles, $x86) |
  Where-Object { $_ } | ForEach-Object {
    Join-Path $_ 'TigerVNC Server\winvnc4.exe'
    Join-Path $_ 'TigerVNC\winvnc4.exe'
  }
$tiger = $paths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
$services = @(Get-CimInstance Win32_Service -Filter "Name='TigerVNC' OR Name='WinVNC4' OR Name='tvnserver'")
function ServiceRegistryRoot($binary) {
  if ($x86 -and $binary.StartsWith($x86 + '\', [StringComparison]::OrdinalIgnoreCase)) {
    return 'HKLM:\SOFTWARE\WOW6432Node'
  }
  return 'HKLM:\SOFTWARE'
}
function TigerRegistry($binary) {
  return (ServiceRegistryRoot $binary) + '\TigerVNC\WinVNC4'
}
function TigerBinary($service) {
  foreach ($path in $paths) {
    if ($service.PathName -match ('^\s*"?'+[regex]::Escape($path)+'"?\s+-service\s*$')) { return $path }
  }
  return $null
}
function SafeTiger($config) {
  return $config.LocalHost -eq 1 -and [int]$config.PortNumber -eq 5900 -and
    $config.SecurityTypes -match '^(?:(?:VncAuth|TLSVnc|X509Vnc),)*(?:VncAuth|TLSVnc|X509Vnc)$' -and
    $config.Password -is [byte[]] -and $config.Password.Length -eq 8
}
function PortFree {
  return -not (Get-NetTCPConnection -State Listen -ErrorAction Stop |
    Where-Object { $_.LocalPort -eq 5900 } | Select-Object -First 1)
}
`;

const windowsWake = String.raw`
if (-not (PortFree)) { exit 1 }
foreach ($service in $services) {
  if ($service.State -ne 'Stopped') { continue }
  $binary = TigerBinary $service
  if ($binary -and (SafeTiger (Get-ItemProperty (TigerRegistry $binary) -ErrorAction SilentlyContinue))) {
    Start-Service -Name $service.Name
    exit 0
  }
  if ($service.Name -eq 'tvnserver' -and
      $service.PathName -match '^\s*"?[A-Za-z]:\\Program Files(?: \(x86\))?\\TightVNC\\tvnserver\.exe"?\s+-service\s*$') {
    $root = if ($service.PathName -match 'Program Files \(x86\)') { 'HKLM:\SOFTWARE\WOW6432Node' } else { 'HKLM:\SOFTWARE' }
    $config = Get-ItemProperty ($root + '\TightVNC\Server') -ErrorAction SilentlyContinue
    if ($config.LoopbackOnly -eq 1 -and $config.RfbPort -eq 5900 -and
        $config.UseVncAuthentication -eq 1 -and $config.Password -is [byte[]] -and
        $config.Password.Length -eq 8) {
      Start-Service -Name $service.Name
      exit 0
    }
  }
}
# SSH generally has no interactive desktop. Only run user mode from one that does.
$desktopKey = 'HKCU:\Software\TigerVNC\WinVNC4'
if ($tiger -and (Get-Process -Id $PID).SessionId -gt 0 -and
    (SafeTiger (Get-ItemProperty $desktopKey -ErrorAction SilentlyContinue))) {
  Start-Process -FilePath $tiger -ArgumentList 'LocalHost=1','PortNumber=5900','SecurityTypes=VncAuth' -WindowStyle Hidden
  exit 0
}
exit 1
`;

const windowsBootstrap = String.raw`
function FailBootstrap([string]$reason) {
  [Console]::Error.WriteLine('ORIA_VNC_FAILURE=' + $reason)
  exit 1
}
if ($secret -cnotmatch '^[0-9a-f]{16}$') { exit 1 }
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { FailBootstrap permission }
if (-not (PortFree)) { exit 1 }
if ($services.Count -gt 1 -or ($services.Count -eq 1 -and
    ($services[0].Name -ne 'TigerVNC' -or $services[0].State -ne 'Stopped' -or
      -not (TigerBinary $services[0])))) { exit 1 }
if ($services.Count -eq 1) { $tiger = TigerBinary $services[0] }
$tigerKey = if ($tiger) { TigerRegistry $tiger } else { 'HKLM:\SOFTWARE\TigerVNC\WinVNC4' }
$config = Get-ItemProperty $tigerKey -ErrorAction SilentlyContinue
if ($config -and $config.OriaManaged -ne 1 -and $config.PSObject.Properties.Name -contains 'Password') { exit 1 }
if (-not $tiger) {
  # The public winget TigerVNC package is the viewer. Use the pinned upstream server installer.
  $file = Join-Path ([IO.Path]::GetTempPath()) ('oria-vnc-' + [guid]::NewGuid() + '.exe')
  $policy = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
  $sas = (Get-ItemProperty $policy -Name SoftwareSASGeneration -ErrorAction SilentlyContinue).SoftwareSASGeneration
  $install = $null
  try {
    $client = [System.Net.WebClient]::new()
    try {
      $uri = [uri]'https://downloads.sourceforge.net/project/tigervnc/stable/1.16.2/tigervnc64-winvnc-1.16.2.exe'
      $download = $client.DownloadFileTaskAsync($uri, $file)
      $downloaded = $download.Wait(20000)
      if (-not $downloaded) { $client.CancelAsync() }
    } catch {
      FailBootstrap download
    } finally {
      $client.Dispose()
    }
    if (-not $downloaded) { FailBootstrap timeout }
    if ((Get-FileHash $file -Algorithm SHA256).Hash -ne '32070fb778f602cf990439d9bd791b097884c0eb556115112835d714ecb27c16') { FailBootstrap download }
    $install = Start-Process -FilePath $file -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-','/MERGETASKS=!installservice,!startservice' -PassThru
    if (-not $install.WaitForExit(30000)) {
      try { $install.Kill() } catch { if (-not $install.HasExited) { throw } }
      FailBootstrap timeout
    }
    if ($install.ExitCode -ne 0) { exit 1 }
  } finally {
    # The upstream installer enables simulated Ctrl+Alt+Del. Preserve the host policy.
    if ($install) {
      if ($null -eq $sas) { Remove-ItemProperty $policy SoftwareSASGeneration -ErrorAction SilentlyContinue }
      else { Set-ItemProperty $policy SoftwareSASGeneration $sas }
    }
    Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue
  }
  $tiger = $paths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (-not $tiger -or -not (PortFree)) { exit 1 }
if (-not (Test-Path $tigerKey)) { New-Item $tigerKey -Force | Out-Null }
$acl = Get-Acl $tigerKey
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in 'S-1-5-18','S-1-5-32-544') {
  $rule = [Security.AccessControl.RegistryAccessRule]::new(
    [Security.Principal.SecurityIdentifier]::new($sid), 'FullControl', 'Allow')
  $acl.SetAccessRule($rule)
}
Set-Acl $tigerKey $acl
$bytes = [byte[]](0..7 | ForEach-Object { [Convert]::ToByte($secret.Substring($_ * 2, 2), 16) })
New-ItemProperty $tigerKey LocalHost -Value 1 -PropertyType DWord -Force | Out-Null
New-ItemProperty $tigerKey PortNumber -Value 5900 -PropertyType DWord -Force | Out-Null
New-ItemProperty $tigerKey BlacklistTimeout -Value 10 -PropertyType DWord -Force | Out-Null
New-ItemProperty $tigerKey SecurityTypes -Value VncAuth -PropertyType String -Force | Out-Null
New-ItemProperty $tigerKey OriaManaged -Value 1 -PropertyType DWord -Force | Out-Null
New-ItemProperty $tigerKey Password -Value $bytes -PropertyType Binary -Force | Out-Null
if ($services.Count -eq 0) {
  New-Service -Name TigerVNC -DisplayName 'TigerVNC Server' -BinaryPathName ('"' + $tiger + '" -service') -StartupType Manual | Out-Null
}
Start-Service -Name TigerVNC
for ($attempt = 0; $attempt -lt 20; $attempt++) {
  $listeners = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -eq 5900 })
  if ($listeners | Where-Object { $_.LocalAddress -notin '127.0.0.1','::1' }) { break }
  if ($listeners | Where-Object { $_.LocalAddress -eq '127.0.0.1' }) {
    'ORIA_VNC_READY'
    exit 0
  }
  Start-Sleep -Milliseconds 250
}
Stop-Service -Name TigerVNC
FailBootstrap desktop
`;

export function remoteVncCommand(
  os: CompanionRemoteOs,
  action: RemoteVncAction,
  input = '',
  port = 5900,
  wslDistro?: string
): { args: string[]; stdin?: string } | undefined {
  if (os === 'linux') {
    const wsl = wslDistro !== undefined;
    if (!Number.isInteger(port) || port < 1 || port > 65535 || (wsl && !validWslDistro(wslDistro)))
      throw new Error('Invalid VNC endpoint');
    const script =
      action === 'bootstrap'
        ? linuxBootstrap(port, wsl)
        : action === 'credential'
          ? String.raw`if owned_credential; then
  secret="$(cat "$dir/credential")"
  printf 'ORIA_VNC_PASSWORD=%s\n' "$secret"
fi
exit 0`
          : `if command -v x11vnc >/dev/null && owned_credential && port_free; then
  start_x11vnc -passwdfile "$dir/credential" && exit 0
fi
${linuxWake(port)}`;
    const body = linuxCommon(port, wsl) + linuxManaged + script;
    if (wsl) {
      // Windows OpenSSH may start cmd or PowerShell. Stream POSIX syntax through
      // stdin so neither Windows shell interprets the script or its credential.
      if (action === 'bootstrap' && !/^[A-Za-z0-9_-]{8}$/.test(input))
        throw new Error('Invalid VNC credential');
      return {
        args: [
          'wsl.exe',
          ...(wslDistro ? ['-d', '"' + wslDistro + '"'] : []),
          '--cd',
          '~',
          '--',
          'sh',
          '-c',
          '"exec sh -s"',
        ],
        // Explicit exit also completes when Windows OpenSSH delays EOF on the pipe.
        stdin:
          wslGuard(wslDistro) +
          '\n' +
          (action === 'bootstrap'
            ? `{\n${body}\n} <<'ORIA_VNC_INPUT'\n${input}\nORIA_VNC_INPUT`
            : body) +
          '\nexit $?\n',
      };
    }
    return {
      stdin: input ? input + '\n' : undefined,
      args: ['sh', '-c', "'" + body.replaceAll("'", "'\\''") + "'"],
    };
  }
  if (os === 'windows') {
    if (action === 'credential') return windowsCredentialCommand();
    const script = action === 'bootstrap' ? windowsBootstrap : windowsWake;
    // Frame the script so Windows OpenSSH does not need to deliver EOF before it can run.
    const loader = [
      '$secret = [Console]::ReadLine()',
      '$script = [Text.StringBuilder]::new()',
      "while (($line = [Console]::ReadLine()) -cne 'ORIA_VNC_SCRIPT_END') { if ($null -eq $line) { exit 1 }; [void]$script.AppendLine($line) }",
      '& ([scriptblock]::Create($script.ToString()))',
      'exit $LASTEXITCODE',
    ].join('; ');
    return {
      args: [
        'powershell.exe',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(loader, 'utf16le').toString('base64'),
      ],
      stdin: input + '\n' + windowsCommon + script + 'ORIA_VNC_SCRIPT_END\n',
    };
  }
  if (os === 'darwin' && action === 'wake') {
    // Observe the built-in on-demand service. Enabling Screen Sharing can open LAN access.
    return { args: ['launchctl', 'print', 'system/com.apple.screensharing'] };
  }
}
