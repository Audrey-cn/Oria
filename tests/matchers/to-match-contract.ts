/**
 * Vitest matcher: `expect(events).toMatchContract(contractName)`.
 *
 * Reads the named contract from
 * `electron/modules/oria-engine/events-contract.ts#ORIA_CORE_CONTRACTS`,
 * then validates the NDJSON stream against the contract spec:
 *
 *   1. Every record passes `isOriaCoreEvent` (unknown event types fail).
 *   2. The required sequence of events appears in order (anchors may be
 *      interspersed with other event types, but the order is preserved).
 *   3. The terminal event appears as the last anchor (or close to it).
 *   4. If `pairs` is defined, every request event is matched by exactly one
 *      response event carrying the same id field.
 *
 * On failure, the matcher prints a diff-style message listing the actual
 * event types seen plus the first anchor that was violated, so the failing
 * fixture is debuggable without rerunning the test under a debugger.
 */

import { expect } from 'vitest';
import {
  ORIA_CORE_CONTRACTS,
  isOriaCoreEvent,
  type OriaCoreContractName,
  type OriaCoreContractSpec,
  type OriaCoreEventContract,
  type OriaCoreEventType,
} from '../../electron/modules/oria-engine/events-contract';

interface ToMatchContractResult {
  pass: boolean;
  message: () => string;
}

function validateAgainstContract(
  events: unknown[],
  spec: OriaCoreContractSpec,
  contractName: OriaCoreContractName
): ToMatchContractResult {
  const errors: string[] = [];

  // 1. Shape check.
  const projected: OriaCoreEventContract[] = [];
  events.forEach((raw, index) => {
    if (!isOriaCoreEvent(raw)) {
      errors.push(
        `event #${index} failed isOriaCoreEvent() — got ${JSON.stringify(raw).slice(0, 120)}`
      );
      return;
    }
    projected.push(raw);
  });

  if (errors.length > 0) {
    return { pass: false, message: () => formatMessage(contractName, projected, errors, spec) };
  }

  // 2. Sequence check — anchor order must be preserved.
  const sequence = spec.sequence;
  let anchor = 0;
  for (let i = 0; i < projected.length; i += 1) {
    const ev = projected[i];
    if (ev.type === sequence[anchor]) {
      anchor += 1;
      if (anchor === sequence.length) break;
    }
  }
  if (anchor < sequence.length) {
    errors.push(
      `sequence violation: expected anchor "${sequence[anchor]}" (index ${anchor}) but ran out of matching events. ` +
        `Saw ${projected.length} events; matched ${anchor}/${sequence.length} anchors.`
    );
  }

  // 3. Terminal check — last event in the stream should be the terminal type.
  const last = projected[projected.length - 1];
  if (!last || last.type !== spec.terminal) {
    errors.push(
      `terminal violation: expected last event to be "${spec.terminal}", got "${last?.type ?? '<empty>'}".`
    );
  }

  // 4. Pairing check — every request id must be resolved exactly once.
  if (spec.pairs) {
    const { request, response, idField } = spec.pairs;
    const open = new Map<string, number>();
    const matched = new Map<string, number>();
    for (const ev of projected) {
      const id = (ev.payload as Record<string, unknown>)[idField];
      if (typeof id !== 'string') continue;
      if (ev.type === request) {
        open.set(id, (open.get(id) ?? 0) + 1);
      } else if (ev.type === response) {
        if (open.has(id)) {
          open.delete(id);
          matched.set(id, (matched.get(id) ?? 0) + 1);
        } else {
          errors.push(`orphan ${response} for ${idField}=${id} (no matching ${request})`);
        }
      }
    }
    for (const [id, count] of open.entries()) {
      errors.push(
        `unmatched ${request} (${idField}=${id}, count=${count}) — no ${response} received`
      );
    }
  }

  return {
    pass: errors.length === 0,
    message: () => formatMessage(contractName, projected, errors, spec),
  };
}

function formatMessage(
  contractName: OriaCoreContractName,
  projected: OriaCoreEventContract[],
  errors: string[],
  spec: OriaCoreContractSpec
): string {
  const lines: string[] = [`Hermes contract "${contractName}" mismatch:`];
  if (projected.length > 0) {
    lines.push(`  events (${projected.length}):`);
    for (const ev of projected) {
      lines.push(`    - ${ev.type} [${ev.phase}]`);
    }
  } else {
    lines.push('  events: <none>');
  }
  lines.push(`  expected sequence: ${spec.sequence.join(' → ')}`);
  lines.push(`  expected terminal: ${spec.terminal}`);
  if (errors.length > 0) {
    lines.push(`  errors:`);
    for (const err of errors) {
      lines.push(`    - ${err}`);
    }
  }
  return lines.join('\n');
}

declare module 'vitest' {
  interface Assertion<T = unknown> {
    toMatchContract(contractName: OriaCoreContractName): T;
  }
  interface AsymmetricMatchersContaining {
    toMatchContract: (contractName: OriaCoreContractName) => unknown;
  }
}

expect.extend({
  toMatchContract(received: unknown, contractName: OriaCoreContractName): ToMatchContractResult {
    if (!Array.isArray(received)) {
      return {
        pass: false,
        message: () =>
          `expected an array of Hermes event records, received ${typeof received} (${JSON.stringify(received).slice(0, 80)})`,
      };
    }
    const spec = ORIA_CORE_CONTRACTS[contractName];
    if (!spec) {
      return {
        pass: false,
        message: () =>
          `unknown Hermes contract "${contractName}" — register it in ORIA_CORE_CONTRACTS first`,
      };
    }
    return validateAgainstContract(received, spec, contractName);
  },
});

/**
 * Re-export the contract catalogue for convenience — tests that want to do
 * their own assertions (e.g. asserting on a specific event id) can import
 * the spec without round-tripping through the matcher.
 */
export type { OriaCoreContractSpec, OriaCoreEventContract, OriaCoreEventType };
export { ORIA_CORE_CONTRACTS };
