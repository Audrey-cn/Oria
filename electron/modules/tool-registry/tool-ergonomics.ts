/**
 * Agent-Computer Interface (ACI) ergonomics — P1 harness.
 *
 * SWE-agent's finding (arXiv:2405.15793, MIT) is that a well-tuned ACI matters as
 * much as prompt engineering: tool *output* shaped for the model markedly improves
 * agent reliability. This pure layer post-processes every tool result:
 *
 *   1. Empty output  → an explicit success message (SWE-agent ACI principle #4:
 *      "Your command ran successfully and did not produce any output."). A blank
 *      result otherwise reads to the model as a failure.
 *   2. Oversized output → head+tail kept with a clear omission marker, so a huge
 *      result never blows the context budget or buries the useful ends.
 *   3. Post-edit verification (the "in-run verification step") → when an edit tool
 *      writes a `.json` file, the new content is JSON-validated and an advisory note
 *      is appended on failure. JSON is the only format we can verify with ZERO false
 *      positives purely (no fs/process); a heuristic syntax check for JS/TS would
 *      false-positive on regex literals/templates and mislead the model, so other
 *      languages are verified by the agent itself via `buildVerificationInstruction`.
 *
 * Pure and synchronous: it inspects the tool input/output only — no disk,
 * no spawn — which keeps it fast and fully unit-testable. The companion
 * `formatOrOffloadToolOutput` is the one exception: oversized results may be
 * written to disk so the full output survives while the model sees a preview.
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface ToolErgonomicsOptions {
  /** Above this length the output is truncated. */
  maxChars: number;
  /** Characters kept from the start when truncating. */
  headChars: number;
  /** Characters kept from the end when truncating (errors often sit at the tail). */
  tailChars: number;
}

export const DEFAULT_ERGONOMICS: ToolErgonomicsOptions = {
  maxChars: 16000,
  headChars: 11000,
  tailChars: 4000,
};

export const EMPTY_OUTPUT_MESSAGE = '(The tool ran successfully and produced no output.)';

type PlainRecord = Record<string, unknown>;

const TITLE_KEYS = ['path', 'filePath', 'file_path', 'relativePath', 'command', 'query', 'name'];
const BODY_KEYS = ['content', 'text', 'output', 'stdout', 'stderr', 'error', 'result', 'message'];

function isPlainRecord(value: unknown): value is PlainRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readablePrimitive(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return null;
}

function readDisplayField(record: PlainRecord, keys: string[]): string | null {
  for (const key of keys) {
    const value = readablePrimitive(record[key]);
    if (value !== null && value !== '') return value;
  }
  return null;
}

function jsonStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(
      value,
      (_key, nested) => {
        if (typeof nested !== 'object' || nested === null) return nested;
        if (seen.has(nested)) return '[Circular]';
        seen.add(nested);
        return nested;
      },
      2
    );
  } catch {
    if (isPlainRecord(value)) return `{ ${Object.keys(value).join(', ')} }`;
    return String(value ?? '');
  }
}

function formatNestedValue(value: unknown): string {
  const primitive = readablePrimitive(value);
  if (primitive !== null) return primitive;
  if (Array.isArray(value))
    return value.map((item, index) => formatStructuredItem(item, index)).join('\n');
  if (isPlainRecord(value)) return formatStructuredRecord(value, null);
  return jsonStringify(value);
}

function formatCommandLikeRecord(record: PlainRecord): string | null {
  const command = readDisplayField(record, ['command', 'cmd']);
  const stdout = readablePrimitive(record.stdout);
  const stderr = readablePrimitive(record.stderr);
  const output = readablePrimitive(record.output);
  const exitCode = readablePrimitive(record.exitCode) ?? readablePrimitive(record.exit_code);
  const status = readablePrimitive(record.status);

  if (!command && stdout === null && stderr === null) return null;

  const lines: string[] = [];
  if (command) lines.push(`$ ${command}`);
  if (output) lines.push(output.trimEnd());
  if (stdout) lines.push(stdout.trimEnd());
  if (stderr) lines.push(stderr.trimEnd());
  if (exitCode !== null) lines.push(`exit code: ${exitCode}`);
  else if (status) lines.push(`status: ${status}`);
  return lines.filter((line) => line.trim() !== '').join('\n');
}

function formatStructuredRecord(record: PlainRecord, index: number | null): string {
  const commandText = formatCommandLikeRecord(record);
  if (commandText) return commandText;

  const title = readDisplayField(record, TITLE_KEYS);
  const body = readDisplayField(record, BODY_KEYS);
  const usedKeys = new Set([...TITLE_KEYS, ...BODY_KEYS]);
  const detailLines: string[] = [];

  for (const [key, value] of Object.entries(record)) {
    if (usedKeys.has(key) || value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    detailLines.push(`${key}: ${formatNestedValue(value)}`);
  }

  const header = title ?? (index === null ? null : `Result ${index + 1}`);
  const sections = [header, body, ...detailLines].filter(
    (section): section is string => typeof section === 'string' && section.trim() !== ''
  );

  if (sections.length > 0) return sections.join('\n');
  return jsonStringify(record);
}

function formatStructuredItem(value: unknown, index: number): string {
  const primitive = readablePrimitive(value);
  if (primitive !== null) return primitive;
  if (Array.isArray(value))
    return value.map((item, nestedIndex) => formatStructuredItem(item, nestedIndex)).join('\n');
  if (isPlainRecord(value)) return formatStructuredRecord(value, index);
  return jsonStringify(value);
}

function toReadableToolOutput(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw === null || raw === undefined) return '';
  if (Array.isArray(raw)) {
    return raw.map((item, index) => formatStructuredItem(item, index)).join('\n\n');
  }
  if (isPlainRecord(raw)) return formatStructuredRecord(raw, null);
  return String(raw);
}

/** Shape a raw tool result for the model: empty → message, huge → truncated. */
export function formatToolOutput(
  raw: unknown,
  options: ToolErgonomicsOptions = DEFAULT_ERGONOMICS
): string {
  const text = toReadableToolOutput(raw);
  if (text.trim() === '') return EMPTY_OUTPUT_MESSAGE;

  const { maxChars, headChars, tailChars } = options;
  if (text.length <= maxChars) return text;

  const omitted = text.length - headChars - tailChars;
  if (omitted <= 0) return text;
  return (
    `${text.slice(0, headChars)}\n\n` +
    `[... ${omitted} characters omitted to keep the output readable; ` +
    `the start and end are shown ...]\n\n` +
    `${text.slice(text.length - tailChars)}`
  );
}

export interface OffloadToolOutputOptions {
  /** Above this length the full output spills to disk. Defaults to 16,000. */
  maxChars?: number;
  /** Spill directory. Defaults to `<os.tmpdir()>/oria-step-outputs`. */
  offloadDir?: string;
  /** Stable, human-readable stem for the spill file; unsafe chars are replaced. */
  stepId?: string;
}

function safeFileStem(stepId: string | undefined): string {
  if (!stepId) return randomUUID();
  const sanitized = stepId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  return sanitized || randomUUID();
}

/** Write via temp file + rename so a crash never leaves a half-written result. */
function writeOffloadFile(dir: string, filePath: string, text: string): boolean {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, text, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
    return true;
  } catch {
    return false;
  }
}

function offloadPreview(text: string, filePath: string, maxChars: number): string {
  // Keep the preview bounded even when callers pass a small maxChars.
  const headChars = Math.max(1, Math.floor(maxChars * 0.6));
  const tailChars = Math.max(1, Math.floor(maxChars * 0.25));
  const omitted = text.length - headChars - tailChars;
  return (
    `Full output (${text.length} chars) saved to: ${filePath}\n\n` +
    `${text.slice(0, headChars)}\n\n` +
    `[... ${omitted} characters omitted; full output saved to the file above ...]\n\n` +
    `${text.slice(text.length - tailChars)}`
  );
}

/**
 * Shape a tool result for the model, spilling oversized output to disk first.
 * The spill is best-effort: a disk error (read-only FS, permissions) degrades
 * to plain truncation rather than failing the tool call.
 */
export function formatOrOffloadToolOutput(
  rawOutput: unknown,
  options: OffloadToolOutputOptions = {}
): string {
  const text = toReadableToolOutput(rawOutput);
  if (text.trim() === '') return EMPTY_OUTPUT_MESSAGE;

  const maxChars = options.maxChars ?? DEFAULT_ERGONOMICS.maxChars;
  if (text.length <= maxChars) return text;

  const offloadDir = options.offloadDir ?? join(tmpdir(), 'oria-step-outputs');
  const filePath = join(offloadDir, `${safeFileStem(options.stepId)}.txt`);
  return writeOffloadFile(offloadDir, filePath, text)
    ? offloadPreview(text, filePath, maxChars)
    : formatToolOutput(text);
}

const EDIT_PATH_KEYS = ['path', 'file_path', 'filePath'];
const EDIT_CONTENT_KEYS = ['new_text', 'content', 'file_text', 'new_str', 'text'];

function readStringField(input: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string') return value;
  }
  return null;
}

function fileExtension(filePath: string): string {
  const base = filePath.slice(filePath.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

/**
 * Verify the new content an edit would write, returning an advisory note or `null`.
 * Only JSON is checked — it is verifiable with zero false positives and no I/O.
 */
export function verifyEditedContent(filePath: string, content: string): string | null {
  const ext = fileExtension(filePath);
  if (ext !== '.json') return null;
  if (content.trim() === '') return null; // empty/placeholder file — nothing to verify
  try {
    JSON.parse(content);
    return null;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return `⚠ Verification: the new content of ${filePath} is not valid JSON (${reason}). Fix the edit before continuing.`;
  }
}

/** A tool output that already reports its own failure — don't append a verify note. */
function looksLikeFailure(output: string): boolean {
  return /^\s*(error|failed|workspace contract violation|cannot|unable)\b/i.test(output);
}

/**
 * Apply the full ACI ergonomics pass to one tool result. `toolName`/`input` let it
 * attach a post-edit verification note for edit tools; `rawOutput` is the tool's
 * returned string.
 */
export function applyToolErgonomics(
  toolName: string,
  input: unknown,
  rawOutput: unknown,
  options: ToolErgonomicsOptions = DEFAULT_ERGONOMICS
): string {
  const formatted = formatToolOutput(rawOutput, options);
  if (looksLikeFailure(formatted) || !input || typeof input !== 'object') return formatted;

  const record = input as Record<string, unknown>;
  const filePath = readStringField(record, EDIT_PATH_KEYS);
  const content = readStringField(record, EDIT_CONTENT_KEYS);
  if (filePath === null || content === null) return formatted;

  const note = verifyEditedContent(filePath, content);
  return note ? `${formatted}\n\n${note}` : formatted;
}
