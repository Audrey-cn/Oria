import { describe, it, expect } from 'vitest';
import {
  repairToolInput,
  repairToolInputWithSchema,
  coerceToolArgsText,
  type JsonSchemaLike,
} from './tool-call-repair';

describe('repairToolInput', () => {
  it('parses a JSON-string input', () => {
    expect(repairToolInput('{"path":"a.ts"}')).toEqual({ path: 'a.ts' });
  });

  it('unwraps a sole wrapper key', () => {
    expect(repairToolInput({ arguments: { path: 'a.ts' } })).toEqual({ path: 'a.ts' });
    expect(repairToolInput({ input: '{"q":"x"}' })).toEqual({ q: 'x' });
  });

  it('passes through a plain object and rejects non-objects', () => {
    expect(repairToolInput({ path: 'a' })).toEqual({ path: 'a' });
    expect(repairToolInput('not json')).toBeUndefined();
    expect(repairToolInput(42)).toBeUndefined();
    expect(repairToolInput(['a'])).toBeUndefined();
  });
});

describe('coerceToolArgsText', () => {
  it('parses plain JSON', () => {
    expect(coerceToolArgsText('{"path":"a.ts"}')).toEqual({ path: 'a.ts' });
  });

  it('recovers JSON wrapped in a markdown code fence', () => {
    expect(coerceToolArgsText('```json\n{"q":"hello"}\n```')).toEqual({ q: 'hello' });
    expect(coerceToolArgsText('```\n{"q":"hi"}\n```')).toEqual({ q: 'hi' });
  });

  it('respects braces inside string values', () => {
    expect(coerceToolArgsText('{"text":"a {nested} brace"}')).toEqual({
      text: 'a {nested} brace',
    });
  });

  it('removes trailing commas in objects and arrays without touching string literals', () => {
    expect(
      coerceToolArgsText('{"path":"a, } b.ts","edits":[{"target":"x","replacement":"y",},],}')
    ).toEqual({
      path: 'a, } b.ts',
      edits: [{ target: 'x', replacement: 'y' }],
    });
  });

  it('rejects repeated members, including escaped keys and duplicates in nested objects', () => {
    for (const raw of [
      '{"path":"a","path":"b"}',
      '{"path":"a","pa\\u0074h":"b",}',
      '{"items":[{"name":"a","name":"b"}]}',
      '{"limit":1e999}',
    ]) {
      expect(coerceToolArgsText(raw)).toBeUndefined();
      expect(repairToolInputWithSchema(raw).input).toBeUndefined();
    }
    const valid = { '': 'a:b', items: [{ name: '"a":' }, { name: 'b' }] };
    expect(coerceToolArgsText(JSON.stringify(valid))).toEqual(valid);
  });

  it('distinguishes an explicit empty object from invalid arguments', () => {
    expect(coerceToolArgsText('{}')).toEqual({});
    expect(repairToolInputWithSchema({}).input).toEqual({});
  });

  it.each([
    '',
    'no json here',
    '{broken',
    '{,}',
    'null',
    '[]',
    '[{}]',
    'true',
    '{"query":"oria harness","limit":6',
    '{"edits":[{"target":"a","replacement":"b"',
    'Sure! Here are the args: {"path":"x","n":2} done',
    '{} {"path":',
    '```json\n{}',
  ])('rejects incomplete or ambiguous arguments %j', (raw) => {
    expect(coerceToolArgsText(raw)).toBeUndefined();
    expect(repairToolInputWithSchema(raw).input).toBeUndefined();
    expect(repairToolInputWithSchema({ arguments: raw }).input).toBeUndefined();
  });
});

describe('repairToolInputWithSchema', () => {
  const editFileSchema: JsonSchemaLike = {
    type: 'object',
    properties: {
      path: { type: 'string' },
      edits: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            target: { type: 'string' },
            replacement: { type: 'string' },
          },
        },
      },
      replaceAll: { type: 'boolean' },
      limit: { type: 'number' },
      options: {
        type: 'object',
        properties: {
          retries: { type: 'integer' },
          strict: { type: 'boolean' },
        },
      },
    },
  };

  it('rejects truncated encoded containers unless the schema allows a string', () => {
    expect(repairToolInputWithSchema({ edits: '[{"x":1}' }, editFileSchema).input).toBeUndefined();
    expect(repairToolInputWithSchema({ options: '{"x":1' }, editFileSchema).input).toBeUndefined();
    expect(
      repairToolInputWithSchema(
        { value: '[literal' },
        {
          properties: { value: { type: ['array', 'string'] } },
        }
      ).input
    ).toEqual({ value: '[literal' });
  });

  it('returns repaired=false for already clean schema-valid objects', () => {
    const res = repairToolInputWithSchema(
      { path: 'src/a.ts', replaceAll: false, limit: 6 },
      editFileSchema
    );
    expect(res.repaired).toBe(false);
    expect(res.fixes).toEqual([]);
    expect(res.input).toEqual({ path: 'src/a.ts', replaceAll: false, limit: 6 });
  });

  it('coerces stringified arrays, objects, numeric strings, and boolean strings per schema', () => {
    const res = repairToolInputWithSchema(
      {
        path: 'src/a.ts',
        edits: '[{"target":"foo","replacement":"bar",}]',
        replaceAll: 'true',
        limit: '10',
        options: '{"retries":"3","strict":"false"}',
      },
      editFileSchema
    );

    expect(res.repaired).toBe(true);
    expect(res.input).toEqual({
      path: 'src/a.ts',
      edits: [{ target: 'foo', replacement: 'bar' }],
      replaceAll: true,
      limit: 10,
      options: { retries: 3, strict: false },
    });
    expect(res.fixes).toEqual(
      expect.arrayContaining([
        'coerce:edits:string->array',
        'coerce:replaceAll:string->boolean',
        'coerce:limit:string->number',
        'coerce:options:string->object',
        'coerce:options.retries:string->number',
        'coerce:options.strict:string->boolean',
      ])
    );
  });

  it('handles fenced + trailing-comma + wrapper-key payloads end to end', () => {
    const res = repairToolInputWithSchema(
      {
        arguments: '```json\n{"path":"src/app.ts","limit":"5",}\n```',
      },
      editFileSchema
    );

    expect(res.repaired).toBe(true);
    expect(res.input).toEqual({ path: 'src/app.ts', limit: 5 });
    expect(res.fixes).toEqual(
      expect.arrayContaining([
        'unwrap:arguments',
        'strip_markdown_fence',
        'strip_trailing_commas',
        'coerce:limit:string->number',
      ])
    );
  });

  it('coerces trimmed, case-insensitive boolean strings only for boolean fields', () => {
    const res = repairToolInputWithSchema(
      { replaceAll: ' TRUE ', strict: 'False', label: 'true' },
      {
        type: 'object',
        properties: {
          replaceAll: { type: 'boolean' },
          strict: { type: 'boolean' },
          label: { type: 'string' },
        },
      }
    );

    expect(res.input).toEqual({ replaceAll: true, strict: false, label: 'true' });
    expect(res.fixes).toEqual(
      expect.arrayContaining(['coerce:replaceAll:string->boolean', 'coerce:strict:string->boolean'])
    );
  });

  it('coerces finite numeric strings only for declared numeric fields', () => {
    const res = repairToolInputWithSchema(
      { ratio: '3.14', count: '42', label: '42' },
      {
        type: 'object',
        properties: {
          ratio: { type: 'number' },
          count: { type: 'integer' },
          label: { type: 'string' },
        },
      }
    );
    expect(res.input).toEqual({ ratio: 3.14, count: 42, label: '42' });
  });

  it.each([
    { limit: ' ' },
    { limit: '1e3' },
    { limit: null },
    { limit: true },
    { replaceAll: 'no' },
    { replaceAll: 1 },
    { path: 5 },
    { options: 'text' },
    { edits: {} },
    { edits: [null] },
    { options: { retries: '3.14' } },
    { options: { retries: '9007199254740993' } },
    { options: { retries: '3.00000000000000001' } },
  ])('rejects a mismatched or lossy value in %j', (input) => {
    expect(repairToolInputWithSchema(input, editFileSchema)).toEqual({
      input: undefined,
      repaired: false,
      fixes: [],
    });
  });

  it('preserves valid strings, including encoded JSON, in type unions', () => {
    const input = { code: '001', flag: 'false', data: '{"x":1}', rows: '[1,2]' };
    const result = repairToolInputWithSchema(input, {
      properties: {
        code: { type: ['integer', 'string'] },
        flag: { type: ['string', 'boolean'] },
        data: { type: ['object', 'string'] },
        rows: { type: ['array', 'string'] },
      },
    });
    expect(result).toEqual({ input, repaired: false, fixes: [] });
  });

  it('handles nullable and optional fields without weakening a required property', () => {
    const schema: JsonSchemaLike = {
      required: ['offset'],
      properties: {
        offset: { type: ['integer', 'null'] },
        tag: { type: 'string', nullable: true },
      },
    };
    expect(repairToolInputWithSchema({}, schema).input).toBeUndefined();
    expect(repairToolInputWithSchema({ offset: undefined }, schema).input).toBeUndefined();
    expect(repairToolInputWithSchema({ offset: null }, schema).input).toEqual({ offset: null });
    expect(repairToolInputWithSchema({ offset: '0', tag: null }, schema).input).toEqual({
      offset: 0,
      tag: null,
    });
    expect(repairToolInputWithSchema({}, { required: ['constructor'] }).input).toBeUndefined();
    expect(repairToolInputWithSchema({ input: 'raw' }, { required: ['input'] }).input).toEqual({
      input: 'raw',
    });
  });

  it('checks required fields after unwrapping and decoding nested arrays without filling defaults', () => {
    const schema: JsonSchemaLike = {
      type: 'object',
      required: ['path', 'edits'],
      properties: {
        path: { type: 'string' },
        edits: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['target', 'replacement'],
            properties: {
              target: { type: 'string' },
              replacement: { type: 'string', default: 'default' },
            },
          },
        },
      },
    };
    const before = JSON.stringify(schema);
    for (const args of [{}, { path: 'a', edits: [] }, { path: 'a', edits: '[{"target":"x"}]' }]) {
      expect(
        repairToolInputWithSchema({ arguments: JSON.stringify(args) }, schema).input
      ).toBeUndefined();
    }
    const input = { path: 'a', edits: [{ target: 'x', replacement: '' }] };
    expect(repairToolInputWithSchema({ arguments: input }, schema).input).toEqual(input);
    expect(JSON.stringify(schema)).toBe(before);
  });

  it('validates run_commands item alternatives without guessing or dropping a broken sibling', () => {
    const schema: JsonSchemaLike = {
      properties: {
        commands: {
          type: 'array',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                required: ['command'],
                properties: { command: { type: 'string' } },
              },
            ],
          },
        },
      },
    };
    const input = { commands: ['pwd', { command: 'pwd' }, '{"command":"pwd"}'] };
    expect(repairToolInputWithSchema(input, schema).input).toEqual(input);
    expect(repairToolInputWithSchema({ commands: ['pwd', {}] }, schema).input).toBeUndefined();
  });

  it('respects closed schemas, scalar choices and bounds without discarding open arguments', () => {
    const schema: JsonSchemaLike = {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'status'] },
        title: { type: 'string', minLength: 1, maxLength: 1 },
        wait: { type: 'number', minimum: 1, maximum: 3 },
        tasks: { type: 'array', maxItems: 1 },
      },
    };
    for (const args of [
      { action: 'guess' },
      { extra: 1 },
      { title: '' },
      { title: 'ab' },
      { wait: '0' },
      { wait: 4 },
      { tasks: [1, 2] },
    ]) {
      expect(repairToolInputWithSchema(args, schema).input).toBeUndefined();
    }
    const valid = { action: 'list', title: '🌙', wait: 1, tasks: [false] };
    expect(repairToolInputWithSchema(valid, schema).input).toEqual(valid);
    expect(repairToolInputWithSchema({ extra: 1 }, { type: 'object' }).input).toEqual({ extra: 1 });
  });

  it('recursively coerces nested object properties and array item schemas', () => {
    const res = repairToolInputWithSchema(
      {
        options: { retries: '3', nested: { strict: 'TRUE' } },
        rows: [{ enabled: 'false', weight: '2.5' }],
      },
      {
        type: 'object',
        properties: {
          options: {
            type: 'object',
            properties: {
              retries: { type: 'integer' },
              nested: {
                type: 'object',
                properties: { strict: { type: 'boolean' } },
              },
            },
          },
          rows: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                enabled: { type: 'boolean' },
                weight: { type: 'number' },
              },
            },
          },
        },
      }
    );

    expect(res.input).toEqual({
      options: { retries: 3, nested: { strict: true } },
      rows: [{ enabled: false, weight: 2.5 }],
    });
    expect(res.fixes).toEqual(
      expect.arrayContaining([
        'coerce:options.retries:string->number',
        'coerce:options.nested.strict:string->boolean',
        'coerce:rows[0].enabled:string->boolean',
        'coerce:rows[0].weight:string->number',
      ])
    );
  });

  it('does NOT unwrap a wrapper key when the tool schema itself declares that property', () => {
    const applyPatchSchema: JsonSchemaLike = {
      type: 'object',
      properties: {
        input: { type: 'string' },
      },
    };
    const res = repairToolInputWithSchema({ input: '{"looks":"like json"}' }, applyPatchSchema);
    expect(res.repaired).toBe(false);
    expect(res.input).toEqual({ input: '{"looks":"like json"}' });
  });
});
