import { describe, it, expect } from 'vitest';
import {
  parseMcpSourceCommand,
  isMcpSourceIntent,
  findMcpTemplate,
  buildMcpServerEntry,
  applyMcpSecrets,
} from '@/features/mcp-config';

describe('parseMcpSourceCommand — slash command', () => {
  it('resolves a known template by id', () => {
    const result = parseMcpSourceCommand('/source github');
    expect(result).toEqual({
      kind: 'template',
      template: expect.objectContaining({ id: 'github' }),
    });
  });

  it('captures a positional arg for filesystem', () => {
    const result = parseMcpSourceCommand('/source filesystem ~/项目');
    expect(result.kind).toBe('template');
    if (result.kind === 'template') {
      expect(result.template.id).toBe('filesystem');
      expect(result.arg).toBe('~/项目');
    }
  });

  it('routes a bare URL to a custom HTTP source', () => {
    const result = parseMcpSourceCommand('/source https://example.com/mcp');
    expect(result).toEqual({ kind: 'custom-url', url: 'https://example.com/mcp' });
  });

  it('lists all templates when /source has no argument', () => {
    const result = parseMcpSourceCommand('/source');
    expect(result.kind).toBe('ambiguous');
  });
});

describe('parseMcpSourceCommand — natural language', () => {
  it('matches "add GitHub as a source"', () => {
    const result = parseMcpSourceCommand('add GitHub as a source');
    expect(result).toEqual({
      kind: 'template',
      template: expect.objectContaining({ id: 'github' }),
    });
  });

  it('matches Chinese "连接 filesystem ~/项目"', () => {
    const result = parseMcpSourceCommand('连接 filesystem ~/项目');
    expect(result.kind).toBe('template');
    if (result.kind === 'template') expect(result.template.id).toBe('filesystem');
  });

  it('returns custom-url for a bare URL phrase', () => {
    const result = parseMcpSourceCommand('add https://my.host/mcp');
    expect(result).toEqual({ kind: 'custom-url', url: 'https://my.host/mcp' });
  });

  it('returns none for unrelated text', () => {
    expect(parseMcpSourceCommand('what is the weather today').kind).toBe('none');
  });
});

describe('isMcpSourceIntent', () => {
  it('detects slash and NL intents', () => {
    expect(isMcpSourceIntent('/source')).toBe(true);
    expect(isMcpSourceIntent('connect a new source')).toBe(true);
    expect(isMcpSourceIntent('添加数据源')).toBe(true);
    expect(isMcpSourceIntent('hello there')).toBe(false);
  });
});

describe('buildMcpServerEntry', () => {
  it('builds a filesystem stdio entry and defers no secrets', () => {
    const template = findMcpTemplate('filesystem')!;
    const entry = buildMcpServerEntry(template, { arg: '~/项目' });
    expect(entry.config.type).toBe('stdio');
    expect(entry.config.command).toBe('npx');
    expect(entry.config.args).toContain('@modelcontextprotocol/server-filesystem');
    expect(entry.config.args).toContain('~/项目');
    expect(entry.pendingSecrets).toHaveLength(0);
    expect(entry.name.startsWith('filesystem')).toBe(true);
  });

  it('builds the official GitHub HTTP endpoint and injects its PAT as a header', () => {
    const template = findMcpTemplate('github')!;
    const entry = buildMcpServerEntry(template);

    expect(template.transport).toBe('streamableHttp');
    expect(entry.config).toEqual({
      type: 'streamableHttp',
      url: 'https://api.githubcopilot.com/mcp/',
    });
    expect(entry.pendingSecrets).toEqual([
      expect.objectContaining({ key: 'Authorization', target: 'header' }),
    ]);
    expect(entry.oauth).toBe(false);
    expect(
      applyMcpSecrets(entry.config, entry.pendingSecrets, {
        Authorization: 'Bearer github_pat_secret',
      }).headers
    ).toEqual({ Authorization: 'Bearer github_pat_secret' });
    expect(JSON.stringify(entry.config)).not.toContain('github_pat_secret');
  });

  it('exposes Linear as OAuth-by-default while GitHub remains PAT-based', () => {
    const entry = buildMcpServerEntry(findMcpTemplate('linear')!);
    expect(entry).toMatchObject({
      name: 'linear',
      oauth: true,
      pendingSecrets: [],
      config: {
        type: 'streamableHttp',
        url: 'https://mcp.linear.app/mcp',
        auth: { kind: 'oauth' },
      },
    });
    expect(buildMcpServerEntry(findMcpTemplate('github')!).oauth).toBe(false);
  });
});

describe('applyMcpSecrets', () => {
  it('injects an env secret without mutating the source config', () => {
    const template = findMcpTemplate('notion')!;
    const entry = buildMcpServerEntry(template);
    const out = applyMcpSecrets(entry.config, entry.pendingSecrets, {
      NOTION_API_KEY: 'secret_value',
    });
    expect(out.env?.NOTION_API_KEY).toBe('secret_value');
    // Source config is untouched (secret only lives on the returned copy).
    expect(entry.config.env?.NOTION_API_KEY).toBeUndefined();
  });

  it('injects a header secret into the headers map', () => {
    const out = applyMcpSecrets(
      { type: 'streamableHttp', url: 'https://example.com/mcp' },
      [{ key: 'Authorization', label: 'Auth', target: 'header' }],
      { Authorization: 'Bearer token' }
    );
    expect(out.headers?.Authorization).toBe('Bearer token');
  });

  it('skips empty / whitespace secret values', () => {
    const out = applyMcpSecrets(
      { type: 'stdio', command: 'npx' },
      [{ key: 'TOKEN', label: 'Token', target: 'env' }],
      { TOKEN: '   ' }
    );
    expect(out.env?.TOKEN).toBeUndefined();
  });
});
