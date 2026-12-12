#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

const slices = [
  {
    id: 'slice-0',
    title: 'Release cut planning and trackers',
    patterns: [
      /^docs\/superpowers\/plans\/2026-07-28-core-upgrade-release-cut-plan\.md$/,
      /^tools\/core-upgrade-release-slice-audit\.mjs$/,
      /^tests\/unit\/core-upgrade-release-slice-audit\.test\.ts$/,
      /^TRACKER\.md$/,
      /^DEV-LOG\.md$/,
      /^docs\/ROADMAP\.md$/,
    ],
  },
  {
    id: 'slice-1',
    title: 'Product positioning and architecture decision',
    patterns: [
      /^README\.md$/,
      /^project-meta\/root\/AGENTS\.md$/,
      /^docs\/PRODUCT-POSITIONING\.md$/,
      /^docs\/ROADMAP\.md$/,
      /^docs\/decisions\/0002-self-owned-core-oria-core-experience-parity\.md$/,
      /^docs\/superpowers\/plans\/2026-07-28-self-owned-core-hermes-experience-parity\.md$/,
      /^docs\/superpowers\/plans\/2026-07-28-product-core-program\.md$/,
      /^TRACKER\.md$/,
      /^DEV-LOG\.md$/,
    ],
  },
  {
    id: 'slice-2',
    title: 'Agent Core tool contracts',
    patterns: [
      /^packages\/agent-core\/src\/contracts\/tools(?:\.test)?\.ts$/,
      /^packages\/agent-core\/src\/contracts\/index\.ts$/,
      /^packages\/agent-core\/src\/ports\/tool-host\.ts$/,
      /^electron\/core\/adapters\/tool-registry-host\.ts$/,
      /^electron\/modules\/tool-registry\/types\.ts$/,
      /^tests\/unit\/tool-registry-host\.test\.ts$/,
    ],
  },
  {
    id: 'slice-3',
    title: 'New CC-owned default tools and approval boundary',
    patterns: [
      /^electron\/modules\/tool-registry\/core-tools\//,
      /^electron\/modules\/tool-registry\/tool-builder\.ts$/,
      /^electron\/modules\/tool-registry\/service\.ts$/,
      /^electron\/modules\/tool-registry\/README\.md$/,
      /^electron\/modules\/tool-registry\/approval-manager\.ts$/,
      /^electron\/modules\/tool-registry\/risk-classification\.ts$/,
      /^tests\/unit\/newcc-core-tools\.test\.ts$/,
      /^tests\/unit\/tool-registry-workspace-contract\.test\.ts$/,
      /^tests\/unit\/tool-approval-manager\.test\.ts$/,
      /^tests\/unit\/tool-registry-host\.test\.ts$/,
      /^tests\/electron\/professional-coding-flow\.spec\.ts$/,
    ],
  },
  {
    id: 'slice-4',
    title: 'Owned model transport contracts',
    patterns: [
      /^packages\/agent-core\/src\/contracts\/model(?:\.test)?\.ts$/,
      /^packages\/agent-core\/src\/contracts\/(?:items|turns)\.ts$/,
      /^packages\/agent-core\/src\/loop\/context-estimator(?:\.test)?\.ts$/,
      /^packages\/agent-core\/src\/ports\/model-client\.ts$/,
      /^electron\/core\/adapters\/newcc-model-client\.ts$/,
      /^electron\/modules\/agent-bridge\/newcc-model\//,
      /^tools\/verify-llm-e2e\.mjs$/,
      /^tests\/unit\/newcc-model-(?:anthropic|openai|tool-shim)\.test\.ts$/,
      /^tests\/unit\/agent-bridge-model-selection\.test\.ts$/,
      /^tests\/unit\/assistant-response-model-selection\.test\.ts$/,
    ],
  },
  {
    id: 'slice-5',
    title: 'Retire Cline runtime identity',
    patterns: [
      /^electron\/modules\/agent-bridge\/README\.md$/,
      /^electron\/modules\/agent-bridge\/agent-lifecycle\.ts$/,
      /^electron\/modules\/agent-bridge\/chat-completion-fallback\.ts$/,
      /^electron\/modules\/agent-bridge\/goal-service\.ts$/,
      /^electron\/modules\/agent-bridge\/index\.ts$/,
      /^electron\/modules\/agent-bridge\/instructions\.ts$/,
      /^electron\/modules\/agent-bridge\/ipc\.ts$/,
      /^electron\/modules\/agent-bridge\/kernel(?:\/|-)?.*/,
      /^electron\/modules\/agent-bridge\/provider-registration\.ts$/,
      /^electron\/modules\/agent-bridge\/run-event-persistence\.ts$/,
      /^electron\/modules\/agent-bridge\/run-orchestrator\.ts$/,
      /^electron\/modules\/agent-bridge\/service\.ts$/,
      /^electron\/modules\/agent-bridge\/streaming\.ts$/,
      /^electron\/modules\/agent-bridge\/types\.ts$/,
      /^electron\/modules\/agent-bridge\/usage-capture\.ts$/,
      /^electron\/modules\/agent-bridge\/worker-proxy\.ts$/,
      /^electron\/modules\/agent-worker\//,
      /^electron\/services\/message-normalization\.ts$/,
      /^electron\/preload-api\/agent\.ts$/,
      /^src\/vite-env\.d\.ts$/,
      /^src\/entities\/session\/model\/types\.ts$/,
      /^src\/modules\/chat-shell\/components\/Message(?:Bubble|Rows|List)\.tsx$/,
      /^tools\/(?:hermes-acp-newcc-jsonl-wrapper|hermes-acp-smoke-utils|verify-hermes-acp-all|verify-hermes-acp-smoke)\.mjs$/,
      /^tests\/unit\/no-cline-runtime-identity\.test\.ts$/,
      /^tests\/unit\/retired-runtime-guard\.test\.ts$/,
      /^tests\/unit\/native-kernel-resume\.test\.ts$/,
      /^tests\/unit\/agent-bridge-streaming\.test\.ts$/,
      /^tests\/unit\/agent-kernel-.+\.test\.ts$/,
      /^tests\/unit\/hermes-acp-newcc-jsonl-wrapper\.test\.ts$/,
      /^tests\/unit\/runtime-event-to-kernel-event\.test\.ts$/,
      /^tests\/unit\/database-(?:messages|run-events)\.test\.ts$/,
      /^tests\/unit\/fallback-run-event-persistence\.test\.ts$/,
      /^tests\/unit\/run-event-persistence\.test\.ts$/,
      /^tests\/unit\/sandbox-mode(?:-lifecycle)?\.test\.ts$/,
      /^tests\/unit\/streaming\.test\.ts$/,
      /^tests\/unit\/task-progress-plan-bridge\.test\.ts$/,
    ],
  },
  {
    id: 'slice-6',
    title: 'Remove Cline packages and enforce dependency boundary',
    patterns: [
      /^package(?:-lock)?\.json$/,
      /^tools\/check-boundaries\.mjs$/,
      /^tests\/unit\/no-cline-runtime-dependency\.test\.ts$/,
      /^src\/features\/settings-maintenance\/ui\/AboutSettingsSection\.tsx$/,
      /^src\/widgets\/about\/(?:index\.ts|ui\/AboutWindow\.tsx)$/,
    ],
  },
  {
    id: 'slice-7',
    title: 'Hermes parity benchmark framework',
    patterns: [
      /^docs\/benchmarks\//,
      /^tests\/fixtures\/experience-parity\//,
      /^tools\/(?:run-experience-parity|experience-parity-adapter-utils|hermes-experience-adapter|newcc-experience-adapter)\.mjs$/,
      /^tests\/unit\/experience-parity-(?:runner|adapters)\.test\.ts$/,
      /^tests\/unit\/benchmark-utils\.test\.ts$/,
    ],
  },
  {
    id: 'slice-8',
    title: 'Learning loop and Skill experience',
    patterns: [
      /^packages\/agent-core\/src\/ports\/skill-provider(?:\.test)?\.ts$/,
      /^electron\/core\/adapters\/skill-provider-adapter\.ts$/,
      /^electron\/modules\/memory\//,
      /^electron\/modules\/proposal-ledger\//,
      /^electron\/modules\/skill-injector\//,
      /^electron\/modules\/tool-registry\/skill-tools\.ts$/,
      /^tests\/unit\/learning-(?:memory-review|production-root)\.test\.ts$/,
      /^tests\/unit\/proposal-ledger\.test\.ts$/,
      /^tests\/unit\/skill-progressive-disclosure\.test\.ts$/,
    ],
  },
  {
    id: 'slice-9',
    title: 'Bounded delegation / Agent teams',
    patterns: [
      /^packages\/agent-core\/src\/delegation\//,
      /^packages\/agent-core\/src\/ports\/delegation\.ts$/,
      /^electron\/core\/adapters\/kernel-delegation-host\.ts$/,
      /^electron\/modules\/agent-bridge\/delegation\//,
      /^electron\/modules\/agent-bridge\/sub-agent\//,
      /^electron\/(?:preload-api\/database|services\/database-(?:file-backend|subagents|types))\.ts$/,
      /^tests\/unit\/bounded-delegation-tool\.test\.ts$/,
      /^tests\/unit\/database-subagent-migration\.test\.ts$/,
      /^tests\/unit\/kernel-delegation-host\.test\.ts$/,
      /^tests\/unit\/sub-agent-(?:coordinator|tools)\.test\.ts$/,
    ],
  },
  {
    id: 'slice-10',
    title: 'Durable automation, state tools, checkpoints, and recovery',
    patterns: [
      /^electron\/modules\/automations\//,
      /^electron\/modules\/tool-registry\/state-tools\.ts$/,
      /^tests\/unit\/automation-(?:atomic-write|checkpoint-tools|durable-recovery|recovery-ui|rrule)\.test\.ts$/,
      /^tests\/unit\/cron-trigger\.test\.ts$/,
      /^tests\/electron\/automation-relaunch-recovery\.spec\.ts$/,
    ],
  },
  {
    id: 'slice-11',
    title: 'External CLI adviser consolidation',
    patterns: [
      /^docs\/superpowers\/plans\/2026-07-28-external-cli-adviser-consolidation\.md$/,
      /^docs\/superpowers\/plans\/2026-07-22-read-only-subagent-advisory\.md$/,
      /^docs\/superpowers\/specs\/2026-07-22-read-only-subagent-advisory-design\.md$/,
      /^src\/widgets\/settings-shell\//,
      /^src\/widgets\/composer\/ui\/mentionPresets\.ts$/,
      /^electron\/modules\/agent-bridge\/advisory\//,
      /^electron\/modules\/agent-bridge\/advisory-router\.ts$/,
      /^tests\/unit\/settings-panel-simplification\.test\.tsx$/,
      /^tests\/unit\/advisory-(?:binding-store|consent-dialog|dogfood-metrics|dogfood-store|mention|service|cli-runner|doctor|run-card|report)\.test\.tsx?$/,
      /^tests\/unit\/agent-bridge-advisory\.test\.ts$/,
      /^tests\/unit\/assistant-response-advisory\.test\.ts$/,
      /^tests\/electron\/advisory-flow\.spec\.ts$/,
    ],
  },
  {
    id: 'slice-12',
    title: 'Desktop MCP / Browser verification harness',
    patterns: [
      /^tools\/verify-electron\.mjs$/,
      /^tests\/unit\/browser-tool-result-image\.test\.ts$/,
    ],
  },
  {
    id: 'slice-13',
    title: 'Cross-cutting host integration support',
    patterns: [
      /^electron\/app\/(?:lifecycle|main-window)\.ts$/,
      /^electron\/core\/adapters\/index\.ts$/,
      /^electron\/core\/adapters\/local-attachment-store\.ts$/,
      /^electron\/core\/adapters\/module-logger\.ts$/,
      /^electron\/core\/composition\/create-native-core\.ts$/,
      /^electron\/core\/mapping\/runtime-event-to-kernel-event\.ts$/,
      /^electron\/ipc\//,
      /^electron\/main\.ts$/,
      /^electron\/modules\/browser\//,
      /^electron\/modules\/change-tracker\//,
      /^electron\/modules\/code-review\/service\.ts$/,
      /^electron\/modules\/command-executor\/(?:README\.md|service\.ts)$/,
      /^electron\/modules\/container(?:\.types)?\.ts$/,
      /^electron\/modules\/context-engine\//,
      /^electron\/modules\/logger\//,
      /^electron\/modules\/mcp\//,
      /^electron\/modules\/model-settings\//,
      /^electron\/modules\/plugins\/service\.ts$/,
      /^electron\/modules\/agent-bridge\/thread-todo-store\.ts$/,
      /^electron\/modules\/attachments\//,
      /^electron\/modules\/session-store\/ipc\.ts$/,
      /^electron\/modules\/shell-env\//,
      /^electron\/modules\/telemetry\/crashReporter\.ts$/,
      /^electron\/preload-api\/(?:core|index|logger|quick|self-check)\.ts$/,
      /^electron\/quick-preload\.ts$/,
      /^electron\/services\/(?:database|database-helpers|database-migrations|database-projects|database-schema|database-sessions|sentry)\.ts$/,
      /^electron\/shared\/(?:featureFlags|index|ipc-channels|ipc-schemas|result|sandbox-mode)\.ts$/,
      /^electron\/shared\/contracts\//,
      /^electron\/shared\/thread-todo-store\.ts$/,
      /^electron\/types\/(?:plist|verror)\.d\.ts$/,
      /^packages\/agent-core\/src\/index\.ts$/,
      /^packages\/agent-core\/src\/loop\/agent-loop(?:\.test)?\.ts$/,
      /^packages\/agent-core\/src\/ports\/(?:index|logger)\.ts$/,
      /^tests\/unit\/context-engine-service\.test\.ts$/,
      /^tests\/unit\/(?:agent-bridge-ipc-validation|browser-attachment-ipc|diagnostics-builder|feature-flags|filesystem-attachment-ipc|goal-store|ipc-logger-wrapper|ipc-validation-security|ipc-validation|local-attachment-store|logger-service|maintenance-scripts|preload-api-contract|redact-secrets|result-security|result|self-check-model|utils)\.test\.tsx?$/,
      /^tests\/unit\/helpers\//,
      /^tests\/electron\/electron-launch\.ts$/,
      /^tools\/verify-ipc-contracts\.mjs$/,
    ],
  },
];

const exclusionCandidates = [
  {
    label: 'ui-ux-docs',
    patterns: [/^docs\/2026-07-28-ui-ux-/, /^docs\/DESIGN-SYSTEM-REFACTOR-PLAN\.md$/],
  },
  {
    label: 'maintenance-docs',
    patterns: [
      /^docs\/DEPENDENCY-UPGRADE-2026-07-28\.md$/,
      /^docs\/DOCTOR-LOGGING-PROPOSAL\.md$/,
      /^docs\/ipc-migration\.md$/,
      /^AUDIT_SYNTHESIS_FINAL\.md$/,
      /^CORE-FIRST-PLAN\.md$/,
      /^REVIEW-TODO\.md$/,
    ],
  },
  {
    label: 'ui-ux-implementation',
    patterns: [
      /^src\/modules\/chat-shell\//,
      /^src\/widgets\/composer\/ui\/(?:InputArea|MentionDropdown|InputToolbar)\.tsx$/,
      /^src\/features\/settings-maintenance\/ui\/(?:DataSettingsSection|NotificationsSection|section-helpers)\.tsx$/,
      /^src\/(?:App|AppErrorBoundary)\.tsx$/,
      /^src\/agent\//,
      /^src\/dev\//,
      /^src\/entities\/(?:notification|run)\//,
      /^src\/features\/(?:automation-management|mcp-config|model-management|permission-settings|plugin-management)\//,
      /^src\/features\/(?:logs|review|run-activity|self-check|session-management|ssh-connection|usage-tracking)\//,
      /^src\/shared\//,
      /^src\/modules\/(?:desktop-bridge|model-settings)\//,
      /^src\/widgets\/(?:browser-webview|buddy|codex-shell|detail-panel|diff-viewer|file-explorer|preview|progress-inspector|side-chat|terminal|todo-panel)\//,
      /^src\/hooks\//,
      /^src\/lib\//,
      /^src\/plan\//,
      /^src\/stores\//,
      /^src\/types\//,
      /^src\/utils\//,
      /^electron\/modules\/quick-window\//,
      /^src\/(?:index\.css|main\.tsx|routes\.tsx)$/,
      /^tests\/screenshots\//,
      /^tests\/unit\/(?:chat-shell|codex-shell|plugin-escape|escape-|run-mode-selector|settings-functional|settings-maintenance|sidebar-).+\.tsx?$/,
      /^tests\/unit\/(?:hydration-coordinator|progress-|run-event-retention|session-|summary-panel-state|task-run-event-hydration|thread-row-task-status|todo-store-persistence).+\.tsx?$/,
      /^tests\/electron\/(?:task-canvas-visual-hierarchy|context-timeline-accessibility|smoke|ipc-integration|electron-launch)\.spec\.ts$/,
    ],
  },
  {
    label: 'plugin-marketplace-support',
    patterns: [/^electron\/modules\/plugins\//],
  },
  {
    label: 'local-or-build-artifacts',
    patterns: [
      /^\.claude\//,
      /^Oops\.rej(?:\.orig)?$/,
      /^tsconfig(?:\.electron|\.renderer)?\.json$/,
      /^tailwind\.config\.(?:js|mjs)$/,
      /^postcss\.config\.mjs$/,
      /^eslint\.config\.mjs$/,
      /^electron\.vite\.config\.ts$/,
      /^\.github\//,
    ],
  },
];

const externalGates = [
  {
    id: 'live-llm-provider',
    title: 'Anthropic/OpenAI-compatible live verify:llm',
    status: 'open',
    current:
      'No-cost Electron wire fixture passes both owned branches, including OpenAI file and Anthropic document PDF parts; bare live-provider verify:llm still needs configured providers.',
    closer: 'User supplies provider configuration and authorizes potential model cost.',
  },
  {
    id: 'p4-live-parity',
    title: 'P4 New CC/Hermes live parity',
    status: 'open',
    current:
      'Bundled safe preflight remains unconfigured; no comparable completion, latency, cost, intervention, error, or recovery metrics exist.',
    closer:
      'Configure New CC provider, isolated Hermes seed/provider, and cost authorization; run the 9×2 live manifest.',
  },
  {
    id: 'blind-preference',
    title: 'Blinded user preference',
    status: 'open',
    current: 'Not measurable by automated tests.',
    closer: 'Run a blind comparison with the user or designated reviewers.',
  },
  {
    id: 'windows-taskkill',
    title: 'Windows process-tree and automation taskkill smoke',
    status: 'open',
    current: 'Windows-only specs are wired but skipped on macOS.',
    closer: 'Execute on a real Windows host.',
  },
  {
    id: 'public-browser-mcp',
    title: 'Public Browser/MCP live fixture',
    status: 'open',
    current:
      'Local desktop MCP and Browser CDP pass; public HTTPS/model-driven fixture is not closed.',
    closer: 'Provide a safe public synthetic endpoint and run the fixture.',
  },
  {
    id: 'long-scheduler-soak',
    title: 'Longer scheduler soak',
    status: 'closed',
    current:
      'A 24-cycle real Electron scheduled-relaunch soak passed in one userDataDir with exactly-once schedule attempts 1-24 and bounded 20-record history.',
    closer: 'Closed by the 24-cycle scheduler lifecycle soak on macOS.',
  },
  {
    id: 'adviser-dogfood',
    title: 'External adviser 30-day retention/action decision',
    status: 'open',
    current:
      'Privacy-safe metric contract, local store, invocation recording, impact marking, service summary, and eligible-turn denominator exist; real 30-day dogfood data does not.',
    closer:
      'Collect reuse, success, timeout, duration, and answer-impact metrics without prompts, paths, reports, workspace names, or contents.',
  },
];

function parseStatusLine(line) {
  const status = line.slice(0, 2);
  const rawPath = line.slice(3);
  const path = rawPath.includes(' -> ') ? rawPath.split(' -> ').at(-1) : rawPath;
  return { status, path };
}

function runGit(args, { trim = true } = {}) {
  const output = execFileSync('git', args, { encoding: 'utf8' });
  return trim ? output.trim() : output;
}

function matchesAny(path, patterns) {
  return patterns.some((pattern) => pattern.test(path));
}

function isIndexChanged(status) {
  const indexStatus = status[0];
  return indexStatus !== ' ' && indexStatus !== '?' && indexStatus !== '!';
}

function formatList(records, { all = false } = {}) {
  const limit = all ? records.length : Math.min(records.length, 80);
  const visible = records.slice(0, limit);
  const lines = visible.map((record) => {
    const suffix = record.matches.length ? ` [${record.matches.join(', ')}]` : '';
    const exclusion = record.exclusion ? ` [${record.exclusion}]` : '';
    return `- ${record.status} ${record.path}${suffix}${exclusion}`;
  });
  if (records.length > visible.length) {
    lines.push(
      `- ... ${records.length - visible.length} more; rerun with --all to list everything.`
    );
  }
  return lines.join('\n');
}

function formatPaths(records) {
  const paths = [];
  const seen = new Set();
  for (const record of records) {
    if (seen.has(record.path)) {
      continue;
    }
    seen.add(record.path);
    paths.push(record.path);
  }
  return paths.join('\n');
}

function buildRecords() {
  const output = runGit(['status', '--porcelain=v1'], { trim: false });
  const entries = output.split('\n').filter(Boolean).map(parseStatusLine);
  return entries.map((entry) => {
    const matches = slices
      .filter((slice) => matchesAny(entry.path, slice.patterns))
      .map((slice) => slice.id);
    const exclusion = exclusionCandidates.find((candidate) =>
      matchesAny(entry.path, candidate.patterns)
    )?.label;
    return { ...entry, staged: isIndexChanged(entry.status), matches, exclusion };
  });
}

function summarize(records) {
  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
  const head = runGit(['rev-parse', '--short', 'HEAD']);
  const matched = records.filter((record) => record.matches.length > 0);
  const ambiguous = records.filter((record) => record.matches.length > 1);
  const excluded = records.filter((record) => record.matches.length === 0 && record.exclusion);
  const unmatched = records.filter((record) => record.matches.length === 0 && !record.exclusion);
  const staged = records.filter((record) => record.staged);
  const stagedExcluded = staged.filter((record) => record.matches.length === 0 && record.exclusion);
  const stagedUnmatched = staged.filter(
    (record) => record.matches.length === 0 && !record.exclusion
  );
  const stagedAmbiguous = staged.filter((record) => record.matches.length > 1);
  const sliceCounts = slices.map((slice) => ({
    id: slice.id,
    title: slice.title,
    count: records.filter((record) => record.matches.includes(slice.id)).length,
  }));
  return {
    branch,
    head,
    matched,
    ambiguous,
    excluded,
    unmatched,
    staged,
    stagedExcluded,
    stagedUnmatched,
    stagedAmbiguous,
    sliceCounts,
  };
}

function groupKey(path) {
  const parts = path.split('/');
  if (parts[0] === 'electron') {
    return parts.slice(0, 3).join('/');
  }
  if (parts[0] === 'src') {
    return parts.slice(0, 3).join('/');
  }
  if (parts[0] === 'tests') {
    return parts.slice(0, 3).join('/');
  }
  if (parts[0] === 'packages') {
    return parts.slice(0, 4).join('/');
  }
  if (parts[0] === 'docs') {
    return parts.slice(0, 2).join('/');
  }
  return parts[0];
}

function printGroups(records) {
  const counts = new Map();
  for (const record of records) {
    const key = groupKey(record.path);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .forEach(([key, count]) => {
      console.log(`${String(count).padStart(4)} ${key}`);
    });
}

function printStagedSummary(summary) {
  console.log('# Core upgrade release staged audit');
  console.log('');
  console.log(`Staged entries: ${summary.staged.length}`);
  console.log(`Staged candidate exclusions: ${summary.stagedExcluded.length}`);
  console.log(`Staged unmatched entries: ${summary.stagedUnmatched.length}`);
  console.log(`Staged multi-slice entries: ${summary.stagedAmbiguous.length}`);
  if (summary.staged.length) {
    console.log('');
    console.log('## Staged entries');
    console.log('');
    console.log(formatList(summary.staged, { all: true }));
  }
  if (summary.stagedExcluded.length) {
    console.log('');
    console.log('## Staged candidate exclusions');
    console.log('');
    console.log(formatList(summary.stagedExcluded, { all: true }));
  }
  if (summary.stagedUnmatched.length) {
    console.log('');
    console.log('## Staged unmatched entries');
    console.log('');
    console.log(formatList(summary.stagedUnmatched, { all: true }));
  }
}

function countBy(records, getKey) {
  const counts = new Map();
  for (const record of records) {
    const key = getKey(record);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function printRecordDecisionList(records, emptyMessage) {
  if (!records.length) {
    console.log(`- ${emptyMessage}`);
    return;
  }
  console.log(formatList(records, { all: true }));
}

function printOwnerDecisionReport(summary) {
  const releaseIndexBlocked = Boolean(
    summary.stagedExcluded.length || summary.stagedUnmatched.length
  );
  console.log('# Core upgrade release owner decisions');
  console.log('');
  console.log(`Release index blocked: ${releaseIndexBlocked ? 'yes' : 'no'}`);
  console.log(`Patch-stage review required: ${summary.ambiguous.length ? 'yes' : 'no'}`);
  console.log(
    `Candidate exclusion owner review required: ${summary.excluded.length ? 'yes' : 'no'}`
  );
  console.log('');
  console.log('## Required before any release commit');
  console.log('');
  if (!summary.stagedExcluded.length && !summary.stagedUnmatched.length) {
    console.log('- none');
  }
  if (summary.stagedExcluded.length) {
    console.log('- Unstage these candidate exclusions or move them into an owner-approved slice:');
    console.log(formatList(summary.stagedExcluded, { all: true }));
  }
  if (summary.stagedUnmatched.length) {
    console.log('- Classify these staged unmatched entries before committing:');
    console.log(formatList(summary.stagedUnmatched, { all: true }));
  }
  console.log('');
  console.log('## Patch-stage review before slice commits');
  console.log('');
  printRecordDecisionList(summary.ambiguous, 'none');
  console.log('');
  console.log('## Candidate exclusion ownership');
  console.log('');
  if (!summary.excluded.length) {
    console.log('- none');
  } else {
    console.log('| Candidate exclusion label | Entries |');
    console.log('| --- | ---: |');
    for (const [label, count] of countBy(summary.excluded, (record) => record.exclusion)) {
      console.log(`| ${label} | ${count} |`);
    }
    console.log('');
    console.log('Use `--candidate-exclusions-only --paths-only` for the exact file list.');
  }
}

function printExternalGateReport() {
  const openGates = externalGates.filter((gate) => gate.status === 'open');
  console.log('# Core upgrade external gates');
  console.log('');
  console.log(`Open external gates: ${openGates.length}`);
  console.log('');
  console.log('| Gate | Status | Current state | Required closer |');
  console.log('| --- | --- | --- | --- |');
  for (const gate of externalGates) {
    console.log(`| ${gate.title} | ${gate.status} | ${gate.current} | ${gate.closer} |`);
  }
}

function selectRiskRecords(summary, { stagedOnly, listMode }) {
  if (listMode === 'candidate-exclusions') {
    return stagedOnly ? summary.stagedExcluded : summary.excluded;
  }
  if (listMode === 'unmatched') {
    return stagedOnly ? summary.stagedUnmatched : summary.unmatched;
  }
  if (listMode === 'multi-slice') {
    return stagedOnly ? summary.stagedAmbiguous : summary.ambiguous;
  }
  return stagedOnly ? summary.staged : null;
}

const args = process.argv.slice(2);
const all = args.includes('--all');
const strict = args.includes('--strict');
const checkIndex = args.includes('--check-index');
const failOnStagedMultiSlice = args.includes('--fail-on-staged-multi-slice');
const groups = args.includes('--groups');
const stagedOnly = args.includes('--staged-only');
const pathsOnly = args.includes('--paths-only');
const summaryOnly = args.includes('--summary-only');
const ownerDecisions = args.includes('--owner-decisions');
const failOnOpenExternalGates = args.includes('--fail-on-open-external-gates');
const externalGatesReport = args.includes('--external-gates') || failOnOpenExternalGates;
const listMode = args.includes('--candidate-exclusions-only')
  ? 'candidate-exclusions'
  : args.includes('--unmatched-only')
    ? 'unmatched'
    : args.includes('--multi-slice-only')
      ? 'multi-slice'
      : null;
const json = args.includes('--json');
const sliceArgIndex = args.indexOf('--slice');
const sliceId = sliceArgIndex >= 0 ? args[sliceArgIndex + 1] : null;
const records = buildRecords();
const summary = summarize(records);

if (json) {
  console.log(JSON.stringify({ ...summary, records }, null, 2));
  process.exit(exitCodeFor({ strict, checkIndex, failOnStagedMultiSlice, summary }));
}

if (groups) {
  printGroups(summary.unmatched);
  process.exit(0);
}

if (ownerDecisions) {
  printOwnerDecisionReport(summary);
  process.exit(exitCodeFor({ strict, checkIndex, failOnStagedMultiSlice, summary }));
}

if (externalGatesReport) {
  printExternalGateReport();
  process.exit(
    failOnOpenExternalGates && externalGates.some((gate) => gate.status === 'open') ? 1 : 0
  );
}

if (listMode) {
  const selectedRecords = selectRiskRecords(summary, { stagedOnly, listMode });
  console.log(
    pathsOnly ? formatPaths(selectedRecords) : formatList(selectedRecords, { all: true })
  );
  process.exit(exitCodeFor({ strict, checkIndex, failOnStagedMultiSlice, summary }));
}

if (stagedOnly) {
  if (pathsOnly) {
    console.log(formatPaths(summary.staged));
    process.exit(exitCodeFor({ strict, checkIndex, failOnStagedMultiSlice, summary }));
  }
  printStagedSummary(summary);
  process.exit(exitCodeFor({ strict, checkIndex, failOnStagedMultiSlice, summary }));
}

if (sliceId) {
  if (!slices.some((slice) => slice.id === sliceId)) {
    console.error(`Unknown slice: ${sliceId}`);
    process.exit(2);
  }
  const sliceRecords = records.filter((record) => record.matches.includes(sliceId));
  if (pathsOnly) {
    console.log(formatPaths(sliceRecords));
    process.exit(0);
  }
  console.log(formatList(sliceRecords, { all: true }));
  process.exit(0);
}

console.log('# Core upgrade release slice audit');
console.log('');
console.log(`Branch: ${summary.branch}`);
console.log(`HEAD: ${summary.head}`);
console.log(`Dirty entries: ${records.length}`);
console.log(`Matched to at least one release slice: ${summary.matched.length}`);
console.log(`Multi-slice entries requiring patch-stage review: ${summary.ambiguous.length}`);
console.log(`Candidate exclusions: ${summary.excluded.length}`);
console.log(`Unmatched entries requiring owner review: ${summary.unmatched.length}`);
console.log(`Staged entries: ${summary.staged.length}`);
console.log(`Staged candidate exclusions: ${summary.stagedExcluded.length}`);
console.log(`Staged unmatched entries: ${summary.stagedUnmatched.length}`);
console.log(`Staged multi-slice entries: ${summary.stagedAmbiguous.length}`);
console.log('');
console.log('## Slice coverage');
console.log('');
console.log('| Slice | Entries | Title |');
console.log('| --- | ---: | --- |');
for (const slice of summary.sliceCounts) {
  console.log(`| ${slice.id} | ${slice.count} | ${slice.title} |`);
}

if (summaryOnly) {
  process.exit(exitCodeFor({ strict, checkIndex, failOnStagedMultiSlice, summary }));
}

if (summary.ambiguous.length) {
  console.log('');
  console.log('## Multi-slice entries');
  console.log('');
  console.log(formatList(summary.ambiguous, { all }));
}

if (summary.unmatched.length) {
  console.log('');
  console.log('## Unmatched entries requiring owner review');
  console.log('');
  console.log(formatList(summary.unmatched, { all }));
}

if (summary.excluded.length) {
  console.log('');
  console.log('## Candidate exclusions');
  console.log('');
  console.log(formatList(summary.excluded, { all }));
}

if (summary.staged.length) {
  console.log('');
  console.log('## Staged entries');
  console.log('');
  console.log(formatList(summary.staged, { all }));
}

if (summary.stagedExcluded.length) {
  console.log('');
  console.log('## Staged candidate exclusions');
  console.log('');
  console.log(formatList(summary.stagedExcluded, { all: true }));
}

if (summary.stagedUnmatched.length) {
  console.log('');
  console.log('## Staged unmatched entries');
  console.log('');
  console.log(formatList(summary.stagedUnmatched, { all: true }));
}

function exitCodeFor({ strict, checkIndex, failOnStagedMultiSlice, summary }) {
  if (strict && summary.unmatched.length) {
    return 1;
  }
  if (checkIndex && (summary.stagedExcluded.length || summary.stagedUnmatched.length)) {
    return 1;
  }
  if (checkIndex && failOnStagedMultiSlice && summary.stagedAmbiguous.length) {
    return 1;
  }
  return 0;
}

process.exit(exitCodeFor({ strict, checkIndex, failOnStagedMultiSlice, summary }));
