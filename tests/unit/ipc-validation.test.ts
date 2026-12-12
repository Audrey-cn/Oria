/**
 * Unit tests for IPC validation middleware.
 *
 * Tests validateIpcCall, createValidationError, validateOrThrow, and
 * validateInput — ensuring the security boundary between renderer and
 * main process is enforced at runtime.
 */

import { describe, expect, it } from 'vitest';
import { z, ZodError } from 'zod';
import {
  validateIpcCall,
  validateOrThrow,
  validateInput,
  createValidationError,
  type IpcValidationError,
} from '@electron/shared/ipc-validation';

// ---------------------------------------------------------------------------
// Helper: create a fake IpcMainInvokeEvent (Electron types not in tests)
// ---------------------------------------------------------------------------

function fakeEvent() {
  return {} as Parameters<Parameters<typeof validateIpcCall>[1]>[0];
}

// ===========================================================================
// validateIpcCall
// ===========================================================================

describe('validateIpcCall', () => {
  const stringSchema = z.string().min(1);

  it('passes valid input to the handler', async () => {
    const handler = validateIpcCall(stringSchema, async (_event, input) => {
      return { received: input };
    });

    const result = await handler(fakeEvent(), 'hello');
    expect(result).toEqual({ received: 'hello' });
  });

  it('returns IpcValidationError when input fails validation', async () => {
    const handler = validateIpcCall(stringSchema, async (_event, input) => {
      return { received: input };
    });

    const result = await handler(fakeEvent(), 123);

    // Result should be an error object, not a success
    expect(result).toHaveProperty('ok', false);
    const err = result as IpcValidationError;
    expect(err.error).toBeDefined();
    expect(err.validationErrors).toBeInstanceOf(Array);
    expect(err.validationErrors.length).toBeGreaterThan(0);
  });

  it('returns structured error with validationErrors array', async () => {
    const objectSchema = z.object({
      id: z.string().min(1),
      age: z.number().int().positive(),
    });

    const handler = validateIpcCall(objectSchema, async (_event, input) => input);

    // Missing both fields
    const result = await handler(fakeEvent(), {});
    const err = result as IpcValidationError;
    expect(err.ok).toBe(false);
    expect(err.validationErrors.length).toBeGreaterThanOrEqual(2);
    expect(err.error).toContain('validation errors');
  });

  it('handles undefined input for no-arg handlers', async () => {
    const voidSchema = z.undefined();

    const handler = validateIpcCall(voidSchema, async (_event, _input) => 'pong');

    const result = await handler(fakeEvent());
    expect(result).toBe('pong');
  });

  it('rejects undefined when schema expects a value', async () => {
    const handler = validateIpcCall(z.string(), async (_event, input) => input);

    const result = await handler(fakeEvent());
    const err = result as IpcValidationError;
    expect(err.ok).toBe(false);
    expect(err.validationErrors.length).toBeGreaterThan(0);
  });

  it('preserves the full error message for single-field failures', async () => {
    const schema = z.string().min(1);
    const handler = validateIpcCall(schema, async (_event, input) => ({ id: input }));

    const result = await handler(fakeEvent(), '');
    const err = result as IpcValidationError;
    expect(err.ok).toBe(false);
    // Single field → summary is just the message, not "N validation errors"
    expect(err.error).toBeTruthy();
    expect(err.validationErrors.length).toBe(1);
  });

  it('rejects null bytes in string schemas', async () => {
    const schema = z.string().refine((s) => !s.includes('\0'), 'null bytes not allowed');
    const handler = validateIpcCall(schema, async (_event, input) => input);

    const validResult = await handler(fakeEvent(), '/home/user/file.txt');
    expect(validResult).toBe('/home/user/file.txt');

    const nullResult = await handler(fakeEvent(), '/home/user/file\0.txt');
    const err = nullResult as IpcValidationError;
    expect(err.ok).toBe(false);
  });

  it('rejects whitespace-only strings with min(1)', async () => {
    const schema = z.string().trim().min(1);
    const handler = validateIpcCall(schema, async (_event, input) => input);

    const validResult = await handler(fakeEvent(), 'ls -la');
    expect(validResult).toBe('ls -la');

    const emptyResult = await handler(fakeEvent(), '   ');
    const err = emptyResult as IpcValidationError;
    expect(err.ok).toBe(false);
  });
});

// ===========================================================================
// createValidationError
// ===========================================================================

describe('createValidationError', () => {
  it('formats a single-issue ZodError', () => {
    // Use a real schema failure to produce a proper ZodError
    const result = z.string().min(1).safeParse('');
    if (!result.success) {
      const err = createValidationError(result.error);
      expect(err.ok).toBe(false);
      expect(err.error).toBeTruthy();
      expect(err.validationErrors).toHaveLength(1);
      expect(err.validationErrors[0]!.path).toEqual([]);
    } else {
      // Should not reach here — empty string should fail min(1)
      expect.unreachable('Expected validation to fail');
    }
  });

  it('formats a multi-issue ZodError', () => {
    const result = z
      .object({ id: z.string().min(1), age: z.number().int().positive() })
      .safeParse({});
    if (!result.success) {
      const err = createValidationError(result.error);
      expect(err.ok).toBe(false);
      expect(err.error).toContain('2 validation errors');
      expect(err.validationErrors).toHaveLength(2);
    } else {
      expect.unreachable('Expected validation to fail');
    }
  });

  it('formats a ZodError from an invalid type', () => {
    const result = z.number().safeParse('not-a-number');
    if (!result.success) {
      const err = createValidationError(result.error);
      expect(err.ok).toBe(false);
      expect(err.validationErrors.length).toBeGreaterThan(0);
    } else {
      expect.unreachable('Expected validation to fail');
    }
  });
});

// ===========================================================================
// validateOrThrow
// ===========================================================================

describe('validateOrThrow', () => {
  const stringSchema = z.string().min(1);

  it('passes valid input to the handler', async () => {
    const handler = validateOrThrow(stringSchema, async (_event, input) => {
      return { received: input };
    });

    const result = await handler(fakeEvent(), 'hello');
    expect(result).toEqual({ received: 'hello' });
  });

  it('throws ZodError when input fails validation', async () => {
    const handler = validateOrThrow(stringSchema, async (_event, input) => input);

    await expect(handler(fakeEvent(), 123)).rejects.toThrow(ZodError);
  });

  it('throws ZodError for undefined input on required schema', async () => {
    const handler = validateOrThrow(z.object({ id: z.string() }), async (_event, input) => input);

    await expect(handler(fakeEvent())).rejects.toThrow(ZodError);
  });
});

// ===========================================================================
// validateInput
// ===========================================================================

describe('validateInput', () => {
  const numberSchema = z.number().int().positive();

  it('returns validated data for valid input', () => {
    const result = validateInput(numberSchema, 42);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toBe(42);
    }
  });

  it('returns structured error for invalid input', () => {
    const result = validateInput(numberSchema, -5);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeDefined();
      expect(result.validationErrors.length).toBeGreaterThan(0);
    }
  });

  it('returns structured error for wrong type', () => {
    const result = validateInput(numberSchema, 'not-a-number');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.validationErrors.length).toBeGreaterThan(0);
    }
  });
});
