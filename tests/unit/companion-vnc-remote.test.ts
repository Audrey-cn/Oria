import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { remoteVncCommand } from '../../electron/modules/sandbox/companion-vnc-remote';

describe.skipIf(process.platform === 'win32')('WSL desktop selection', () => {
  it.each([
    ['XFCE direct components', true, true, true, 'DISPLAY=:98 xfwm4 --compositor=off'],
    ['XFCE startxfce4 with D-Bus', false, true, true, 'dbus-launch --exit-with-session startxfce4'],
    ['XFCE startxfce4 alone', false, true, false, 'DISPLAY=:98 startxfce4'],
    ['lightweight fallback', false, false, false, 'DISPLAY=:98 openbox'],
  ] as const)('starts %s on a new Xvfb display', (_label, directXfce, xfce, dbus, expected) => {
    const script = remoteVncCommand('linux', 'wake', '', 5900, 'Ubuntu')?.stdin ?? '';
    const start = script.slice(script.indexOf('start_x11vnc()'), script.indexOf('port_free()'));
    // Exercise the generated branch with stubbed desktop commands and no live display.
    const harness = `
      command() {
        case "$2" in
          xfwm4|xfce4-panel|xfdesktop|xfsettingsd) return ${directXfce ? 0 : 1} ;;
          startxfce4) return ${xfce ? 0 : 1} ;;
          dbus-launch) return ${dbus ? 0 : 1} ;;
          *) return 0 ;;
        esac
      }
      env() { :; }
      detach_run() { printf '%s\\n' "$*"; }
      xsetroot() { printf 'xsetroot %s\\n' "$*"; }
      sleep() { :; }
      rm() { :; }
      ${start.replace('/tmp/.X11-unix/X98', '/dev/null')}
      start_x11vnc
    `;
    const result = spawnSync('/bin/sh', ['-s'], { input: harness, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Xvfb :98');
    expect(result.stdout).toContain(expected);
    expect(result.stdout).toContain('x11vnc -norc -localhost');
    if (directXfce) {
      expect(result.stdout).toContain('DISPLAY=:98 xfce4-panel');
      expect(result.stdout).toContain('DISPLAY=:98 xfdesktop');
      expect(result.stdout).not.toMatch(/openbox|xsetroot|tint2/);
    } else if (xfce) {
      expect(result.stdout).toContain('XDG_CURRENT_DESKTOP=XFCE DISPLAY=:98');
      expect(result.stdout).not.toMatch(/openbox|xsetroot|tint2/);
    } else {
      expect(result.stdout).toContain('xsetroot -solid #1d222b');
      expect(result.stdout).toContain('DISPLAY=:98 tint2');
    }
  });
});
