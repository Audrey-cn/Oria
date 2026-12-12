import { describe, expect, it } from 'vitest';
import { buildRunActivity, normalizeRawRunEvent } from '../../src/features/run-activity';
import type { RawRunEvent } from '../../src/features/run-activity';

describe('structured diff run events', () => {
  it('renders cancellation as interrupted partial work instead of completion', () => {
    const event = normalizeRawRunEvent({
      schemaVersion: 1,
      sessionId: 'session-cancelled',
      id: 'cancelled',
      eventType: 'run:cancelled',
      runId: 'run-cancelled',
      stepId: 'outcome:cancelled',
      order: 2,
      kind: 'cancelled',
      title: 'Agent run cancelled',
      status: 'error',
      executionStatus: 'interrupted',
      outcomeStatus: 'partial',
      timestamp: '2026-08-02T00:00:00.000Z',
    } satisfies RawRunEvent);

    const activity = buildRunActivity('session-cancelled', [event]);

    expect(activity.runState.status).toBe('error');
    expect(activity.runState.currentStep?.title).toBe('Task cancelled');
    expect(activity.runState.currentStep?.summary).toContain('not saved as a final answer');
  });

  it('renders an unmet completion gate as a partial response', () => {
    const event = normalizeRawRunEvent({
      schemaVersion: 1,
      sessionId: 'session-partial',
      id: 'partial',
      eventType: 'run:complete',
      runId: 'run-partial',
      stepId: 'outcome:partial',
      order: 2,
      kind: 'done',
      title: 'Partial response ready',
      status: 'complete',
      executionStatus: 'completed',
      outcomeStatus: 'partial',
      timestamp: '2026-08-02T00:00:00.000Z',
    } satisfies RawRunEvent);

    const activity = buildRunActivity('session-partial', [event]);

    expect(activity.runState.status).toBe('complete');
    expect(activity.runState.currentStep?.title).toBe('Partial response ready');
    expect(activity.runState.currentStep?.summary).toContain('completion conditions remain unmet');
  });

  it('preserves structured diff summaries through normalization and activity state', () => {
    const event = normalizeRawRunEvent({
      schemaVersion: 1,
      sessionId: 'session-1',
      id: 'event-1',
      eventType: 'run:diff',
      runId: 'run-1',
      stepId: 'diff-1',
      order: 1,
      kind: 'diff',
      title: 'File changes',
      detail: 'display fallback should not be parsed for counts',
      summary: '2 changed files',
      diffSummary: {
        rootPath: 'C:/workspace',
        backend: 'git',
        fileCount: 2,
        additions: 12,
        deletions: 3,
        hasChanges: true,
        reviewRequired: true,
        reviewStatus: 'pending',
        files: [
          {
            path: 'src/app.ts',
            kind: 'modified',
            additions: 10,
            deletions: 3,
            reviewStatus: 'pending',
          },
          {
            path: 'src/new.ts',
            kind: 'added',
            additions: 2,
            deletions: 0,
            reviewStatus: 'pending',
          },
        ],
      },
      status: 'complete',
      timestamp: '2026-05-24T00:00:00.000Z',
    } satisfies RawRunEvent);

    expect(event.diffSummary?.fileCount).toBe(2);
    expect(event.diffSummary?.files[0]?.path).toBe('src/app.ts');

    const activity = buildRunActivity('session-1', [event]);
    const diffStep = activity.runState.steps.find((step) => step.type === 'diff');
    expect(diffStep?.diffSummary?.fileCount).toBe(2);
    expect(diffStep?.diffSummary?.additions).toBe(12);
    expect(diffStep?.diffSummary?.reviewRequired).toBe(true);
    expect(diffStep?.diffSummary?.files[0]?.reviewStatus).toBe('pending');
    expect(activity.narrative.hasChanges).toBe(true);
  });

  it('keeps running tool activity in chronological order instead of grouping it', () => {
    const base = {
      schemaVersion: 1,
      sessionId: 'session-1',
      runId: 'run-1',
      eventType: 'run:step:complete',
      order: 1,
      kind: 'tool',
      status: 'complete',
    } satisfies Partial<RawRunEvent>;

    const events = [
      {
        ...base,
        id: 'event-1',
        stepId: 'tool-read',
        title: 'read_file',
        toolName: 'read_file',
        input: { path: 'src/app.ts' },
        result: 'Read src/app.ts',
        timestamp: '2026-05-24T00:00:00.000Z',
      },
      {
        ...base,
        id: 'event-2',
        stepId: 'tool-edit',
        title: 'edit_file',
        toolName: 'edit_file',
        input: { path: 'src/app.ts' },
        result: 'Edited src/app.ts',
        timestamp: '2026-05-24T00:00:01.000Z',
      },
      {
        ...base,
        id: 'event-3',
        eventType: 'run:step:start',
        stepId: 'tool-shell',
        title: 'shell',
        toolName: 'shell',
        input: { command: 'npm run test' },
        status: 'running',
        timestamp: '2026-05-24T00:00:02.000Z',
      },
    ].map((event) => normalizeRawRunEvent(event as RawRunEvent));

    const activity = buildRunActivity('session-1', events);

    expect(activity.threadView.status).toBe('running');
    expect(activity.threadView.items.map((item) => item.stepIds[0])).toEqual([
      'tool-read',
      'tool-edit',
      'tool-shell',
    ]);
    expect(activity.threadView.items.some((item) => item.id.startsWith('thread-group'))).toBe(
      false
    );
    expect(activity.threadView.items.at(-1)?.status).toBe('running');
  });

  it('builds activity from the latest run only within a reused session', () => {
    const events = [
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'old-start',
        eventType: 'run:start',
        runId: 'run-old',
        stepId: 'start',
        order: 1,
        kind: 'thinking',
        title: 'Starting old run',
        status: 'running',
        timestamp: '2026-05-24T00:00:00.000Z',
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'old-complete',
        eventType: 'run:complete',
        runId: 'run-old',
        stepId: 'done',
        order: 2,
        kind: 'done',
        title: 'Old run complete',
        status: 'complete',
        timestamp: '2026-05-24T00:00:01.000Z',
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'new-start',
        eventType: 'run:start',
        runId: 'run-new',
        stepId: 'start',
        order: 1,
        kind: 'thinking',
        title: 'Starting new run',
        status: 'running',
        timestamp: '2026-05-24T00:01:00.000Z',
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'new-tool',
        eventType: 'run:step:start',
        runId: 'run-new',
        stepId: 'tool-current',
        order: 2,
        kind: 'tool',
        title: 'read_files',
        toolName: 'read_files',
        status: 'running',
        timestamp: '2026-05-24T00:01:01.000Z',
      } satisfies RawRunEvent),
    ];

    const activity = buildRunActivity('session-1', events);

    expect(activity.events.map((event) => event.runId)).toEqual(['run-new', 'run-new']);
    expect(activity.runState.status).toBe('running');
    expect(activity.narrative.title).toBe('Reading file');
    expect(activity.statusDigest.title).toBe('Reading file');
  });

  it('keeps a started run active until an authoritative terminal event arrives', () => {
    const events = [
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'run-start',
        eventType: 'run:start',
        runId: 'run-1',
        stepId: 'run-start',
        order: 1,
        kind: 'thinking',
        title: 'Starting run',
        status: 'running',
        timestamp: '2026-08-02T00:00:00.000Z',
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'context-complete',
        eventType: 'run:step:complete',
        runId: 'run-1',
        stepId: 'context',
        order: 2,
        kind: 'thinking',
        title: 'Context loaded',
        status: 'complete',
        timestamp: '2026-08-02T00:00:01.000Z',
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'prepare-complete',
        eventType: 'run:step:complete',
        runId: 'run-1',
        stepId: 'prepare',
        order: 3,
        kind: 'thinking',
        title: 'Request prepared',
        status: 'complete',
        timestamp: '2026-08-02T00:00:02.000Z',
      } satisfies RawRunEvent),
    ];

    const activity = buildRunActivity('session-1', events);

    expect(activity.runState.status).toBe('running');
    expect(activity.narrative.title).not.toBe('Task complete');
    expect(activity.threadView.outcome).toBeUndefined();
    expect(activity.statusDigest.tone).toBe('running');
  });

  it('summarizes New CC tool array inputs as human-readable activity', () => {
    const events = [
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'read-files',
        eventType: 'run:step:complete',
        runId: 'run-1',
        stepId: 'read-files',
        order: 1,
        kind: 'tool',
        title: 'read_files',
        toolName: 'read_files',
        input: {
          files: [{ path: '/workspace/src/App.tsx' }, { path: '/workspace/package.json' }],
        },
        status: 'complete',
        timestamp: '2026-05-24T00:00:00.000Z',
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'search-codebase',
        eventType: 'run:step:complete',
        runId: 'run-1',
        stepId: 'search-codebase',
        order: 2,
        kind: 'tool',
        title: 'search_codebase',
        toolName: 'search_codebase',
        input: {
          queries: ['update_plan', 'buildProgressPopoverSections'],
        },
        status: 'complete',
        timestamp: '2026-05-24T00:00:01.000Z',
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'run-commands',
        eventType: 'run:step:start',
        runId: 'run-1',
        stepId: 'run-commands',
        order: 3,
        kind: 'tool',
        title: 'run_commands',
        toolName: 'run_commands',
        input: {
          commands: ['npm run typecheck', 'npx vitest run tests/unit/progress-popover.test.ts'],
        },
        status: 'running',
        timestamp: '2026-05-24T00:00:02.000Z',
      } satisfies RawRunEvent),
    ];

    const activity = buildRunActivity('session-1', events);

    expect(activity.runState.steps.map((step) => step.summary)).toEqual([
      '2 files: /workspace/src/App.tsx, /workspace/package.json',
      '2 searches: update_plan, buildProgressPopoverSections',
      '2 commands: npm run typecheck, npx vitest run tests/unit/progress-popover.test.ts',
    ]);
    expect(activity.runState.steps.map((step) => step.titleKey)).toEqual([
      'tool.read.complete',
      'tool.search.complete',
      'tool.command.running',
    ]);
  });

  it('summarizes structured run_commands entries instead of dropping their targets', () => {
    const events = [
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-structured-commands',
        id: 'structured-commands',
        eventType: 'run:step:start',
        runId: 'run-structured-commands',
        stepId: 'run-commands',
        order: 1,
        kind: 'tool',
        title: 'run_commands',
        toolName: 'run_commands',
        input: {
          commands: [
            { command: 'node', args: ['-p', 'process.version'] },
            { command: 'git', args: ['status', '--short'] },
          ],
        },
        status: 'running',
        timestamp: '2026-05-24T00:00:00.000Z',
      } satisfies RawRunEvent),
    ];

    const activity = buildRunActivity('session-structured-commands', events);

    expect(activity.runState.steps[0]?.summary).toBe(
      '2 commands: node -p process.version, git status --short'
    );
  });

  it('closes stale running timeline steps after a terminal run event', () => {
    const events = [
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'event-start',
        eventType: 'run:step:start',
        runId: 'run-1',
        stepId: 'runtime',
        order: 1,
        kind: 'fallback',
        title: 'Browser runtime started',
        summary: 'Simulating AgentBridge, tools, and streaming.',
        status: 'running',
        timestamp: '2026-05-24T00:00:00.000Z',
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'event-complete',
        eventType: 'run:complete',
        runId: 'run-1',
        stepId: 'done',
        order: 2,
        kind: 'done',
        title: 'Browser runtime complete',
        summary: 'Mock response streamed successfully.',
        status: 'complete',
        timestamp: '2026-05-24T00:00:02.000Z',
      } satisfies RawRunEvent),
    ];

    const activity = buildRunActivity('session-1', events);

    expect(activity.runState.status).toBe('complete');
    expect(activity.runState.steps.some((step) => step.status === 'running')).toBe(false);
    expect(activity.threadView.items.some((item) => item.status === 'running')).toBe(false);
  });

  it('surfaces memory and skill proposals as proposal run blocks', () => {
    const events = [
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'event-memory',
        eventType: 'run:step:complete',
        runId: 'run-1',
        stepId: 'memory-project',
        order: 1,
        kind: 'memory',
        title: 'Memory proposal: project',
        detail: 'The project prefers cooperative JSONL events.',
        input: { proposalType: 'memory', scope: 'project' },
        result: 'Use cooperative JSONL for future kernel adapters.',
        status: 'complete',
        timestamp: '2026-05-24T00:00:00.000Z',
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'event-skill',
        eventType: 'run:step:complete',
        runId: 'run-1',
        stepId: 'skill-protocol',
        order: 2,
        kind: 'skill',
        title: 'Skill proposal: newcc-hermes-protocol',
        detail: 'Hermes can emit structured events for New CC.',
        input: { proposalType: 'skill', name: 'newcc-hermes-protocol' },
        result: 'Emit memory_proposal and skill_proposal JSONL records.',
        status: 'complete',
        timestamp: '2026-05-24T00:00:01.000Z',
      } satisfies RawRunEvent),
    ];

    const activity = buildRunActivity('session-1', events);

    expect(activity.runState.steps.map((step) => step.type)).toEqual(['proposal', 'proposal']);
    expect(activity.runBlocks.map((block) => block.kind)).toEqual(['proposal', 'proposal']);
    expect(activity.runBlocks[0]?.proposal).toMatchObject({
      kind: 'memory',
      scope: 'project',
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'memory-project',
      content: 'Use cooperative JSONL for future kernel adapters.',
      reason: 'The project prefers cooperative JSONL events.',
    });
    expect(activity.runBlocks[1]?.proposal).toMatchObject({
      kind: 'skill',
      name: 'newcc-hermes-protocol',
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'skill-protocol',
      content: 'Emit memory_proposal and skill_proposal JSONL records.',
      reason: 'Hermes can emit structured events for New CC.',
    });
  });

  it('keeps approval requests as first-class run activity items', () => {
    const events = [
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'event-approval-start',
        eventType: 'run:step:start',
        runId: 'run-1',
        stepId: 'approval-1',
        order: 1,
        kind: 'approval',
        title: 'Approval required',
        summary: 'Hermes wants to write app/src/demo.ts.',
        input: { toolName: 'filesystem.write', path: 'app/src/demo.ts' },
        status: 'running',
        timestamp: '2026-05-24T00:00:00.000Z',
        toolUseId: 'approval-1',
        toolName: 'filesystem.write',
        turnItem: {
          itemId: 'approval-1',
          type: 'approval',
          phase: 'start',
          status: 'running',
          title: 'Approval required',
          summary: 'Hermes wants to write app/src/demo.ts.',
          target: { type: 'file', value: 'app/src/demo.ts' },
        },
      } satisfies RawRunEvent),
      normalizeRawRunEvent({
        schemaVersion: 1,
        sessionId: 'session-1',
        id: 'event-approval-complete',
        eventType: 'run:step:complete',
        runId: 'run-1',
        stepId: 'approval-1',
        order: 2,
        kind: 'approval',
        title: 'Approval granted',
        summary: 'User approved filesystem.write.',
        result: 'Approved',
        input: { toolName: 'filesystem.write', path: 'app/src/demo.ts' },
        status: 'complete',
        timestamp: '2026-05-24T00:00:01.000Z',
        toolUseId: 'approval-1',
        toolName: 'filesystem.write',
        turnItem: {
          itemId: 'approval-1',
          type: 'approval',
          phase: 'complete',
          status: 'complete',
          title: 'Approval granted',
          summary: 'User approved filesystem.write.',
          target: { type: 'file', value: 'app/src/demo.ts' },
        },
      } satisfies RawRunEvent),
    ];

    const activity = buildRunActivity('session-1', events);

    expect(activity.events[0]?.turnItem?.type).toBe('approval');
    expect(activity.runState.steps.map((step) => step.type as string)).toEqual(['approval']);
    expect(activity.runBlocks.map((block) => block.kind as string)).toEqual(['approval']);
    expect(activity.threadView.items).toHaveLength(1);
    expect(activity.threadView.items[0]).toMatchObject({
      kind: 'approval',
      status: 'complete',
      title: 'Approval granted',
      summary: 'User approved filesystem.write.',
      action: 'progress',
      toolUseId: 'approval-1',
      toolName: 'filesystem.write',
      targets: ['app/src/demo.ts'],
    });
  });

  it('orders run steps by backend order, not timestamp, on out-of-order emits', () => {
    const base = {
      schemaVersion: 1,
      sessionId: 'session-1',
      runId: 'run-1',
      eventType: 'run:step:complete',
      kind: 'tool',
      status: 'complete',
    } satisfies Partial<RawRunEvent>;

    // event-late-order has the EARLIER timestamp but a LATER order; a pure
    // timestamp sort would put it first — order must win.
    const events = [
      {
        ...base,
        id: 'event-late-order',
        stepId: 'tool-second',
        order: 2,
        title: 'read_file',
        toolName: 'read_file',
        input: { path: 'a.ts' },
        result: 'a',
        timestamp: '2026-05-24T00:00:00.000Z',
      },
      {
        ...base,
        id: 'event-early-order',
        stepId: 'tool-first',
        order: 1,
        title: 'edit_file',
        toolName: 'edit_file',
        input: { path: 'b.ts' },
        result: 'b',
        timestamp: '2026-05-24T00:00:05.000Z',
      },
    ].map((event) => normalizeRawRunEvent(event as RawRunEvent));

    const activity = buildRunActivity('session-1', events);
    expect(activity.runState.steps.map((step) => step.id)).toEqual(['tool-first', 'tool-second']);
  });

  it('orders turn items by backend order, not timestamp, on out-of-order emits', () => {
    const base = {
      schemaVersion: 1,
      sessionId: 'session-1',
      runId: 'run-1',
      eventType: 'run:step:complete',
      kind: 'tool',
      status: 'complete',
    } satisfies Partial<RawRunEvent>;

    const events = [
      {
        ...base,
        id: 'event-late-order',
        stepId: 'tool-second',
        order: 2,
        title: 'read_file',
        timestamp: '2026-05-24T00:00:00.000Z',
        turnItem: {
          itemId: 'item-read',
          type: 'tool',
          phase: 'complete',
          status: 'complete',
          title: 'read_file',
        },
      },
      {
        ...base,
        id: 'event-early-order',
        stepId: 'tool-first',
        order: 1,
        title: 'edit_file',
        timestamp: '2026-05-24T00:00:05.000Z',
        turnItem: {
          itemId: 'item-edit',
          type: 'tool',
          phase: 'complete',
          status: 'complete',
          title: 'edit_file',
        },
      },
    ].map((event) => normalizeRawRunEvent(event as RawRunEvent));

    const activity = buildRunActivity('session-1', events);
    expect(activity.threadView.items.map((item) => item.title)).toEqual(['edit_file', 'read_file']);
  });

  it('shows pending approval hints as approval activity before run events arrive', () => {
    const activity = buildRunActivity('session-1', [], {
      pendingApproval: {
        sessionId: 'session-1',
        toolCallId: 'approval-pending',
        toolName: 'filesystem.write',
        input: { path: 'app/src/demo.ts' },
        risk: 'cautious',
        riskReason: 'Writing a project file needs confirmation.',
      },
    });

    expect(activity.threadView.items).toHaveLength(1);
    expect(activity.threadView.items[0]).toMatchObject({
      kind: 'approval',
      status: 'running',
      title: 'filesystem.write',
      summary: 'Writing a project file needs confirmation.',
      targets: ['app/src/demo.ts'],
      defaultExpanded: true,
      emphasis: 'attention',
      stepIds: ['approval:approval-pending'],
    });
    expect(activity.statusDigest.hasActionRequired).toBe(true);
    expect(activity.statusDigest.current).toMatchObject({
      kind: 'approval',
      status: 'running',
    });
  });
});
