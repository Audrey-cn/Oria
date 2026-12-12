import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseOriaCoreLocalizations } from './oria-core-localizations.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultPolicyPath = path.join(
  projectRoot,
  'docs/oria-core/2026-08-22-v0205-reconciliation-policy.json'
);
const LEDGER_KEYS = ['schemaVersion', 'baseCommit', 'targetCommit', 'entries'];
const ENTRY_KEYS = ['path', 'reason', 'disposition', 'destination', 'verification'];
const POLICY_KEYS = [
  'schemaVersion',
  'historicalBaseCommit',
  'targetCommit',
  'expected',
  'derivedLocalizedPaths',
];
const POLICY_EXPECTED_KEYS = ['historicalEntries', 'localizedPaths', 'dispositions'];
const DERIVED_LOCALIZATION_KEYS = ['path', 'reason', 'sourcePath', 'sourceDisposition'];
const DISPOSITIONS = new Set([
  'upstream-adopted',
  'carry-forward',
  'adapter-move',
  'namespace-move',
  'remove',
]);
const MOVE_DISPOSITIONS = new Set(['adapter-move', 'namespace-move']);
const NULL_DESTINATION_DISPOSITIONS = new Set(['upstream-adopted', 'remove']);
const LOCALIZED_DESTINATION_DISPOSITIONS = new Set(['carry-forward', 'namespace-move']);
const ADAPTER_MOVE_DESTINATIONS = new Map([
  [
    'apps/desktop/src/app/session/hooks/use-session-actions.test.tsx',
    'tests/unit/oria-core-runtime-service.test.ts',
  ],
  [
    'apps/desktop/src/app/session/hooks/use-session-actions/index.ts',
    'electron/modules/oria-engine/service.ts',
  ],
  ['apps/desktop/src/store/updates.test.ts', 'tests/unit/oria-core-runtime-service.test.ts'],
  ['apps/desktop/src/store/updates.ts', 'electron/modules/oria-engine/service.ts'],
]);
const NAMESPACE_MOVE_DESTINATIONS = new Map([
  [
    'tests/tui_gateway/test_profiles_management.py',
    'tests/tui_gateway/test_newcc_profiles.py',
  ],
]);

function record(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field}: expected an object`);
  }
  return value;
}

function exactKeys(value, keys, field) {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) throw new Error(`${field}: unexpected key "${key}"`);
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) throw new Error(`${field}: missing key "${key}"`);
  }
}

function nonEmptyString(value, field) {
  if (typeof value !== 'string' || !/\S/.test(value)) {
    throw new Error(`${field}: expected a non-empty string`);
  }
  return value;
}

function gitCommit(value, field) {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/.test(value)) {
    throw new Error(`${field}: expected a lowercase 40-character Git object ID`);
  }
  return value;
}

function nonNegativeInteger(value, field) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${field}: expected a non-negative integer`);
  }
  return value;
}

function normalizedRelativePath(value, field) {
  if (typeof value !== 'string') {
    throw new Error(`${field}: expected a safe normalized relative path`);
  }
  const segments = value.split('/');
  if (
    !value ||
    value.includes('\\') ||
    path.posix.isAbsolute(value) ||
    path.posix.normalize(value) !== value ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`${field}: expected a safe normalized relative path`);
  }
  return value;
}

function parsedManifest(value) {
  try {
    return parseOriaCoreLocalizations(value);
  } catch (error) {
    throw new Error(`manifest: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parsedPolicy(value) {
  const policy = record(value, 'policy');
  exactKeys(policy, POLICY_KEYS, 'policy');
  if (policy.schemaVersion !== 1) throw new Error('policy.schemaVersion: expected 1');
  const expected = record(policy.expected, 'policy.expected');
  exactKeys(expected, POLICY_EXPECTED_KEYS, 'policy.expected');
  const dispositions = record(expected.dispositions, 'policy.expected.dispositions');
  exactKeys(dispositions, [...DISPOSITIONS].sort(), 'policy.expected.dispositions');
  for (const disposition of DISPOSITIONS) {
    nonNegativeInteger(dispositions[disposition], `policy.expected.dispositions.${disposition}`);
  }
  if (!Array.isArray(policy.derivedLocalizedPaths)) {
    throw new Error('policy.derivedLocalizedPaths: expected an array');
  }
  const derivedSourcePaths = new Set();
  const derivedLocalizedPaths = policy.derivedLocalizedPaths.map((value, index) => {
    const field = `policy.derivedLocalizedPaths[${index}]`;
    const derived = record(value, field);
    exactKeys(derived, DERIVED_LOCALIZATION_KEYS, field);
    const sourceDisposition = nonEmptyString(
      derived.sourceDisposition,
      `${field}.sourceDisposition`
    );
    if (!DISPOSITIONS.has(sourceDisposition)) {
      throw new Error(`${field}.sourceDisposition: unknown disposition "${sourceDisposition}"`);
    }
    const sourcePath = normalizedRelativePath(derived.sourcePath, `${field}.sourcePath`);
    if (derivedSourcePaths.has(sourcePath)) {
      throw new Error(`${field}.sourcePath: duplicate source path "${sourcePath}"`);
    }
    derivedSourcePaths.add(sourcePath);
    return {
      path: normalizedRelativePath(derived.path, `${field}.path`),
      reason: nonEmptyString(derived.reason, `${field}.reason`),
      sourcePath,
      sourceDisposition,
    };
  });
  return {
    historicalBaseCommit: gitCommit(policy.historicalBaseCommit, 'policy.historicalBaseCommit'),
    targetCommit: gitCommit(policy.targetCommit, 'policy.targetCommit'),
    expected: {
      historicalEntries: nonNegativeInteger(
        expected.historicalEntries,
        'policy.expected.historicalEntries'
      ),
      localizedPaths: nonNegativeInteger(expected.localizedPaths, 'policy.expected.localizedPaths'),
      dispositions,
    },
    derivedLocalizedPaths,
  };
}

export function validateOriaCoreReconciliation(manifestValue, ledgerValue, policyValue) {
  const manifest = parsedManifest(manifestValue);
  const policy = parsedPolicy(policyValue);
  const ledger = record(ledgerValue, 'ledger');
  exactKeys(ledger, LEDGER_KEYS, 'ledger');
  if (ledger.schemaVersion !== 1) throw new Error('ledger.schemaVersion: expected 1');
  if (ledger.baseCommit !== policy.historicalBaseCommit) {
    throw new Error(`ledger.baseCommit: expected ${policy.historicalBaseCommit}`);
  }
  if (ledger.targetCommit !== policy.targetCommit) {
    throw new Error(`ledger.targetCommit: expected ${policy.targetCommit}`);
  }
  if (ledger.targetCommit !== manifest.baseCommit) {
    throw new Error(`ledger.targetCommit: expected ${manifest.baseCommit}`);
  }
  if (!Array.isArray(ledger.entries)) throw new Error('ledger.entries: expected an array');

  const localizationEntries = [
    ...manifest.modified,
    ...manifest.added,
    ...manifest.deleted,
  ];
  const localizationByPath = new Map(
    localizationEntries.map((entry) => [entry.path, entry])
  );
  const seenPaths = new Set();
  const entriesByPath = new Map();
  const expectedLocalizedPaths = new Map();
  const dispositionCounts = Object.fromEntries([...DISPOSITIONS].map((name) => [name, 0]));
  const reasonCounts = Object.fromEntries(Object.keys(manifest.reasons).map((reason) => [reason, 0]));

  const addExpectedLocalizedPath = (entryPath, reason, field) => {
    if (expectedLocalizedPaths.has(entryPath)) {
      throw new Error(`${field}: duplicate localized output "${entryPath}"`);
    }
    expectedLocalizedPaths.set(entryPath, reason);
  };

  for (const [index, rawEntry] of ledger.entries.entries()) {
    const field = `ledger.entries[${index}]`;
    const entry = record(rawEntry, field);
    exactKeys(entry, ENTRY_KEYS, field);
    const entryPath = normalizedRelativePath(entry.path, `${field}.path`);
    if (seenPaths.has(entryPath)) {
      throw new Error(`${field}.path: duplicate path "${entryPath}"`);
    }
    seenPaths.add(entryPath);

    const reason = nonEmptyString(entry.reason, `${field}.reason`);
    if (!Object.hasOwn(manifest.reasons, reason)) {
      throw new Error(`${field}.reason: unknown manifest reason "${reason}"`);
    }
    const localization = localizationByPath.get(entryPath);
    if (localization && localization.reason !== reason) {
      throw new Error(
        `${field}.reason: expected "${localization.reason}" for localized path "${entryPath}"`
      );
    }

    const disposition = nonEmptyString(entry.disposition, `${field}.disposition`);
    if (!DISPOSITIONS.has(disposition)) {
      throw new Error(`${field}.disposition: unknown disposition "${disposition}"`);
    }
    if (MOVE_DISPOSITIONS.has(disposition)) {
      if (entry.destination === null || entry.destination === undefined) {
        throw new Error(`${field}.destination: ${disposition} requires a destination`);
      }
      const destination = normalizedRelativePath(entry.destination, `${field}.destination`);
      if (destination === entryPath) {
        throw new Error(`${field}.destination: ${disposition} must differ from source`);
      }
      const approvedDestinations =
        disposition === 'adapter-move'
          ? ADAPTER_MOVE_DESTINATIONS
          : NAMESPACE_MOVE_DESTINATIONS;
      const expectedDestination = approvedDestinations.get(entryPath);
      if (!expectedDestination) {
        throw new Error(`${field}.path: ${disposition} is not approved for "${entryPath}"`);
      }
      if (destination !== expectedDestination) {
        const requirement =
          disposition === 'adapter-move'
            ? 'approved New CC destination'
            : 'mandatory New CC Profile destination';
        throw new Error(
          `${field}.destination: ${disposition} requires ${requirement} "${expectedDestination}"`
        );
      }
    } else if (NULL_DESTINATION_DISPOSITIONS.has(disposition)) {
      if (entry.destination !== null) {
        throw new Error(`${field}.destination: ${disposition} requires null`);
      }
    } else if (entry.destination !== entryPath) {
      throw new Error(`${field}.destination: carry-forward requires "${entryPath}"`);
    }

    nonEmptyString(entry.verification, `${field}.verification`);
    entriesByPath.set(entryPath, { reason, disposition });
    if (LOCALIZED_DESTINATION_DISPOSITIONS.has(disposition)) {
      addExpectedLocalizedPath(entry.destination, reason, field);
    }
    dispositionCounts[disposition] += 1;
    reasonCounts[reason] += 1;
  }

  if (ledger.entries.length !== policy.expected.historicalEntries) {
    throw new Error(`ledger.entries: expected ${policy.expected.historicalEntries} historical entries`);
  }
  for (const disposition of DISPOSITIONS) {
    if (dispositionCounts[disposition] !== policy.expected.dispositions[disposition]) {
      throw new Error(
        `ledger.entries: expected ${policy.expected.dispositions[disposition]} ${disposition} entries`
      );
    }
  }
  for (const [index, derived] of policy.derivedLocalizedPaths.entries()) {
    const source = entriesByPath.get(derived.sourcePath);
    const field = `policy.derivedLocalizedPaths[${index}]`;
    if (!source) throw new Error(`${field}.sourcePath: missing ledger entry "${derived.sourcePath}"`);
    if (source.reason !== derived.reason) {
      throw new Error(`${field}.reason: expected "${source.reason}" from source entry`);
    }
    if (source.disposition !== derived.sourceDisposition) {
      throw new Error(`${field}.sourceDisposition: expected "${source.disposition}" from source entry`);
    }
    addExpectedLocalizedPath(derived.path, derived.reason, field);
  }
  if (expectedLocalizedPaths.size !== policy.expected.localizedPaths) {
    throw new Error(
      `localized paths: expected ${policy.expected.localizedPaths}, received ${expectedLocalizedPaths.size}`
    );
  }

  for (const [localizedPath, reason] of [...expectedLocalizedPaths.entries()].sort()) {
    const localization = localizationByPath.get(localizedPath);
    if (!localization) {
      throw new Error(`ledger.entries: missing localized path "${localizedPath}"`);
    }
    if (localization.reason !== reason) {
      throw new Error(`localized path "${localizedPath}": expected reason "${reason}"`);
    }
  }
  for (const localizedPath of [...localizationByPath.keys()].sort()) {
    if (!expectedLocalizedPaths.has(localizedPath)) {
      throw new Error(`ledger.entries: unexpected localized path "${localizedPath}"`);
    }
  }

  return {
    total: ledger.entries.length,
    dispositionCounts,
    reasonCounts,
  };
}

function parseArguments(argv) {
  if (argv.length !== 4) {
    throw new Error('usage: --manifest <path> --ledger <path>');
  }
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag !== '--manifest' && flag !== '--ledger') {
      throw new Error(`arguments: unknown flag "${flag}"`);
    }
    if (Object.hasOwn(options, flag)) {
      throw new Error(`arguments: duplicate flag "${flag}"`);
    }
    if (!value || value.startsWith('--')) {
      throw new Error(`arguments: ${flag} requires a path`);
    }
    options[flag] = value;
  }
  if (!options['--manifest'] || !options['--ledger']) {
    throw new Error('usage: --manifest <path> --ledger <path>');
  }
  return { manifestPath: options['--manifest'], ledgerPath: options['--ledger'] };
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`${label} "${filePath}": ${error instanceof Error ? error.message : error}`);
  }
}

async function main() {
  const { manifestPath, ledgerPath } = parseArguments(process.argv.slice(2));
  const manifest = await readJson(manifestPath, 'manifest');
  const ledger = await readJson(ledgerPath, 'ledger');
  const policy = await readJson(defaultPolicyPath, 'policy');
  const result = validateOriaCoreReconciliation(manifest, ledger, policy);
  process.stdout.write(`Oria Core reconciliation verified: ${result.total} entries\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
