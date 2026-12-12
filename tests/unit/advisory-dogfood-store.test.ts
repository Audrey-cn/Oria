import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { AdvisoryDogfoodStore } from '../../electron/modules/agent-bridge/advisory/dogfood-store';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('AdvisoryDogfoodStore', () => {
  it('persists only privacy-safe counters and events', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-advisory-dogfood-'));
    tempDirs.push(dir);
    const storePath = join(dir, 'adviser-dogfood.json');
    const store = new AdvisoryDogfoodStore(storePath, () => new Date('2026-07-28T12:00:00.000Z'));

    await store.recordEligibleTurn('2026-07-28T10:00:00.000Z');
    await store.recordInvocation({
      at: '2026-07-28T10:01:00.000Z',
      status: 'completed',
      durationMs: 12_000,
      finalAnswerReferencedReport: true,
      prompt: 'inspect private workspace',
      report: 'full report',
      path: '/Users/example/project/src/main.ts',
      workspaceName: 'private-project',
    } as Parameters<AdvisoryDogfoodStore['recordInvocation']>[0] & Record<string, unknown>);

    const raw = await readFile(storePath, 'utf8');

    expect(JSON.parse(raw)).toEqual({
      eligibleTurnsByDay: { '2026-07-28': 1 },
      events: [
        {
          day: '2026-07-28',
          status: 'completed',
          durationBucket: 'under-30s',
          finalAnswerReferencedReport: true,
        },
      ],
    });
    expect(raw).not.toMatch(/private|workspace|report|path|prompt|Users/);
  });

  it('summarizes the 30-day window and prunes stale state', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-advisory-dogfood-'));
    tempDirs.push(dir);
    const storePath = join(dir, 'adviser-dogfood.json');
    await writeFile(
      storePath,
      JSON.stringify({
        eligibleTurnsByDay: {
          '2026-06-01': 99,
          '2026-07-28': 10,
        },
        events: [
          {
            day: '2026-06-01',
            status: 'completed',
            durationBucket: 'unknown',
            finalAnswerReferencedReport: true,
          },
          {
            day: '2026-07-28',
            status: 'completed',
            durationBucket: '30s-2m',
            finalAnswerReferencedReport: true,
          },
          {
            day: '2026-07-27',
            status: 'timed-out',
            durationBucket: 'over-2m',
            finalAnswerReferencedReport: false,
          },
        ],
        ignored: 'drop me',
      }),
      'utf8'
    );
    const store = new AdvisoryDogfoodStore(storePath, () => new Date('2026-07-28T12:00:00.000Z'));

    expect(await store.read()).toEqual({
      eligibleTurnsByDay: { '2026-07-28': 10 },
      events: [
        {
          day: '2026-07-28',
          status: 'completed',
          durationBucket: '30s-2m',
          finalAnswerReferencedReport: true,
        },
        {
          day: '2026-07-27',
          status: 'timed-out',
          durationBucket: 'over-2m',
          finalAnswerReferencedReport: false,
        },
      ],
    });
    await expect(store.summarize()).resolves.toMatchObject({
      eligibleTurns: 10,
      invocations: 2,
      reuseRate: 0.2,
      failureOrTimeoutRate: 0.5,
      decision: 'remove-or-keep-hidden',
    });
  });

  it('marks the latest completed invocation as answer-impact without content fields', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-advisory-dogfood-'));
    tempDirs.push(dir);
    const storePath = join(dir, 'adviser-dogfood.json');
    const store = new AdvisoryDogfoodStore(storePath, () => new Date('2026-07-28T12:00:00.000Z'));

    await store.recordInvocation({ at: '2026-07-28T09:00:00.000Z', status: 'completed' });
    await store.recordInvocation({ at: '2026-07-28T10:00:00.000Z', status: 'failed' });
    await store.recordInvocation({ at: '2026-07-28T11:00:00.000Z', status: 'completed' });

    await expect(store.recordAnswerImpact()).resolves.toBe(true);

    const raw = await readFile(storePath, 'utf8');
    expect(JSON.parse(raw).events).toEqual([
      {
        day: '2026-07-28',
        status: 'completed',
        durationBucket: 'unknown',
        finalAnswerReferencedReport: false,
      },
      {
        day: '2026-07-28',
        status: 'failed',
        durationBucket: 'unknown',
        finalAnswerReferencedReport: false,
      },
      {
        day: '2026-07-28',
        status: 'completed',
        durationBucket: 'unknown',
        finalAnswerReferencedReport: true,
      },
    ]);
    expect(raw).not.toMatch(/answer|prompt|report|path|workspace|account|credential/);
  });

  it('returns an empty safe state for missing or invalid storage', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-advisory-dogfood-'));
    tempDirs.push(dir);
    const storePath = join(dir, 'adviser-dogfood.json');
    const store = new AdvisoryDogfoodStore(storePath);

    expect(await store.read()).toEqual({ eligibleTurnsByDay: {}, events: [] });
    await writeFile(storePath, '{invalid', 'utf8');
    expect(await store.read()).toEqual({ eligibleTurnsByDay: {}, events: [] });
  });
});
