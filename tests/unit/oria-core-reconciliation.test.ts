import { describe, expect, it } from 'vitest';

import { validateOriaCoreReconciliation } from '../../tools/verify-oria-core-reconciliation.mjs';

const BASE_COMMIT = 'a'.repeat(40);
const TARGET_COMMIT = 'b'.repeat(40);

function policyFixture() {
  return {
    schemaVersion: 1,
    historicalBaseCommit: BASE_COMMIT,
    targetCommit: TARGET_COMMIT,
    expected: {
      historicalEntries: 2,
      localizedPaths: 2,
      dispositions: {
        'carry-forward': 2,
        'adapter-move': 0,
        'namespace-move': 0,
        'upstream-adopted': 0,
        remove: 0,
      },
    },
    derivedLocalizedPaths: [],
  };
}

function validate(
  manifest = manifestFixture(),
  ledger = ledgerFixture(),
  policy = policyFixture()
) {
  return validateOriaCoreReconciliation(manifest, ledger, policy);
}

function manifestFixture() {
  return {
    schemaVersion: 2,
    baseCommit: TARGET_COMMIT,
    reasons: {
      'newcc-runtime-integration': 'New CC runtime integration behavior.',
    },
    modified: [
      {
        path: 'agent/runtime.py',
        upstreamSha256: 'a'.repeat(64),
        currentSha256: 'b'.repeat(64),
        reason: 'newcc-runtime-integration',
      },
    ],
    added: [
      {
        path: 'tests/test_runtime.py',
        currentSha256: 'c'.repeat(64),
        executable: false,
        reason: 'newcc-runtime-integration',
      },
    ],
    deleted: [],
  };
}

function ledgerFixture() {
  return {
    schemaVersion: 1,
    baseCommit: BASE_COMMIT,
    targetCommit: TARGET_COMMIT,
    entries: [
      {
        path: 'agent/runtime.py',
        reason: 'newcc-runtime-integration',
        disposition: 'carry-forward',
        destination: 'agent/runtime.py',
        verification: 'tests/test_runtime.py',
      },
      {
        path: 'tests/test_runtime.py',
        reason: 'newcc-runtime-integration',
        disposition: 'carry-forward',
        destination: 'tests/test_runtime.py',
        verification: 'tests/test_runtime.py',
      },
    ],
  };
}

describe('Hermes reconciliation ledger validation', () => {
  it('accepts a complete ledger with exact localization coverage', () => {
    expect(() => validate()).not.toThrow();
  });

  it('rejects a localization manifest that omits a ledger output', () => {
    const manifest = manifestFixture();
    manifest.added = [];

    expect(() => validate(manifest, ledgerFixture())).toThrow(
      'ledger.entries: missing localized path "tests/test_runtime.py"'
    );
  });

  it('rejects duplicate ledger paths', () => {
    const ledger = ledgerFixture();
    ledger.entries.push({ ...ledger.entries[0] });

    expect(() => validate(manifestFixture(), ledger)).toThrow(
      'ledger.entries[2].path: duplicate path "agent/runtime.py"'
    );
  });

  it('rejects an unknown disposition', () => {
    const ledger = ledgerFixture();
    ledger.entries[0].disposition = 'keep';

    expect(() => validate(manifestFixture(), ledger)).toThrow(
      'ledger.entries[0].disposition: unknown disposition "keep"'
    );
  });

  it.each(['adapter-move', 'namespace-move'])(
    'requires a destination for %s entries',
    (disposition) => {
      const ledger = ledgerFixture();
      ledger.entries[0].disposition = disposition;
      ledger.entries[0].destination = null;

      expect(() => validate(manifestFixture(), ledger)).toThrow(
        `ledger.entries[0].destination: ${disposition} requires a destination`
      );
    }
  );

  it.each([null, 'agent/renamed-runtime.py'])(
    'requires carry-forward destinations to equal their source path, received %s',
    (destination) => {
      const ledger = ledgerFixture();
      ledger.entries[0].destination = destination;

      expect(() => validate(manifestFixture(), ledger)).toThrow(
        'ledger.entries[0].destination: carry-forward requires "agent/runtime.py"'
      );
    }
  );

  it.each(['adapter-move', 'namespace-move'])(
    'rejects a %s destination that equals its source path',
    (disposition) => {
      const ledger = ledgerFixture();
      ledger.entries[0].disposition = disposition;

      expect(() => validate(manifestFixture(), ledger)).toThrow(
        `ledger.entries[0].destination: ${disposition} must differ from source`
      );
    }
  );

  it('rejects adapter moves outside the approved New CC Electron boundary', () => {
    const manifest = manifestFixture();
    const ledger = ledgerFixture();
    const source = 'apps/desktop/src/store/updates.ts';
    manifest.modified[0].path = source;
    ledger.entries[0] = {
      ...ledger.entries[0],
      path: source,
      disposition: 'adapter-move',
      destination: 'tui_gateway/methods_session.py',
    };

    expect(() => validate(manifest, ledger)).toThrow(
      'ledger.entries[0].destination: adapter-move requires approved New CC destination "electron/modules/oria-engine/service.ts"'
    );
  });

  it('rejects Profile namespace moves that do not use the mandatory test destination', () => {
    const manifest = manifestFixture();
    const ledger = ledgerFixture();
    const source = 'tests/tui_gateway/test_profiles_management.py';
    manifest.modified[0].path = source;
    ledger.entries[0] = {
      ...ledger.entries[0],
      path: source,
      disposition: 'namespace-move',
      destination: 'tui_gateway/methods_newcc_profiles.py',
    };

    expect(() => validate(manifest, ledger)).toThrow(
      'ledger.entries[0].destination: namespace-move requires mandatory New CC Profile destination "tests/tui_gateway/test_newcc_profiles.py"'
    );
  });

  it('rejects empty verification evidence', () => {
    const ledger = ledgerFixture();
    ledger.entries[0].verification = '   ';

    expect(() => validate(manifestFixture(), ledger)).toThrow(
      'ledger.entries[0].verification: expected a non-empty string'
    );
  });

  it('rejects unexpected ledger and entry keys', () => {
    const ledgerWithExtraKey = { ...ledgerFixture(), note: 'not part of schema v1' };
    expect(() => validate(manifestFixture(), ledgerWithExtraKey)).toThrow(
      'ledger: unexpected key "note"'
    );

    const ledgerWithExtraEntryKey = ledgerFixture();
    Object.assign(ledgerWithExtraEntryKey.entries[0], { note: 'not part of schema v1' });
    expect(() => validate(manifestFixture(), ledgerWithExtraEntryKey)).toThrow(
      'ledger.entries[0]: unexpected key "note"'
    );
  });

  it.each(['../agent/runtime.py', '/agent/runtime.py', './agent/runtime.py', 'agent\\runtime.py'])(
    'rejects unsafe or non-normalized entry path %s',
    (entryPath) => {
      const ledger = ledgerFixture();
      ledger.entries[0].path = entryPath;

      expect(() => validate(manifestFixture(), ledger)).toThrow(
        'ledger.entries[0].path: expected a safe normalized relative path'
      );
    }
  );

  it('requires the ledger target to match the localized runtime base', () => {
    const wrongTarget = ledgerFixture();
    wrongTarget.targetCommit = '0'.repeat(40);
    expect(() => validate(manifestFixture(), wrongTarget)).toThrow(
      `ledger.targetCommit: expected ${TARGET_COMMIT}`
    );
  });

  it('requires the ledger historical base to match the approved reconciliation policy', () => {
    const wrongBase = ledgerFixture();
    wrongBase.baseCommit = 'd'.repeat(40);

    expect(() => validate(manifestFixture(), wrongBase)).toThrow(
      `ledger.baseCommit: expected ${BASE_COMMIT}`
    );
  });

  it('requires the ledger target to match the current localization base independently of policy', () => {
    const manifest = manifestFixture();
    manifest.baseCommit = 'c'.repeat(40);

    expect(() => validate(manifest, ledgerFixture())).toThrow(
      `ledger.targetCommit: expected ${manifest.baseCommit}`
    );
  });

  it('models a derived localization output from an upstream-adopted source entry', () => {
    const manifest = manifestFixture();
    manifest.added = [
      {
        path: 'tui_gateway/methods_newcc_profiles.py',
        currentSha256: 'c'.repeat(64),
        executable: false,
        reason: 'newcc-runtime-integration',
      },
    ];
    manifest.modified = [];
    const ledger = ledgerFixture();
    ledger.entries = [
      {
        path: 'tui_gateway/methods_profiles.py',
        reason: 'newcc-runtime-integration',
        disposition: 'upstream-adopted',
        destination: null,
        verification: 'tests/tui_gateway/test_newcc_profiles.py',
      },
    ];
    const policy = {
      ...policyFixture(),
      expected: {
        historicalEntries: 1,
        localizedPaths: 1,
        dispositions: {
          'carry-forward': 0,
          'adapter-move': 0,
          'namespace-move': 0,
          'upstream-adopted': 1,
          remove: 0,
        },
      },
      derivedLocalizedPaths: [
        {
          path: 'tui_gateway/methods_newcc_profiles.py',
          reason: 'newcc-runtime-integration',
          sourcePath: 'tui_gateway/methods_profiles.py',
          sourceDisposition: 'upstream-adopted',
        },
      ],
    };

    expect(() => validateOriaCoreReconciliation(manifest, ledger, policy)).not.toThrow();
  });

  it('rejects distinct derived outputs that reuse one upstream-adopted source', () => {
    const manifest = manifestFixture();
    manifest.added = [
      {
        path: 'tui_gateway/methods_newcc_profiles.py',
        currentSha256: 'c'.repeat(64),
        executable: false,
        reason: 'newcc-runtime-integration',
      },
      {
        path: 'tui_gateway/methods_newcc_profiles_extra.py',
        currentSha256: 'd'.repeat(64),
        executable: false,
        reason: 'newcc-runtime-integration',
      },
    ];
    manifest.modified = [];
    const ledger = ledgerFixture();
    ledger.entries = [
      {
        path: 'tui_gateway/methods_profiles.py',
        reason: 'newcc-runtime-integration',
        disposition: 'upstream-adopted',
        destination: null,
        verification: 'tests/tui_gateway/test_newcc_profiles.py',
      },
    ];
    const policy = {
      ...policyFixture(),
      expected: {
        historicalEntries: 1,
        localizedPaths: 2,
        dispositions: {
          'carry-forward': 0,
          'adapter-move': 0,
          'namespace-move': 0,
          'upstream-adopted': 1,
          remove: 0,
        },
      },
      derivedLocalizedPaths: [
        {
          path: 'tui_gateway/methods_newcc_profiles.py',
          reason: 'newcc-runtime-integration',
          sourcePath: 'tui_gateway/methods_profiles.py',
          sourceDisposition: 'upstream-adopted',
        },
        {
          path: 'tui_gateway/methods_newcc_profiles_extra.py',
          reason: 'newcc-runtime-integration',
          sourcePath: 'tui_gateway/methods_profiles.py',
          sourceDisposition: 'upstream-adopted',
        },
      ],
    };

    expect(() => validateOriaCoreReconciliation(manifest, ledger, policy)).toThrow(
      'policy.derivedLocalizedPaths[1].sourcePath: duplicate source path "tui_gateway/methods_profiles.py"'
    );
  });

  it('requires every entry reason to reference the matching localization reason', () => {
    const ledger = ledgerFixture();
    ledger.entries[0].reason = 'unknown-reason';

    expect(() => validate(manifestFixture(), ledger)).toThrow(
      'ledger.entries[0].reason: unknown manifest reason "unknown-reason"'
    );
  });

  it.each(['upstream-adopted', 'remove'])(
    'requires a null destination for %s entries',
    (disposition) => {
      const ledger = ledgerFixture();
      ledger.entries[0].disposition = disposition;

      expect(() => validate(manifestFixture(), ledger)).toThrow(
        `ledger.entries[0].destination: ${disposition} requires null`
      );
    }
  );
});
