import { isIPv4 } from 'node:net';

/** Pure host sizing and deployment planning; executing the plan is the caller's responsibility. */
export type BotDesktopStyle = 'gnome-clean' | 'omarchy';
export type BotDesktopProfile = 'browser' | 'devtools' | 'docs-rpe' | 'always-on';

export interface RemoteHostCapabilities {
  os: 'linux' | 'darwin' | 'windows' | 'android' | 'unknown';
  arch: 'amd64' | 'arm64' | 'unknown';
  cpuCores: number;
  ramTotalMB: number;
  diskFreeGB: number;
  dockerInstalled: boolean;
  dockerDaemonReady: boolean;
  dockerVersion?: string;
  isAndroidOmarchy: boolean;
  tailscaleIp?: string;
}

export interface AdaptiveContainerOptions {
  style?: BotDesktopStyle;
  profiles?: readonly BotDesktopProfile[];
  resolution?: string;
  mountGitConfig?: boolean;
  forwardSshAgent?: boolean;
  workspaceHostPath?: string;
}

export interface AdaptiveContainerSpec {
  memoryMB: number;
  cpus: number;
  shmSizeMB: number;
  style: BotDesktopStyle;
  profiles: BotDesktopProfile[];
  resolution: string;
  restartPolicy: 'no' | 'unless-stopped';
  mountGitConfig: boolean;
  forwardSshAgent: boolean;
  workspaceHostPath?: string;
  warnings: string[];
  blockedReason?: string;
  recommendedTransport?: 'docker' | 'android-omarchy-direct';
}

export interface DockerDeployPlan {
  imageRef: string;
  containerName: string;
  vncPort: number;
  wsPort: number;
  /** Docker argv, including "run". Optional mount sources use runtime environment placeholders. */
  dockerRunArgs: string[];
  deployScript: string;
  spec: AdaptiveContainerSpec;
}

export const DEFAULT_BOT_DESKTOP_IMAGE = 'ghcr.io/audrey-cn/oria-bot-desktop:latest';

// No Bash syntax. Windows POSIX shells use PowerShell for physical RAM; WSL uses /proc.
// Every probe is best-effort, and Docker stderr never contaminates the KEY=VALUE protocol.
export const HOST_PROBE_COMMAND = [
  'os=$(uname -s 2>/dev/null || printf unknown)',
  'arch=$(uname -m 2>/dev/null || printf unknown)',
  'cpu=1; ram=0',
  'case "$os" in Darwin*) cpu=$(sysctl -n hw.ncpu 2>/dev/null || printf 1); ram=$(sysctl -n hw.memsize 2>/dev/null | awk \'{printf "%.0f", $1/1048576}\');; Linux*) cpu=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || printf 1); ram=$(awk \'/^MemTotal:/ {printf "%.0f", $2/1024}\' /proc/meminfo 2>/dev/null);; MINGW*|CYGWIN*|MSYS*) cpu=${NUMBER_OF_PROCESSORS:-1}; ram=$(powershell.exe -NoProfile -NonInteractive -Command \'[math]::Floor((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB)\' 2>/dev/null | awk \'{printf "%.0f", $1}\');; esac',
  'disk=$(LC_ALL=C df -Pk . 2>/dev/null | awk \'NR==2 {printf "%.2f", $4/1048576}\')',
  'version=; ready=0',
  'if command -v docker >/dev/null 2>&1; then version=$(docker --version 2>/dev/null || :); if docker info >/dev/null 2>&1; then ready=1; fi; fi',
  'android=0; case "${PREFIX:-}" in *com.termux*) android=1;; esac',
  'if [ -e /system/bin/getprop ] || [ -d /data/omarchy-chroot ] || [ -d /root/.config/omarchy ] || [ -x /usr/local/bin/omarchy-menu-ui ] || [ -x /usr/local/bin/omarchy-dock ] || command -v omarchy-launch >/dev/null 2>&1; then android=1; fi',
  'tailscale_ip=$(tailscale ip -4 2>/dev/null | head -n1 2>/dev/null) || :',
  'printf \'OS=%s\\nARCH=%s\\nCPU_CORES=%s\\nRAM_TOTAL_MB=%s\\nDISK_FREE_GB=%s\\nDOCKER_VERSION=%s\\nDOCKER_READY=%s\\nANDROID_OMARCHY=%s\\nTAILSCALE_IP=%s\\n\' "$os" "$arch" "${cpu:-1}" "${ram:-0}" "${disk:-0}" "$version" "$ready" "$android" "$tailscale_ip"',
].join('; ');

function nonnegativeNumber(value: string | undefined, fallback = 0): number {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function parseHostCapabilities(stdout: string): RemoteHostCapabilities {
  const values = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) values.set(match[1], match[2].trim());
  }
  const os = (values.get('OS') ?? '').toLowerCase();
  const isAndroidOmarchy = values.get('ANDROID_OMARCHY') === '1';
  const tailscaleIp = values.get('TAILSCALE_IP');
  const arch = (values.get('ARCH') ?? '').toLowerCase();
  const dockerVersion = values.get('DOCKER_VERSION') || undefined;
  return {
    os: /^linux/.test(os)
      ? isAndroidOmarchy
        ? 'android'
        : 'linux'
      : /^darwin/.test(os)
        ? 'darwin'
        : /^(mingw|cygwin|msys|windows)/.test(os)
          ? 'windows'
          : /^android/.test(os) || isAndroidOmarchy
            ? 'android'
            : 'unknown',
    arch: /^(x86_64|amd64)$/.test(arch)
      ? 'amd64'
      : /^(aarch64|arm64)$/.test(arch)
        ? 'arm64'
        : 'unknown',
    cpuCores: Math.max(1, Math.floor(nonnegativeNumber(values.get('CPU_CORES'), 1))),
    ramTotalMB: nonnegativeNumber(values.get('RAM_TOTAL_MB')),
    diskFreeGB: nonnegativeNumber(values.get('DISK_FREE_GB')),
    dockerInstalled: Boolean(dockerVersion),
    dockerDaemonReady: Boolean(dockerVersion) && values.get('DOCKER_READY') === '1',
    isAndroidOmarchy,
    ...(tailscaleIp && isIPv4(tailscaleIp) ? { tailscaleIp } : {}),
    ...(dockerVersion ? { dockerVersion } : {}),
  };
}

const STYLES: readonly string[] = ['gnome-clean', 'omarchy'];
const PROFILES: readonly string[] = ['browser', 'devtools', 'docs-rpe', 'always-on'];
function validateDesktop(options: AdaptiveContainerOptions) {
  const style = options.style ?? 'gnome-clean';
  const profiles = [...new Set(options.profiles ?? [])];
  const resolution = options.resolution ?? '1440x900';
  if (!STYLES.includes(style)) throw new Error('Invalid desktop style');
  if (profiles.some((profile) => !PROFILES.includes(profile)))
    throw new Error('Invalid desktop profile');
  if (!/^[1-9]\d{2,3}x[1-9]\d{2,3}$/.test(resolution) || /[\r\n]/.test(resolution)) {
    throw new Error('Invalid desktop resolution');
  }
  return { style, profiles, resolution };
}

export function computeAdaptiveContainerSpec(
  caps: RemoteHostCapabilities,
  options: AdaptiveContainerOptions = {}
): AdaptiveContainerSpec {
  const desktop = validateDesktop(options);
  const browser = desktop.profiles.includes('browser');
  const ram = Number.isFinite(caps.ramTotalMB) ? Math.max(0, caps.ramTotalMB) : 0;
  const cores = Number.isFinite(caps.cpuCores) ? caps.cpuCores : 1;
  const warnings: string[] = [];
  if (ram < 3072) warnings.push('Host RAM is below 3072 MB; desktop performance may be limited.');
  if (caps.diskFreeGB > 0 && caps.diskFreeGB < 10)
    warnings.push('Less than 10 GB free disk space; image builds may run out of space.');
  let blockedReason: string | undefined;
  if (caps.isAndroidOmarchy)
    blockedReason =
      'Android Omarchy pocket server detected — Docker is not required. Connect directly over SSH and loopback VNC (127.0.0.1:5901) via LAN or Tailscale.';
  else if (!caps.dockerInstalled)
    blockedReason = 'Docker is not installed. Install Docker before deploying.';
  else if (!caps.dockerDaemonReady)
    blockedReason = 'Docker daemon is not ready. Start Docker before deploying.';
  else if (caps.diskFreeGB > 0 && caps.diskFreeGB < 4)
    blockedReason = 'A minimum of 4 GB free disk space is required.';
  return {
    ...desktop,
    recommendedTransport: caps.isAndroidOmarchy ? 'android-omarchy-direct' : 'docker',
    memoryMB: Math.max(
      1024,
      Math.min(8192, Math.round((ram * (browser ? 0.4 : 0.35)) / 256) * 256)
    ),
    cpus: Math.max(1, Math.min(4, Math.floor(cores * 0.5))),
    shmSizeMB: browser ? 1024 : 256,
    restartPolicy: desktop.profiles.includes('always-on') ? 'unless-stopped' : 'no',
    mountGitConfig: options.mountGitConfig ?? false,
    forwardSshAgent: options.forwardSshAgent ?? false,
    ...(options.workspaceHostPath !== undefined
      ? { workspaceHostPath: options.workspaceHostPath }
      : {}),
    warnings,
    ...(blockedReason ? { blockedReason } : {}),
  };
}

// Reject shell syntax and Docker volume delimiters, but allow spaces and Unicode paths.
function validatePath(value: string, label: string): void {
  if (
    !value ||
    !/^[\p{L}\p{N}_ .:/\\-]+$/u.test(value) ||
    value.startsWith('-') ||
    /(?:^|[/\\])\.ssh(?:[/\\]|$)/i.test(value) ||
    /(?:^|[/\\])\.\.(?:[/\\]|$)/.test(value) ||
    (value.includes(':') && !/^[A-Za-z]:[/\\][^:]*$/.test(value))
  ) {
    throw new Error(`Invalid ${label}`);
  }
}

function quote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildDockerDeployPlan(
  spec: AdaptiveContainerSpec,
  options: {
    imageRef?: string;
    fallbackContextDir?: string;
    containerName?: string;
    vncPort?: number;
    wsPort?: number;
  } = {}
): DockerDeployPlan {
  if (spec.blockedReason) throw new Error(spec.blockedReason);
  validateDesktop(spec);
  const imageRef = options.imageRef ?? DEFAULT_BOT_DESKTOP_IMAGE;
  const containerName = options.containerName ?? 'oria-bot-desktop';
  const vncPort = options.vncPort ?? 5901;
  const wsPort = options.wsPort ?? 6080;
  // Docker repository components, optional registry port, optional tag or SHA256 digest.
  const imagePattern =
    /^(?:[a-z0-9]+(?:[.-][a-z0-9]+)*(?::[0-9]{1,5})?\/)?[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[a-fA-F0-9]{64})?$/;
  if (!imagePattern.test(imageRef) || /[\r\n]/.test(imageRef))
    throw new Error('Invalid Docker imageRef');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(containerName) || /[\r\n]/.test(containerName))
    throw new Error('Invalid containerName');
  for (const port of [vncPort, wsPort]) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      throw new Error('Invalid Docker port (1024..65535 required)');
  }
  if (vncPort === wsPort) throw new Error('VNC and WebSocket ports must differ');
  if (spec.workspaceHostPath !== undefined)
    validatePath(spec.workspaceHostPath, 'workspaceHostPath');
  if (options.fallbackContextDir !== undefined)
    validatePath(options.fallbackContextDir, 'fallbackContextDir');
  for (const [name, value, min, max] of [
    ['memoryMB', spec.memoryMB, 1024, 8192],
    ['cpus', spec.cpus, 1, 4],
    ['shmSizeMB', spec.shmSizeMB, 256, 1024],
  ] as const) {
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`);
  }
  if (!['no', 'unless-stopped'].includes(spec.restartPolicy))
    throw new Error('Invalid restartPolicy');
  const dockerRunArgs = [
    'run',
    '-d',
    '--name',
    containerName,
    '--memory',
    `${spec.memoryMB}m`,
    '--cpus',
    String(spec.cpus),
    '--shm-size',
    `${spec.shmSizeMB}m`,
    '--restart',
    spec.restartPolicy,
    '-p',
    `127.0.0.1:${vncPort}:5901`,
    '-p',
    `127.0.0.1:${wsPort}:6080`,
    '-e',
    `ORIA_DESKTOP_STYLE=${spec.style}`,
    '-e',
    `ORIA_PROFILES=${spec.profiles.join(',')}`,
    '-e',
    `VNC_RESOLUTION=${spec.resolution}`,
    '-e',
    'VNC_PASSWORD',
  ];
  // Keep argv and script equivalent; only these two trusted placeholders expand in the shell.
  const expansions = new Map<string, string>();
  const preflight = [': "${VNC_PASSWORD:?VNC_PASSWORD is required}"', 'export VNC_PASSWORD'];
  if (spec.mountGitConfig) {
    preflight.push(': "${HOME:?HOME is required for mounting gitconfig}"');
    const mount = '${HOME}/.gitconfig:/root/.gitconfig:ro';
    dockerRunArgs.push('-v', mount);
    expansions.set(mount, '"${HOME}/.gitconfig:/root/.gitconfig:ro"');
  }
  if (spec.forwardSshAgent) {
    preflight.push(': "${SSH_AUTH_SOCK:?SSH_AUTH_SOCK is required for agent forwarding}"');
    const mount = '${SSH_AUTH_SOCK}:/run/host-ssh-agent';
    dockerRunArgs.push('-v', mount, '-e', 'SSH_AUTH_SOCK=/run/host-ssh-agent');
    expansions.set(mount, '"${SSH_AUTH_SOCK}:/run/host-ssh-agent"');
  }
  if (spec.workspaceHostPath)
    dockerRunArgs.push('-v', `${spec.workspaceHostPath}:/workspace`, '--workdir', '/workspace');
  dockerRunArgs.push(imageRef);
  const fallback =
    options.fallbackContextDir !== undefined
      ? `  docker build -t ${quote(imageRef)} ${quote(options.fallbackContextDir)}`
      : '  echo "Docker pull failed and no fallback build context was provided." >&2\n  exit 1';
  const deployScript = [
    '#!/bin/sh',
    'set -eu',
    ...preflight,
    `if ! docker pull ${quote(imageRef)}; then`,
    fallback,
    'fi',
    `docker rm -f ${quote(containerName)} >/dev/null 2>&1 || :`,
    `docker ${dockerRunArgs.map((arg) => expansions.get(arg) ?? quote(arg)).join(' ')}`,
    '',
  ].join('\n');
  return { imageRef, containerName, vncPort, wsPort, dockerRunArgs, deployScript, spec };
}
