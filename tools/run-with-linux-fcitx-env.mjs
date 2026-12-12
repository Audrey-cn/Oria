import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { spawn } from 'node:child_process';

const [command, ...args] = process.argv.slice(2);

if (!command) {
  console.error('Usage: node tools/run-with-linux-fcitx-env.mjs <command> [args...]');
  process.exit(1);
}

const guardSetting = process.env.NEW_CC_IM_ENV_GUARD?.toLowerCase();
const guardDisabled = ['0', 'false', 'off'].includes(guardSetting);
const inheritedIbus = ['GTK_IM_MODULE', 'QT_IM_MODULE', 'SDL_IM_MODULE', 'XMODIFIERS'].some(
  (name) => {
    const value = process.env[name]?.toLowerCase();
    const moduleName = name === 'XMODIFIERS' ? value?.replace(/^@im=/, '') : value;
    return moduleName === 'ibus';
  }
);
const isLinuxX11 = process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'x11';
const fcitxAvailable = process.env.PATH?.split(':').some(
  (directory) => existsSync(`${directory}/fcitx`) || existsSync(`${directory}/fcitx5`)
);

if (!guardDisabled && isLinuxX11 && inheritedIbus && fcitxAvailable) {
  process.env.GTK_IM_MODULE = 'fcitx';
  process.env.QT_IM_MODULE = 'fcitx';
  process.env.SDL_IM_MODULE = 'fcitx';
  process.env.XMODIFIERS = '@im=fcitx';
  console.log('[new-cc] normalized inherited IBus environment to Fcitx');
}

const isLinux = process.platform === 'linux';
const child = spawn(command, args, {
  env: process.env,
  stdio: 'inherit',
  detached: isLinux,
});

function findLinuxElectronMainPid(rootPid) {
  let electronMainPid;
  const walk = (pid) => {
    try {
      const commandLine = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      const [executable, ...args] = commandLine.split('\0').filter(Boolean);
      if (
        basename(executable) === 'electron' &&
        !args.some((arg) => arg === '--type' || arg.startsWith('--type='))
      ) {
        electronMainPid = pid;
      }
    } catch {
      return;
    }
    try {
      const children = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8');
      for (const childPid of children.trim().split(/\s+/).filter(Boolean)) {
        walk(childPid);
        if (electronMainPid) return;
      }
    } catch {
      // The process exited while the tree was being walked.
    }
  };
  walk(rootPid);
  return electronMainPid;
}

let forwardingStopSignal = false;
function forwardStopSignal() {
  if (forwardingStopSignal) return;
  forwardingStopSignal = true;
  try {
    const electronMainPid = isLinux ? findLinuxElectronMainPid(child.pid) : undefined;
    if (electronMainPid) {
      process.kill(electronMainPid, 'SIGTERM');
      return;
    }
    child.kill('SIGTERM');
  } catch {
    // The child may already have exited; its exit handler reports the result.
  }
}

if (isLinux) {
  process.on('SIGINT', forwardStopSignal);
  process.on('SIGTERM', forwardStopSignal);
  process.on('SIGHUP', forwardStopSignal);
}

child.on('error', (error) => {
  console.error(error);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
