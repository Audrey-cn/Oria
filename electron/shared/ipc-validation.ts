/**
 * IPC input validation middleware using Zod schemas.
 *
 * Electron's ipcMain.handle() accepts arbitrary arguments from the renderer
 * process, which is a major security gap — TypeScript types are erased at
 * runtime and cannot protect against malformed or malicious payloads. This
 * module provides a `validateIpcCall` wrapper that validates inputs against
 * Zod schemas before the handler executes, returning structured error
 * responses when validation fails.
 *
 * Usage:
 *   import { validateIpcCall } from '@electron/shared/ipc-validation';
 *   import { z } from 'zod';
 *
 *   ipcMain.handle('my-channel', validateIpcCall(z.object({ id: z.string() }), async (event, input) => {
 *     // input is typed as { id: string } — guaranteed at runtime
 *   }));
 */

import type { IpcMainInvokeEvent } from 'electron';
import { ZodError, type ZodSchema, type ZodIssue } from 'zod';

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

/** Structured validation error returned to the renderer when input is invalid. */
export interface IpcValidationError {
  ok: false;
  error: string;
  validationErrors: ZodIssue[];
}

/** Successful IPC call result. */
export interface IpcValidationSuccess<T> {
  ok: true;
  data: T;
}

export type IpcValidationResult<T> = IpcValidationSuccess<T> | IpcValidationError;

// ---------------------------------------------------------------------------
// Type helper — wraps a Zod schema as the IPC input contract
// ---------------------------------------------------------------------------

/** Branded type that ties a Zod schema to its inferred input type. */
export type IpcSchema<T> = ZodSchema<T>;

// ---------------------------------------------------------------------------
// Error formatting
// ---------------------------------------------------------------------------

/**
 * Create a structured validation error response from a ZodError.
 *
 * This is the canonical shape the renderer can rely on when validation fails:
 *   { ok: false, error: "<human-readable summary>", validationErrors: [...] }
 */
export function createValidationError(error: ZodError): IpcValidationError {
  const issues: ZodIssue[] = error.issues;
  const summary =
    issues.length === 1
      ? issues[0]!.message
      : `${issues.length} validation errors: ${issues.map((i) => i.message).join('; ')}`;

  return {
    ok: false,
    error: summary,
    validationErrors: issues,
  };
}

// ---------------------------------------------------------------------------
// validateIpcCall — main middleware
// ---------------------------------------------------------------------------

type IpcHandler<TInput, TOutput> = (event: IpcMainInvokeEvent, input: TInput) => Promise<TOutput>;

/**
 * Wrap an IPC handler with Zod-based input validation.
 *
 * When the renderer sends an IPC message, the first argument after `event`
 * is validated against `schema`. If validation fails, a structured
 * `IpcValidationError` is returned immediately — the handler never executes.
 *
 * This function returns a regular `ipcMain.handle`-compatible callback
 * (event, ...args) => Promise<TOutput | IpcValidationError>.
 */
export function validateIpcCall<TInput, TOutput>(
  schema: ZodSchema<TInput>,
  handler: IpcHandler<TInput, TOutput>
): (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<TOutput | IpcValidationError> {
  return async (
    event: IpcMainInvokeEvent,
    ...args: unknown[]
  ): Promise<TOutput | IpcValidationError> => {
    // IPC handlers receive (event, arg1, arg2, …) — we support two patterns:
    // 1. Single object payload: validateIpcCall(schema, handler) → validates args[0]
    // 2. No-arg handlers (e.g. ping): args is empty, schema should be z.void() or z.undefined()
    const rawInput: unknown = args.length === 0 ? undefined : args[0];

    const result = schema.safeParse(rawInput);
    if (!result.success) {
      return createValidationError(result.error);
    }

    // At this point `result.data` is the validated & typed input
    return handler(event, result.data);
  };
}

// ---------------------------------------------------------------------------
// validateOrThrow — variant that throws on validation failure
// ---------------------------------------------------------------------------

/**
 * Like `validateIpcCall`, but throws an error instead of returning an
 * `IpcValidationError` when validation fails. Use this for handlers that
 * already use try/catch and return their own error shapes.
 */
export function validateOrThrow<TInput, TOutput>(
  schema: ZodSchema<TInput>,
  handler: IpcHandler<TInput, TOutput>
): (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<TOutput> {
  return async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<TOutput> => {
    const rawInput: unknown = args.length === 0 ? undefined : args[0];
    // Zod .parse() throws ZodError on failure
    const validated = schema.parse(rawInput);
    return handler(event, validated);
  };
}

// ---------------------------------------------------------------------------
// Convenience: validate a single argument with a schema
// ---------------------------------------------------------------------------

/**
 * Validate an arbitrary value against a Zod schema. Returns the typed value
 * or a structured error — does not throw.
 *
 * Useful for validating individual arguments when the IPC handler takes
 * multiple parameters.
 */
export function validateInput<T>(schema: ZodSchema<T>, value: unknown): IpcValidationResult<T> {
  const result = schema.safeParse(value);
  if (result.success) {
    return { ok: true, data: result.data };
  }
  return createValidationError(result.error);
}
