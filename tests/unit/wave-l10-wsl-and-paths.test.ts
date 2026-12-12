import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { createPreviewSupervisor } from './helpers/oria-core-preview-supervisor';
import {
  isWslPath,
  windowsToWsl,
  wslToWindows,
  parseWslDistroListOutput,
} from '../../electron/modules/wsl-path/service';

const folders = vi.hoisted(() => ({
  documents: '',
  userData: '',
  home: '',
  documentsUnavailable: false,
}));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => folders.home || actual.homedir() };
});
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'documents' && folders.documentsUnavailable) throw new Error('Not ready');
      return name === 'documents' ? folders.documents : folders.userData;
    },
  },
}));

const temporaryRoots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  folders.documentsUnavailable = false;
  folders.home = '';
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
});

async function temporaryRoot() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-l10-c-')));
  temporaryRoots.push(root);
  return root;
}

describe('Wave L10-C WSL paths', () => {
  it.each([
    ['\\\\wsl.localhost\\Ubuntu\\home\\dev\\app', true],
    ['\\\\wsl$\\Ubuntu\\home\\dev', true],
    ['C:\\Users\\dev', false],
    ['C:', false],
    ['/mnt/d/work', true],
    ['/mnt/c', true],
    ['/home/dev/app', false],
    ['\\\\wsl.localhost-other\\Ubuntu\\home', false],
  ])('recognizes WSL path %s', (input, expected) => {
    expect(isWslPath(input)).toBe(expected);
  });

  it.each([
    ['\\\\wsl.localhost\\Ubuntu\\home\\dev\\proj', '/home/dev/proj'],
    ['\\\\wsl$\\Ubuntu\\home\\dev', '/home/dev'],
    ['\\\\WSL.LOCALHOST\\Ubuntu', '/'],
    ['C:\\Users\\dev', '/mnt/c/Users/dev'],
    ['C:', '/mnt/c'],
    ['C:\\', '/mnt/c'],
    ['/mnt/d/work', '/mnt/d/work'],
    ['/home/dev/app', '/home/dev/app'],
  ])('converts Windows path %s', (input, expected) => {
    expect(windowsToWsl(input)).toBe(expected);
  });

  it.each([
    ['/mnt/d/work', undefined, 'D:\\work'],
    ['/mnt/c', undefined, 'C:\\'],
    ['/mnt/c/Users/dev', undefined, 'C:\\Users\\dev'],
    ['/mnt/d/work', 'Ubuntu', 'D:\\work'],
    ['/home/dev/app', 'Ubuntu', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'],
    ['/home/dev/app', undefined, '/home/dev/app'],
    ['C:\\Users\\dev', undefined, 'C:\\Users\\dev'],
    ['C:', undefined, 'C:'],
    ['\\\\wsl$\\Ubuntu\\home\\dev', 'Ubuntu', '\\\\wsl$\\Ubuntu\\home\\dev'],
    ['\\\\wsl.localhost\\Ubuntu\\home\\dev', undefined, '\\\\wsl.localhost\\Ubuntu\\home\\dev'],
  ])('converts WSL path %s with distro %s', (input, distro, expected) => {
    expect(wslToWindows(input, distro)).toBe(expected);
  });
});

describe('WSL distro list decoding', () => {
  it('decodes UTF-16LE with a BOM, blank lines and non-ASCII names', () => {
    const raw = Buffer.from('\uFEFF\r\n\r\nUbuntu-开发版\r\nDebian\r\n', 'utf16le');
    expect(parseWslDistroListOutput(raw)).toBe('Ubuntu-开发版');
  });

  it('accepts an already decoded string', () => {
    expect(parseWslDistroListOutput('\uFEFF\r\n 日本語Linux \r\nUbuntu\n')).toBe('日本語Linux');
  });

  it.each([Buffer.alloc(0), Buffer.from('\uFEFF\r\n\r\n', 'utf16le'), '\r\n'])(
    'returns null for an empty list (%s)',
    (raw) => {
      expect(parseWslDistroListOutput(raw)).toBeNull();
    }
  );
});

describe('projectless fallback preview roots', () => {
  it.each(['documents', 'windows-local', 'windows-userData', 'override', 'documents-unavailable'])(
    'restores work and outputs using %s',
    async (mode) => {
      const root = await temporaryRoot();
      folders.documents = path.join(root, 'Redirected Documents');
      folders.userData = path.join(root, 'userData');
      folders.home = root;
      vi.stubEnv('ORIA_PROJECTLESS_ROOT', undefined);
      vi.stubEnv('NEW_CC_PROJECTLESS_ROOT', undefined);
      const windows = mode.startsWith('windows-');
      vi.spyOn(process, 'platform', 'get').mockReturnValue(windows ? 'win32' : 'linux');
      vi.stubEnv('LOCALAPPDATA', mode === 'windows-local' ? path.join(root, 'Local') : undefined);
      folders.documentsUnavailable = mode === 'documents-unavailable';
      if (mode === 'override') {
        vi.stubEnv('ORIA_PROJECTLESS_ROOT', path.join(root, 'override'));
      }
      const outputBase =
        mode === 'override'
          ? path.join(root, 'override')
          : path.join(
              folders.documentsUnavailable ? path.join(root, 'Documents') : folders.documents,
              'Oria'
            );
      const workBase = windows
        ? path.join(
            mode === 'windows-local' ? path.join(root, 'Local') : folders.userData,
            'Oria',
            'work'
          )
        : outputBase;
      const sessionId = 'l10-history';
      const sessionParts = ['2026-12-08', `chat-${sessionId}`];
      const cwd = path.join(workBase, ...sessionParts, 'work');
      const outputs = path.join(outputBase, ...sessionParts, 'outputs');
      await Promise.all([cwd, outputs].map((dir) => mkdir(dir, { recursive: true })));
      const file = path.join(outputs, 'report.md');
      await writeFile(file, 'visible output');
      const request = async (method: string) => {
        if (method === 'session.list')
          return {
            sessions: [
              {
                session_id: sessionId,
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
              },
            ],
          };
        if (method === 'session.resume')
          return {
            session_id: `live-${sessionId}`,
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd },
          };
        if (method === 'session.history') return { messages: [] };
        return { accepted: true };
      };
      const service = createOriaCoreRuntimeService(createPreviewSupervisor(request));
      await service.listSessions(41);
      await service.activateSession(41, sessionId);
      await service.getHistory(41, sessionId);
      await expect(
        service.resolvePreviewTarget(41, { sessionId, target: file })
      ).resolves.toMatchObject({ path: file, content: 'visible output' });
      await expect(
        service.resolvePreviewTarget(41, {
          sessionId,
          target: `~\\${path.relative(root, file)}`,
        })
      ).resolves.toMatchObject({ path: file, content: 'visible output' });
      const outside = path.join(root, 'private.md');
      await writeFile(outside, 'private');
      await expect(
        service.resolvePreviewTarget(41, { sessionId, target: outside })
      ).rejects.toThrow(/outside|not authorized/i);
    }
  );
});

describe('standalone instance fallback', () => {
  it('honors XDG_CONFIG_HOME and prefers Oria over an existing legacy instance', async () => {
    const root = await temporaryRoot();
    const config = path.join(root, 'xdg');
    const input = {
      platform: 'linux' as const,
      homeDirectory: root,
      environment: { XDG_CONFIG_HOME: config },
    };
    expect(resolveNewCCOriaCoreInstance(input).userDataPath).toBe(path.join(config, 'Oria'));
    await mkdir(path.join(config, 'New CC'), { recursive: true });
    expect(resolveNewCCOriaCoreInstance(input).userDataPath).toBe(path.join(config, 'New CC'));
    await mkdir(path.join(config, 'Oria'));
    expect(resolveNewCCOriaCoreInstance(input).userDataPath).toBe(path.join(config, 'Oria'));
  });

  it('keeps an explicitly supplied userDataPath authoritative', async () => {
    const root = await temporaryRoot();
    expect(
      resolveNewCCOriaCoreInstance({
        userDataPath: path.join(root, 'chosen'),
        platform: 'linux',
        environment: { XDG_CONFIG_HOME: path.join(root, 'other') },
      }).userDataPath
    ).toBe(path.join(root, 'chosen'));
  });

  it('uses the home .config directory without an XDG override', () => {
    expect(
      resolveNewCCOriaCoreInstance({
        platform: 'linux',
        homeDirectory: '/l10-home',
        environment: {},
      }).userDataPath
    ).toBe('/l10-home/.config/Oria');
  });
});
