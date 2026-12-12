import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Register the toMatchContract matcher used by the assertions below.
import '../matchers/to-match-contract';

import {
  ORIA_CORE_CONTRACTS,
  ORIA_CORE_EVENT_PHASE,
  isOriaCoreEvent,
  type OriaCoreEventContract,
  type OriaCoreEventType,
  type OriaCoreContractName,
} from '../../electron/modules/oria-engine/events-contract';

const FIXTURES = join(__dirname, '..', 'fixtures', 'oria-core-events');

interface JsonRpcEventEnvelope {
  jsonrpc: string;
  method: string;
  params: OriaCoreEventContract;
}

function readNdjson(file: string): unknown[] {
  const contents = readFileSync(join(FIXTURES, file), 'utf8');
  return contents
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => JSON.parse(line));
}

function unwrapEnvelopes(records: unknown[]): OriaCoreEventContract[] {
  return records.map((record) => {
    const env = record as JsonRpcEventEnvelope;
    if (env && env.method === 'event' && env.params && typeof env.params === 'object') {
      return env.params;
    }
    return record as OriaCoreEventContract;
  });
}

describe('Hermes events contract', () => {
  describe('catalogue', () => {
    it('declares the four canonical contract names from the brief', () => {
      expect(Object.keys(ORIA_CORE_CONTRACTS).sort()).toEqual([
        'approval-flow',
        'subagent-flow',
        'turn-error',
        'turn-lifecycle',
      ]);
    });

    it('exposes a phase tag for every Hermes event type', () => {
      const expectedTypes = Object.keys(ORIA_CORE_EVENT_PHASE).sort();
      const required: OriaCoreEventType[] = [
        'gateway.ready',
        'message.start',
        'message.delta',
        'message.complete',
        'turn.start',
        'turn.completed',
        'turn.failed',
        'turn.error',
        'turn.interrupted',
        'tool.start',
        'tool.complete',
        'approval.request',
        'approval.resolved',
      ];
      for (const t of required) {
        expect(expectedTypes).toContain(t);
        expect(ORIA_CORE_EVENT_PHASE[t]).toMatch(/^(start|progress|complete|error|interrupt)$/);
      }
    });

    it('never exposes an unknown event phase', () => {
      for (const [type, phase] of Object.entries(ORIA_CORE_EVENT_PHASE)) {
        expect(isOriaCoreEvent({ type, payload: {} })).toBe(true);
        expect(phase).toMatch(/^(start|progress|complete|error|interrupt)$/);
      }
    });
  });

  describe('turn-lifecycle fixture', () => {
    const events = unwrapEnvelopes(readNdjson('turn-full-lifecycle.ndjson'));

    it('satisfies the turn-lifecycle contract', () => {
      expect(events).toMatchContract('turn-lifecycle' as OriaCoreContractName);
    });

    it('contains both turn.start and turn.completed anchors', () => {
      const types = events.map((e) => e.type);
      expect(types).toContain('turn.start');
      expect(types).toContain('turn.completed');
      expect(types.indexOf('turn.start')).toBeLessThan(types.indexOf('turn.completed'));
    });

    it('maps every event to a declared phase', () => {
      const turnEvents = events.filter((e) => e.type.startsWith('turn.'));
      for (const ev of turnEvents) {
        expect(ORIA_CORE_EVENT_PHASE[ev.type]).toBeDefined();
      }
    });
  });

  describe('turn-error fixture', () => {
    const events = unwrapEnvelopes(readNdjson('turn-error.ndjson'));

    it('satisfies the turn-error contract', () => {
      expect(events).toMatchContract('turn-error' as OriaCoreContractName);
    });

    it('contains a turn.error event before the terminal close', () => {
      const errorIndex = events.findIndex((e) => e.type === 'turn.error');
      expect(errorIndex).toBeGreaterThanOrEqual(0);
      const terminal = events[events.length - 1];
      expect(['message.complete', 'turn.failed', 'turn.error']).toContain(terminal.type);
      expect(errorIndex).toBeLessThan(events.length - 1);
    });
  });

  describe('approval-flow fixture', () => {
    const events = unwrapEnvelopes(readNdjson('approval-flow.ndjson'));

    it('satisfies the approval-flow contract (request/response pairs)', () => {
      expect(events).toMatchContract('approval-flow' as OriaCoreContractName);
    });

    it('pairs every approval.request to exactly one approval.resolved by request_id', () => {
      const requests = events.filter((e) => e.type === 'approval.request');
      const responses = events.filter((e) => e.type === 'approval.resolved');
      expect(requests.length).toBe(responses.length);
      for (const req of requests) {
        const rid = (req.payload as Record<string, unknown>).request_id;
        expect(typeof rid).toBe('string');
        const matched = responses.filter(
          (res) => (res.payload as Record<string, unknown>).request_id === rid
        );
        expect(matched).toHaveLength(1);
      }
    });
  });

  describe('subagent-flow fixture', () => {
    const events = unwrapEnvelopes(readNdjson('subagent-flow.ndjson'));

    it('satisfies the subagent-flow contract', () => {
      expect(events).toMatchContract('subagent-flow' as OriaCoreContractName);
    });
  });
});
