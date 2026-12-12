import { describe, expect, it, vi } from 'vitest';
import type { McpStaticCredentialRecord, OAuthVault } from '../../electron/modules/mcp/oauth-vault';
import { McpStaticCredentialStore } from '../../electron/modules/mcp/static-credential-store';
import type { McpServerConfig } from '../../electron/modules/mcp/types';

function harness() {
  const records = new Map<string, McpStaticCredentialRecord>();
  const vault = {
    assertAvailable: vi.fn(async () => undefined),
    writeStaticCredentials: vi.fn(async (record: McpStaticCredentialRecord) => {
      records.set(record.credentialRef, structuredClone(record));
    }),
    readStaticCredentials: vi.fn(async (credentialRef: string) => {
      const record = records.get(credentialRef);
      return record ? structuredClone(record) : undefined;
    }),
    delete: vi.fn(async (credentialRef: string) => records.delete(credentialRef)),
  } as unknown as OAuthVault;
  const refs = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  return {
    records,
    vault,
    store: new McpStaticCredentialStore({
      vault,
      createCredentialRef: () => refs.shift()!,
      now: () => '2026-07-31T00:00:00.000Z',
    }),
  };
}

describe('MCP static credential config boundary', () => {
  it('persists pending plaintext before vault writes and finalizes the whole map atomically', async () => {
    const { store } = harness();
    const writes: Array<Record<string, McpServerConfig>> = [];
    const legacy = {
      local: {
        type: 'stdio' as const,
        command: 'npx',
        env: { TOKEN: 'legacy-secret' },
        disabled: true,
      },
      public: {
        type: 'streamableHttp' as const,
        url: 'https://public.example.test/mcp',
        disabled: true,
      },
    };

    const active = await store.migrateConfigMap(legacy, async (configs) => {
      writes.push(structuredClone(configs));
    });

    expect(writes).toHaveLength(2);
    expect(writes[0].local).toMatchObject({
      env: { TOKEN: 'legacy-secret' },
      credentials: { migration: 'pending' },
    });
    expect(writes[1].local).not.toHaveProperty('env');
    expect(writes[1].local.credentials).not.toHaveProperty('migration');
    expect(active).toEqual(writes[1]);
    expect(active.public).toEqual(legacy.public);
  });

  it('migrates legacy plaintext through a recoverable pending state', async () => {
    const { store, records } = harness();
    const legacy: McpServerConfig = {
      type: 'stdio',
      command: 'npx',
      args: ['server.mjs'],
      env: { TOKEN: 'legacy-secret' },
      disabled: true,
    };

    const pending = store.stageLegacyConfig(legacy);
    expect(pending).toEqual({
      ...legacy,
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
        migration: 'pending',
      },
    });

    const active = await store.commitStagedConfig(pending);
    expect(active).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['server.mjs'],
      disabled: true,
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    });
    expect(records.get('11111111-1111-4111-8111-111111111111')?.env).toEqual({
      TOKEN: 'legacy-secret',
    });
    await expect(store.materializeConfig(active)).resolves.toEqual(legacy);
  });

  it('preserves a credential reference only while the runtime identity is unchanged', async () => {
    const { store, records } = harness();
    records.set('11111111-1111-4111-8111-111111111111', {
      version: 1,
      kind: 'mcp-static',
      credentialRef: '11111111-1111-4111-8111-111111111111',
      headers: { Authorization: 'Bearer old' },
      updatedAt: '2026-07-31T00:00:00.000Z',
    });
    const current: McpServerConfig = {
      type: 'streamableHttp',
      url: 'https://old.example.test/mcp',
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    };

    await expect(
      store.prepareMutation(
        { type: 'streamableHttp', url: 'https://old.example.test/mcp', timeout: 10_000 },
        current
      )
    ).resolves.toMatchObject({
      config: { credentials: current.credentials },
    });

    await expect(
      store.prepareMutation(
        { type: 'streamableHttp', url: 'https://new.example.test/mcp', timeout: 10_000 },
        current
      )
    ).resolves.toEqual({
      config: {
        type: 'streamableHttp',
        url: 'https://new.example.test/mcp',
        timeout: 10_000,
      },
      previousCredentialRef: '11111111-1111-4111-8111-111111111111',
    });
  });

  it('drops a static binding when the same endpoint switches to OAuth', async () => {
    const { store } = harness();
    const current: McpServerConfig = {
      type: 'streamableHttp',
      url: 'https://example.test/mcp',
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    };

    await expect(
      store.prepareMutation(
        {
          type: 'streamableHttp',
          url: 'https://example.test/mcp',
          auth: {
            kind: 'oauth',
            credentialRef: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          },
        },
        current
      )
    ).resolves.toEqual({
      config: {
        type: 'streamableHttp',
        url: 'https://example.test/mcp',
        auth: {
          kind: 'oauth',
          credentialRef: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        },
      },
      previousCredentialRef: '11111111-1111-4111-8111-111111111111',
    });
  });

  it('encrypts replacement values before returning a persistable config', async () => {
    const { store, records } = harness();
    const prepared = await store.prepareMutation({
      type: 'streamableHttp',
      url: 'https://new.example.test/mcp',
      headers: { Authorization: 'Bearer replacement' },
    });

    expect(prepared.config).toEqual({
      type: 'streamableHttp',
      url: 'https://new.example.test/mcp',
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    });
    expect(prepared.createdCredentialRef).toBe('11111111-1111-4111-8111-111111111111');
    expect(records.get(prepared.createdCredentialRef!)?.headers).toEqual({
      Authorization: 'Bearer replacement',
    });
  });

  it('removes a just-written record when verification throws before the ref can be returned', async () => {
    const { store, vault } = harness();
    vi.mocked(vault.readStaticCredentials).mockRejectedValueOnce(new Error('decrypt failed'));

    await expect(
      store.prepareMutation({
        type: 'stdio',
        command: 'npx',
        env: { TOKEN: 'replacement' },
      })
    ).rejects.toThrow('decrypt failed');
    expect(vault.delete).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111');
  });

  it('retains only opaque migration binding state after seeding active credentials', async () => {
    const { store, records } = harness();
    const envCredentialRef = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const headerCredentialRef = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const envSecret = 'seeded-env-plaintext-secret';
    const headerSecret = 'Bearer seeded-header-plaintext-secret';
    records.set(envCredentialRef, {
      version: 1,
      kind: 'mcp-static',
      credentialRef: envCredentialRef,
      env: { TOKEN: envSecret },
      updatedAt: '2026-07-31T00:00:00.000Z',
    });
    records.set(headerCredentialRef, {
      version: 1,
      kind: 'mcp-static',
      credentialRef: headerCredentialRef,
      headers: { Authorization: headerSecret },
      updatedAt: '2026-07-31T00:00:00.000Z',
    });

    await store.seedMigrationBindings([
      {
        type: 'stdio',
        command: 'npx',
        args: ['server.mjs'],
        credentials: { kind: 'mcp-static', credentialRef: envCredentialRef },
      },
      {
        type: 'streamableHttp',
        url: 'https://headers.example.test/mcp',
        credentials: { kind: 'mcp-static', credentialRef: headerCredentialRef },
      },
    ]);

    const migrationBindings = (store as unknown as { migrationBindings: unknown })
      .migrationBindings;
    expect(migrationBindings).toEqual([
      {
        fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        credentialRef: envCredentialRef,
      },
      {
        fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        credentialRef: headerCredentialRef,
      },
    ]);
    const retainedState = JSON.stringify(migrationBindings);
    expect(retainedState).not.toContain(envSecret);
    expect(retainedState).not.toContain(headerSecret);
  });

  it('retains every exact migration fingerprint that shares a credential reference', async () => {
    const { store, records } = harness();
    const credentialRef = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const sharedEnv = { TOKEN: 'shared-seeded-secret' };
    records.set(credentialRef, {
      version: 1,
      kind: 'mcp-static',
      credentialRef,
      env: sharedEnv,
      updatedAt: '2026-07-31T00:00:00.000Z',
    });
    const first = {
      type: 'stdio' as const,
      command: 'npx',
      args: ['settings-server.mjs'],
    };
    const second = {
      type: 'stdio' as const,
      command: 'npx',
      args: ['ownership-server.mjs'],
    };

    await store.seedMigrationBindings([
      {
        ...first,
        credentials: { kind: 'mcp-static', credentialRef },
      },
      {
        ...second,
        credentials: { kind: 'mcp-static', credentialRef },
      },
    ]);

    const migrationBindings = (
      store as unknown as {
        migrationBindings: Array<{ fingerprint: string; credentialRef: string }>;
      }
    ).migrationBindings.filter((binding) => binding.credentialRef === credentialRef);
    expect(migrationBindings).toHaveLength(2);
    expect(new Set(migrationBindings.map((binding) => binding.fingerprint)).size).toBe(2);
    expect(store.stageLegacyConfig({ ...first, env: sharedEnv }).credentials?.credentialRef).toBe(
      credentialRef
    );
    expect(store.stageLegacyConfig({ ...second, env: sharedEnv }).credentials?.credentialRef).toBe(
      credentialRef
    );
  });

  it('does not reuse migration refs across dense and sparse argument arrays', () => {
    const { store } = harness();
    const env = { TOKEN: 'array-shape-secret' };
    const dense = store.stageLegacyConfig({
      type: 'stdio',
      command: 'npx',
      args: [],
      env,
    });
    const sparseArgs = new Array<string>(1);
    const sparse = store.stageLegacyConfig({
      type: 'stdio',
      command: 'npx',
      args: sparseArgs,
      env,
    });

    expect(dense.credentials?.credentialRef).toBe('11111111-1111-4111-8111-111111111111');
    expect(sparse.credentials?.credentialRef).toBe('22222222-2222-4222-8222-222222222222');
    const migrationBindings = (
      store as unknown as {
        migrationBindings: Array<{ fingerprint: string }>;
      }
    ).migrationBindings;
    expect(new Set(migrationBindings.map((binding) => binding.fingerprint)).size).toBe(2);
  });

  it('reuses one migration ref for identical settings and ownership copies', async () => {
    const { store, vault, records } = harness();
    const legacy = {
      type: 'stdio' as const,
      command: 'npx',
      args: ['server.mjs'],
      env: { TOKEN: 'shared-secret' },
    };
    const first = await store.migrateConfigMap({ settings: legacy }, async () => undefined);
    const second = await store.migrateConfigMap({ ownership: legacy }, async () => undefined);

    expect(first.settings.credentials?.credentialRef).toBe(
      second.ownership.credentials?.credentialRef
    );

    const restarted = new McpStaticCredentialStore({
      vault,
      createCredentialRef: () => '99999999-9999-4999-8999-999999999999',
      now: () => '2026-07-31T00:00:00.000Z',
    });
    await restarted.seedMigrationBindings([first.settings]);
    const afterRestart = await restarted.migrateConfigMap(
      { ownership: legacy },
      async () => undefined
    );
    expect(afterRestart.ownership.credentials?.credentialRef).toBe(
      first.settings.credentials?.credentialRef
    );

    const supersededRef = '99999999-9999-4999-8999-999999999999';
    records.set(supersededRef, {
      version: 1,
      kind: 'mcp-static',
      credentialRef: supersededRef,
      env: { TOKEN: 'shared-secret' },
      updatedAt: '2026-07-31T00:00:00.000Z',
    });
    const recovered = await restarted.migrateConfigMap(
      {
        ownership: {
          ...legacy,
          credentials: {
            kind: 'mcp-static',
            credentialRef: supersededRef,
            migration: 'pending',
          },
        },
      },
      async () => undefined
    );
    expect(recovered.ownership.credentials?.credentialRef).toBe(
      first.settings.credentials?.credentialRef
    );
    expect(records.has(supersededRef)).toBe(false);
  });

  it('evicts migration bindings after deleting an unreferenced credential', async () => {
    const { store, records } = harness();
    const credentialRef = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const firstLegacy: McpServerConfig = {
      type: 'stdio',
      command: 'npx',
      args: ['settings-server.mjs'],
      env: { TOKEN: 'deleted-migration-secret' },
    };
    const secondLegacy: McpServerConfig = {
      type: 'stdio',
      command: 'npx',
      args: ['ownership-server.mjs'],
      env: { TOKEN: 'deleted-migration-secret' },
    };
    records.set(credentialRef, {
      version: 1,
      kind: 'mcp-static',
      credentialRef,
      env: { TOKEN: 'deleted-migration-secret' },
      updatedAt: '2026-07-31T00:00:00.000Z',
    });
    await store.seedMigrationBindings([
      {
        type: 'stdio',
        command: 'npx',
        args: ['settings-server.mjs'],
        credentials: { kind: 'mcp-static', credentialRef },
      },
      {
        type: 'stdio',
        command: 'npx',
        args: ['ownership-server.mjs'],
        credentials: { kind: 'mcp-static', credentialRef },
      },
    ]);
    const migrationBindings = (
      store as unknown as {
        migrationBindings: Array<{ credentialRef: string }>;
      }
    ).migrationBindings;
    expect(
      migrationBindings.filter((binding) => binding.credentialRef === credentialRef)
    ).toHaveLength(2);

    await expect(store.deleteIfUnreferenced(credentialRef, new Set())).resolves.toBe(true);

    expect(migrationBindings.filter((binding) => binding.credentialRef === credentialRef)).toEqual(
      []
    );
    expect(store.stageLegacyConfig(firstLegacy).credentials?.credentialRef).toBe(
      '11111111-1111-4111-8111-111111111111'
    );
    expect(store.stageLegacyConfig(secondLegacy).credentials?.credentialRef).toBe(
      '22222222-2222-4222-8222-222222222222'
    );
  });

  it('deletes only records that are absent from both settings and ownership references', async () => {
    const { store, records, vault } = harness();
    const credentialRef = '11111111-1111-4111-8111-111111111111';
    records.set(credentialRef, {
      version: 1,
      kind: 'mcp-static',
      credentialRef,
      env: { TOKEN: 'secret' },
      updatedAt: '2026-07-31T00:00:00.000Z',
    });

    store.setAdditionalReferenceProvider(() => new Set([credentialRef]));
    await expect(store.deleteIfUnreferenced(credentialRef, new Set())).resolves.toBe(false);
    expect(vault.delete).not.toHaveBeenCalled();

    store.setAdditionalReferenceProvider(() => new Set());
    await expect(store.deleteIfUnreferenced(credentialRef, new Set([credentialRef]))).resolves.toBe(
      false
    );
    expect(vault.delete).not.toHaveBeenCalled();

    await expect(store.deleteIfUnreferenced(credentialRef, new Set())).resolves.toBe(true);
    expect(vault.delete).toHaveBeenCalledWith(credentialRef);
  });

  it('never deletes an OAuth record through the static credential cleanup path', async () => {
    const { store, vault } = harness();
    vi.mocked(vault.readStaticCredentials).mockRejectedValueOnce(
      new Error('MCP static credential record failed integrity validation.')
    );

    await expect(store.deleteIfUnreferenced('oauth-ref', new Set())).rejects.toThrow(/integrity/i);
    expect(vault.delete).not.toHaveBeenCalled();
  });
});
