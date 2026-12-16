import { resolve } from 'node:path';
import { loadConfigFromFile } from 'electron-vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseOriaCoreMcpOAuthFlowPayload } from '../../electron/modules/oria-engine/capability-hub-tools';
import {
  publicDesktopClientIds,
  resolveDesktopClientIds,
} from '../../electron/modules/oria-engine/desktop-oauth-clients';

const google = { ORIA_GOOGLE_DESKTOP_CLIENT_ID: ('0-testonly.' + 'apps.googleusercontent.com') };
const googleSecret = { ORIA_GOOGLE_DESKTOP_CLIENT_SECRET: ('GOCSPX-' + 'abcdefghijklmnopqrstuvwxyz_-') };
const microsoft = { ORIA_MICROSOFT_DESKTOP_CLIENT_ID: '00000000-0000-4000-8000-000000000000' };
const social = {
  ORIA_GITHUB_DESKTOP_CLIENT_ID: 'Ov23liAbCdEf01234567',
  ORIA_X_DESKTOP_CLIENT_ID: 'UpperCaseXClientExample',
};
const unsafe = {
  ORIA_GITHUB_DESKTOP_CLIENT_SECRET: 'synthetic-web-secret',
  ORIA_X_DESKTOP_CLIENT_SECRET: 'synthetic-web-secret',
  ORIA_GOOGLE_DESKTOP_CLIENT_SECRET: 'synthetic-secret',
  ORIA_MICROSOFT_DESKTOP_CLIENT_SECRET: 'synthetic-secret',
  ORIA_MICROSOFT_DESKTOP_CLIENT_FILE: '/unused/client.json',
  ORIA_GOOGLE_DESKTOP_CLIENT_ID_FILE: '/unused/google.json',
  GOOGLE_OAUTH_CLIENT_SECRET: 'synthetic-web-secret',
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('native desktop OAuth client IDs', () => {
  it('exposes the short code only for a pending GitHub device challenge on GitHub', () => {
    const pending = {
      flow_id: 'flow',
      server_name: 'github',
      status: 'authorization_required',
      authorization_url: 'https://github.com/login/device',
      user_code: 'ABCD-1234',
      device_code: 'internal-only',
    };
    const challenge = parseOriaCoreMcpOAuthFlowPayload(pending);
    expect(challenge.userCode).toBe(pending.user_code);
    expect(JSON.stringify(challenge)).not.toContain('internal-only');
    for (const invalid of [
      { server_name: 'x' },
      { status: 'approved' },
      { user_code: 'abcdef' },
      { authorization_url: 'https://github.com/login/device?extra=1' },
      { authorization_url: 'https://github.com.example.org/login/device' },
    ]) {
      expect(() => parseOriaCoreMcpOAuthFlowPayload({ ...pending, ...invalid })).toThrow(/GitHub/);
    }
  });
  it('builds only the selected public IDs into the main process', async () => {
    for (const [key, value] of Object.entries({ ...google, ...microsoft, ...social, ...unsafe })) {
      vi.stubEnv(key, value);
    }
    const { config } = await loadConfigFromFile(
      { command: 'build', mode: 'production' },
      resolve('electron.vite.config.ts')
    );
    expect(JSON.parse(config.main?.define?.__ORIA_DESKTOP_CLIENT_IDS__)).toEqual({
      ...google,
      ...microsoft,
      ...social,
    });
    expect(config.preload?.define?.__ORIA_DESKTOP_CLIENT_IDS__).toBeUndefined();
    expect(config.renderer?.define?.__ORIA_DESKTOP_CLIENT_IDS__).toBeUndefined();
  });

  it('carries the Oria CIMD URL only when it is a clean https URL with a path', () => {
    const url = 'https://audrey-cn.github.io/Oria/oauth/client-metadata.json';
    expect(publicDesktopClientIds({ ORIA_OAUTH_CLIENT_METADATA_URL: url })).toEqual({
      ORIA_OAUTH_CLIENT_METADATA_URL: url,
    });
    expect(resolveDesktopClientIds({ ORIA_OAUTH_CLIENT_METADATA_URL: url }, false)).toEqual({
      ORIA_OAUTH_CLIENT_METADATA_URL: url,
    });
    for (const bad of [
      '',
      'http://example.com/a.json',
      'https://example.com',
      'https://example.com/',
      'https://example.com/a.json#x',
      'https://example.com/a.json?x=1',
      'https://u:p@example.com/a.json',
      'https://example.com/../a.json',
      'https://example.com/a b.json',
      'not a url',
    ]) {
      expect(publicDesktopClientIds({ ORIA_OAUTH_CLIENT_METADATA_URL: bad })).toEqual({});
    }
  });

  it('ignores unrelated settings, paths, JSON and malformed IDs independently', () => {
    expect(publicDesktopClientIds({})).toEqual({});
    expect(publicDesktopClientIds(unsafe)).toEqual({});
    expect(
      publicDesktopClientIds({
        ORIA_X_DESKTOP_CLIENT_ID: 'not valid',
        ORIA_GITHUB_DESKTOP_CLIENT_ID: 'Iv23liAbCdEf01234567',
      })
    ).toEqual({});
    expect(resolveDesktopClientIds(social, false)).toEqual(social);
    for (const invalid of [
      '/unused/file.json',
      JSON.stringify({ web: google }),
      ('0-AB.' + 'apps.googleusercontent.com'),
      ('0-test.' + 'apps.googleusercontent.com.invalid'),
      ('0-no-dash.' + 'apps.googleusercontent.com'),
    ]) {
      expect(
        publicDesktopClientIds({ ...microsoft, ORIA_GOOGLE_DESKTOP_CLIENT_ID: invalid })
      ).toEqual(microsoft);
    }
    for (const invalid of [
      '00000000000040008000000000000000',
      '00000000-0000-0000-0000-000000000000',
      'not-an-id',
      '',
    ]) {
      expect(
        publicDesktopClientIds({ ...google, ORIA_MICROSOFT_DESKTOP_CLIENT_ID: invalid })
      ).toEqual(google);
    }
    expect(
      publicDesktopClientIds({
        ORIA_MICROSOFT_DESKTOP_CLIENT_ID: '00000000-0000-4000-8000-000000000ABC',
      })
    ).toEqual({ ORIA_MICROSOFT_DESKTOP_CLIENT_ID: '00000000-0000-4000-8000-000000000abc' });
  });

  it('carries the optional Google installed-app secret only when well formed and paired', async () => {
    expect(publicDesktopClientIds({ ...google, ...googleSecret })).toEqual({
      ...google,
      ...googleSecret,
    });
    expect(publicDesktopClientIds(google)).toEqual(google);
    for (const bad of [
      '',
      'synthetic-secret',
      ('GOCSPX-' + 'short'),
      googleSecret.ORIA_GOOGLE_DESKTOP_CLIENT_SECRET + 'x',
      'gocspx-abcdefghijklmnopqrstuvwxyz_-',
    ]) {
      expect(publicDesktopClientIds({ ...google, ORIA_GOOGLE_DESKTOP_CLIENT_SECRET: bad })).toEqual(
        google
      );
    }
    expect(publicDesktopClientIds(googleSecret)).toEqual({});
    for (const [key, value] of Object.entries({ ...google, ...googleSecret }))
      vi.stubEnv(key, value);
    const { config } = await loadConfigFromFile(
      { command: 'build', mode: 'production' },
      resolve('electron.vite.config.ts')
    );
    expect(JSON.parse(config.main?.define?.__ORIA_DESKTOP_CLIENT_IDS__)).toEqual({
      ...google,
      ...googleSecret,
    });
    expect(config.preload?.define?.__ORIA_DESKTOP_CLIENT_IDS__).toBeUndefined();
    expect(config.renderer?.define?.__ORIA_DESKTOP_CLIENT_IDS__).toBeUndefined();
    vi.stubGlobal('__ORIA_DESKTOP_CLIENT_IDS__', { ...google, ...googleSecret });
    expect(resolveDesktopClientIds({}, true)).toEqual({ ...google, ...googleSecret });
  });

  it('pins packaged IDs and keeps a provider without a built-in ID unconfigured', () => {
    const host = {
      ...microsoft,
      ORIA_GOOGLE_DESKTOP_CLIENT_ID: ('1-host.' + 'apps.googleusercontent.com'),
    };
    expect(resolveDesktopClientIds(host, true)).toEqual({});
    vi.stubGlobal('__ORIA_DESKTOP_CLIENT_IDS__', { ...google, ...unsafe });
    expect(resolveDesktopClientIds(host, true)).toEqual(google);
    expect(resolveDesktopClientIds(host, false)).toEqual(host);
    expect(resolveDesktopClientIds({}, false)).toEqual({});
  });
});
