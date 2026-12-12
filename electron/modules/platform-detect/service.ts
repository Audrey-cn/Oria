import { execFile } from 'child_process';
import * as os from 'os';

export interface PlatformInfo {
  os: 'windows' | 'macos' | 'linux';
  arch: 'x64' | 'arm64' | 'ia32';
  distro?: string;
  version?: string;
  isWSL: boolean;
  hasDocker: boolean;
  hasGit: boolean;
  hasNode: boolean;
  hasPython: boolean;
}

function detectOs(): PlatformInfo['os'] {
  const platform = os.platform();
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  return 'linux';
}

function detectArch(): PlatformInfo['arch'] {
  const arch = os.arch();
  if (arch === 'arm64') return 'arm64';
  if (arch === 'ia32') return 'ia32';
  return 'x64';
}

function detectDistro(): string | undefined {
  if (os.platform() !== 'linux') return undefined;
  try {
    const release = os.release();
    return release.split('.')[0];
  } catch {
    return undefined;
  }
}

async function detectIsWSL(): Promise<boolean> {
  if (os.platform() !== 'linux') return false;
  return new Promise((resolve) => {
    execFile('uname', ['-r'], (err, stdout) => {
      if (err) {
        resolve(false);
        return;
      }
      resolve(stdout.toLowerCase().includes('microsoft'));
    });
  });
}

async function checkCommand(name: string): Promise<{ installed: boolean; version?: string }> {
  const isWin = os.platform() === 'win32';
  const cmd = isWin ? 'where' : 'which';
  return new Promise((resolve) => {
    execFile(cmd, [name], { timeout: 5000 }, (err) => {
      if (err) {
        resolve({ installed: false });
        return;
      }
      execFile(name, ['--version'], { timeout: 5000 }, (_vErr, vStdout) => {
        const version = vStdout?.trim().split('\n')[0] || undefined;
        resolve({ installed: true, version });
      });
    });
  });
}

export async function detectPlatform(): Promise<PlatformInfo> {
  const platformOs = detectOs();
  const arch = detectArch();
  const distro = detectDistro();
  const version = os.release();
  const isWSL = await detectIsWSL();

  const [docker, git, node, python] = await Promise.all([
    checkCommand('docker'),
    checkCommand('git'),
    checkCommand('node'),
    checkCommand('python3').then((r) => (r.installed ? r : checkCommand('python'))),
  ]);

  return {
    os: platformOs,
    arch,
    distro,
    version,
    isWSL,
    hasDocker: docker.installed,
    hasGit: git.installed,
    hasNode: node.installed,
    hasPython: python.installed,
  };
}

export async function checkDependency(
  name: string
): Promise<{ installed: boolean; version?: string }> {
  return checkCommand(name);
}

const INSTALL_SUGGESTIONS: Record<string, { command: string; url: string }> = {
  docker: {
    command: 'curl -fsSL https://get.docker.com | sh',
    url: 'https://docs.docker.com/get-docker/',
  },
  git: {
    command: 'brew install git',
    url: 'https://git-scm.com/downloads',
  },
  node: {
    command: 'curl -fsSL https://fnm.vercel.app/install | sh',
    url: 'https://nodejs.org/',
  },
  python: {
    command: 'brew install python3',
    url: 'https://www.python.org/downloads/',
  },
};

export async function suggestInstallations(
  missing: string[]
): Promise<Array<{ name: string; command: string; url: string }>> {
  return missing
    .filter((name) => INSTALL_SUGGESTIONS[name])
    .map((name) => ({ name, ...INSTALL_SUGGESTIONS[name] }));
}
