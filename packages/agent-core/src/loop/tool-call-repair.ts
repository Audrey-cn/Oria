/**
 * tool-call-repair — normalize malformed tool-call inputs before execution.
 *
 * Models (especially third-party / open-weight models) occasionally emit tool
 * arguments in shapes the tool host cannot consume directly:
 *   - a JSON string (sometimes wrapped in markdown fences)
 *   - trailing commas inside otherwise complete containers
 *   - real arguments nested under a sole wrapper key (`arguments`, `input`, `parameters`, `args`)
 *   - schema-mismatched primitive/container encodings (e.g. stringified JSON
 *     arrays/objects like `edits: "[{...}]"`, numeric strings `"6"` for number
 *     fields, or `"true"`/`"false"` for boolean fields)
 *
 * This module repairs such shapes deterministically before execution so tool
 * reliability stays high regardless of which model backend is active.
 */

import { parseModelJson } from '../safety/model-json';

const WRAPPER_KEYS = ['arguments', 'input', 'parameters', 'args'] as const;

export interface JsonSchemaLike {
  type?: string | string[];
  properties?: Record<string, JsonSchemaLike>;
  items?: JsonSchemaLike;
  required?: string[];
  nullable?: boolean;
  enum?: unknown[];
  additionalProperties?: boolean | JsonSchemaLike;
  anyOf?: JsonSchemaLike[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  // Tool providers can include additional keywords. Never rewrite the wire schema.
  [keyword: string]: unknown;
}

export interface ToolCallRepairResult {
  /** Undefined means arguments are incomplete or violate the tool contract. Never dispatch it as {}. */
  input: Record<string, unknown> | undefined;
  repaired: boolean;
  fixes: string[];
}

/**
 * Remove trailing commas before `}` or `]` while respecting quoted strings and
 * escape sequences so string contents are never corrupted.
 */
function stripTrailingCommas(text: string): { text: string; changed: boolean } {
  let out = '';
  let inStr = false;
  let escaped = false;
  let changed = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      let previous = i - 1;
      while (previous >= 0 && /\s/.test(text[previous])) previous -= 1;
      if ((text[j] === '}' || text[j] === ']') && !'{[,'.includes(text[previous])) {
        changed = true;
        continue;
      }
    }
    out += ch;
  }

  return { text: out, changed };
}

function parseJsonWithRepairs(
  rawText: string,
  expectedKind: 'object' | 'array',
  allowTrailingCommas = true
): { value: unknown; fixes: string[] } | undefined {
  const fixes: string[] = [];
  // Only unwrap a whole, closed fence. Extracting a prefix or synthesizing
  // closing brackets could turn an incomplete request into an executable one.
  const trimmed = rawText.trim();
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  const candidate = fence ? fence[1].trim() : trimmed;
  if (fence) fixes.push('strip_markdown_fence');

  const tryParse = (src: string): unknown | undefined => {
    const parsed = parseModelJson(src);
    if (expectedKind === 'object') {
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
    }
    return Array.isArray(parsed) ? parsed : undefined;
  };

  const direct = tryParse(candidate);
  if (direct !== undefined) return { value: direct, fixes };

  if (!allowTrailingCommas) return undefined;
  const { text: noTrailing, changed: removedCommas } = stripTrailingCommas(candidate);
  if (removedCommas) {
    const parsed = tryParse(noTrailing);
    if (parsed !== undefined) {
      fixes.push('strip_trailing_commas');
      return { value: parsed, fixes };
    }
  }

  return undefined;
}

function schemaHasType(schema: JsonSchemaLike | undefined, target: string): boolean {
  if (!schema || !schema.type) return false;
  if (Array.isArray(schema.type)) return schema.type.includes(target);
  return schema.type === target;
}

// Check the structural constraints used by Oria's tools before the batch is
// dispatched. Tool-specific semantics and extension keywords stay with the host.
// In particular, never pick a union branch to repair, fill defaults or drop keys.
function acceptsToolValue(value: unknown, schema: JsonSchemaLike | boolean | undefined): boolean {
  if (schema === false || value === undefined) return false;
  if (!schema || schema === true) return true;
  if (value === null && schema.nullable === true) return true;

  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (
    schema.type &&
    !schemaHasType(schema, kind) &&
    !(schemaHasType(schema, 'integer') && Number.isSafeInteger(value))
  )
    return false;
  if (
    Array.isArray(schema.enum) &&
    (typeof value !== 'object' || value === null) &&
    !schema.enum.includes(value)
  )
    return false;
  if (
    Array.isArray(schema.anyOf) &&
    !schema.anyOf.some((option) => acceptsToolValue(value, option))
  )
    return false;

  if (typeof value === 'number') {
    return (
      Number.isFinite(value) &&
      !(typeof schema.minimum === 'number' && value < schema.minimum) &&
      !(typeof schema.maximum === 'number' && value > schema.maximum)
    );
  }
  if (
    typeof value === 'string' &&
    (schema.minLength !== undefined || schema.maxLength !== undefined)
  ) {
    // JSON Schema counts Unicode code points, including non-BMP characters.
    const length = Array.from(value).length;
    return (
      !(typeof schema.minLength === 'number' && length < schema.minLength) &&
      !(typeof schema.maxLength === 'number' && length > schema.maxLength)
    );
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) return false;
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return false;
    const items = schema.items;
    // Tuple schemas have a different meaning from a homogeneous item schema.
    return (
      items === undefined ||
      Array.isArray(items) ||
      !!schema.prefixItems ||
      value.every((item) => acceptsToolValue(item, items))
    );
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (
      Array.isArray(schema.required) &&
      schema.required.some(
        (key) =>
          typeof key === 'string' && (!Object.hasOwn(record, key) || record[key] === undefined)
      )
    )
      return false;
    for (const key of Object.keys(record)) {
      const property =
        schema.properties && Object.hasOwn(schema.properties, key)
          ? schema.properties[key]
          : schema.patternProperties
            ? undefined
            : schema.additionalProperties;
      if (!acceptsToolValue(record[key], property)) return false;
    }
  }
  return true;
}

function coerceValueBySchema(
  value: unknown,
  schema: JsonSchemaLike | undefined,
  fieldPath: string,
  fixes: string[]
): unknown {
  if (!schema || value === null || value === undefined) return value;

  if (typeof value === 'string') {
    // An already valid string may be a literal command, an identifier or file
    // contents. Never reinterpret it merely because another type is allowed.
    if (!schema.type || schemaHasType(schema, 'string')) return value;
    const trimmed = value.trim();
    const kind = trimmed.startsWith('[') ? 'array' : trimmed.startsWith('{') ? 'object' : undefined;
    if (kind && schemaHasType(schema, kind)) {
      const parsed = parseJsonWithRepairs(value, kind);
      if (!parsed) return value;
      value = parsed.value;
      fixes.push(`coerce:${fieldPath}:string->${kind}`);
    } else if (schemaHasType(schema, 'boolean') && /^(true|false)$/i.test(trimmed)) {
      fixes.push(`coerce:${fieldPath}:string->boolean`);
      return trimmed.toLowerCase() === 'true';
    } else if (schemaHasType(schema, 'number') || schemaHasType(schema, 'integer')) {
      const decimal = schemaHasType(schema, 'number') ? /^-?\d+(?:\.\d+)?$/ : /^-?\d+(?:\.0+)?$/;
      const num = Number(trimmed);
      if (
        decimal.test(trimmed) &&
        Number.isFinite(num) &&
        (!Number.isInteger(num) || Number.isSafeInteger(num))
      ) {
        fixes.push(`coerce:${fieldPath}:string->number`);
        return num;
      }
    }
  }

  if (Array.isArray(value)) {
    const items = schema.items;
    if (!items || Array.isArray(items) || schema.prefixItems) return value;
    return value.map((item, idx) =>
      coerceValueBySchema(item, items, `${fieldPath}[${idx}]`, fixes)
    );
  }
  if (value && typeof value === 'object') {
    return coerceRecordBySchema(value as Record<string, unknown>, schema, fieldPath, fixes);
  }
  return value;
}

function coerceRecordBySchema(
  record: Record<string, unknown>,
  schema: JsonSchemaLike | undefined,
  prefix: string,
  fixes: string[]
): Record<string, unknown> {
  if (!schema?.properties) return record;
  let mutated = false;
  const out: Record<string, unknown> = { ...record };

  for (const [key, propSchema] of Object.entries(schema.properties)) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const before = record[key];
    const path = prefix ? `${prefix}.${key}` : key;
    const after = coerceValueBySchema(before, propSchema, path, fixes);
    if (after !== before) {
      out[key] = after;
      mutated = true;
    }
  }

  return mutated ? out : record;
}

/**
 * Repair a raw tool-call input using structural normalization + optional JSON
 * Schema type coercion, returning both the repaired object and telemetry about
 * which fixes were applied.
 */
export function repairToolInputWithSchema(
  raw: unknown,
  schema?: JsonSchemaLike
): ToolCallRepairResult {
  const fixes: string[] = [];
  let record: Record<string, unknown>;

  if (typeof raw === 'string') {
    const parsed = parseJsonWithRepairs(raw, 'object');
    if (!parsed) return { input: undefined, repaired: false, fixes: [] };
    record = parsed.value as Record<string, unknown>;
    fixes.push('parse_json_string', ...parsed.fixes);
  } else if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { input: undefined, repaired: false, fixes: [] };
  } else {
    record = raw as Record<string, unknown>;
  }

  // Unwrap a sole wrapper key whose value carries the real arguments, unless
  // the tool's own schema explicitly declares that property name.
  const keys = Object.keys(record);
  if (keys.length === 1 && (WRAPPER_KEYS as readonly string[]).includes(keys[0])) {
    const wrapperKey = keys[0];
    const schemaDeclaresKey = Boolean(
      (schema?.properties && Object.hasOwn(schema.properties, wrapperKey)) ||
      (Array.isArray(schema?.required) && schema.required.includes(wrapperKey)) ||
      schema?.$ref ||
      schema?.anyOf ||
      schema?.oneOf ||
      schema?.allOf ||
      schema?.patternProperties ||
      schema?.additionalProperties
    );
    if (!schemaDeclaresKey) {
      const inner = record[wrapperKey];
      if (typeof inner === 'string') {
        const parsed = parseJsonWithRepairs(inner, 'object');
        if (!parsed) return { input: undefined, repaired: false, fixes: [] };
        record = parsed.value as Record<string, unknown>;
        fixes.push(`unwrap:${wrapperKey}`, 'parse_json_string', ...parsed.fixes);
      } else if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
        record = inner as Record<string, unknown>;
        fixes.push(`unwrap:${wrapperKey}`);
      } else {
        return { input: undefined, repaired: false, fixes: [] };
      }
    }
  }

  const coerced = coerceRecordBySchema(record, schema, '', fixes);
  if (!acceptsToolValue(coerced, schema)) return { input: undefined, repaired: false, fixes: [] };
  return {
    input: coerced,
    repaired: fixes.length > 0,
    fixes,
  };
}

export function repairToolInput(raw: unknown): Record<string, unknown> | undefined {
  return repairToolInputWithSchema(raw).input;
}

// Parse the entire argument payload before any call in the batch is published.
// A valid empty object is distinct from an empty or damaged argument stream.
export function coerceToolArgsText(
  raw: string,
  options?: { allowTrailingCommas?: boolean }
): Record<string, unknown> | undefined {
  return parseJsonWithRepairs(raw, 'object', options?.allowTrailingCommas)?.value as
    Record<string, unknown> | undefined;
}
