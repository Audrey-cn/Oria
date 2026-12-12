import { describe, expect, it } from 'vitest';
import {
  parseStructuredAssistantOutput,
  renderStructuredAssistantOutput,
  normalizeStructuredAssistantText,
} from '../../electron/modules/response-policy/structuredOutput';

// ── parseStructuredAssistantOutput ─────────────────────────────────────

describe('parseStructuredAssistantOutput', () => {
  describe('plan kind', () => {
    it('parses a valid plan with string steps', () => {
      const input = JSON.stringify({
        kind: 'plan',
        summary: 'Build a feature',
        steps: ['Step one is long enough', 'Step two is also long'],
      });
      const result = parseStructuredAssistantOutput(input);
      expect(result).toBeDefined();
      expect(result!.kind).toBe('plan');
      if (result!.kind === 'plan') {
        expect(result!.summary).toBe('Build a feature');
        expect(result!.steps).toHaveLength(2);
        expect(result!.steps[0].description).toBe('Step one is long enough');
      }
    });

    it('parses plan with object steps', () => {
      const input = JSON.stringify({
        kind: 'plan',
        steps: [
          { description: 'First step is detailed' },
          { description: 'Second step is detailed' },
        ],
      });
      const result = parseStructuredAssistantOutput(input);
      expect(result).toBeDefined();
      expect(result!.kind).toBe('plan');
    });

    it('filters steps shorter than 4 chars', () => {
      const input = JSON.stringify({
        kind: 'plan',
        steps: ['ab', 'A long enough step', 'Another long step'],
      });
      const result = parseStructuredAssistantOutput(input);
      expect(result).toBeDefined();
      if (result!.kind === 'plan') {
        expect(result!.steps).toHaveLength(2);
      }
    });

    it('limits to 8 steps', () => {
      const steps = Array.from({ length: 10 }, (_, i) => `Step ${i + 1} is detailed enough`);
      const input = JSON.stringify({ kind: 'plan', steps });
      const result = parseStructuredAssistantOutput(input);
      if (result!.kind === 'plan') {
        expect(result!.steps.length).toBeLessThanOrEqual(8);
      }
    });

    it('returns undefined if fewer than 2 valid steps', () => {
      const input = JSON.stringify({
        kind: 'plan',
        steps: ['Only one long enough step'],
      });
      expect(parseStructuredAssistantOutput(input)).toBeUndefined();
    });
  });

  describe('final kind', () => {
    it('parses a valid final output', () => {
      const input = JSON.stringify({
        kind: 'final',
        summary: 'Done!',
        changedFiles: ['a.ts', 'b.ts'],
        warnings: ['Watch out'],
        nextSteps: ['Run tests'],
      });
      const result = parseStructuredAssistantOutput(input);
      expect(result).toBeDefined();
      expect(result!.kind).toBe('final');
      if (result!.kind === 'final') {
        expect(result!.summary).toBe('Done!');
        expect(result!.changedFiles).toEqual(['a.ts', 'b.ts']);
        expect(result!.warnings).toEqual(['Watch out']);
        expect(result!.nextSteps).toEqual(['Run tests']);
      }
    });

    it('returns undefined if summary is missing', () => {
      const input = JSON.stringify({ kind: 'final' });
      expect(parseStructuredAssistantOutput(input)).toBeUndefined();
    });

    it('returns undefined if summary is empty string', () => {
      const input = JSON.stringify({ kind: 'final', summary: '  ' });
      expect(parseStructuredAssistantOutput(input)).toBeUndefined();
    });
  });

  describe('error kind', () => {
    it('parses a valid error output', () => {
      const input = JSON.stringify({
        kind: 'error',
        rootCause: 'Something broke',
        resolution: 'Fix it',
        warnings: ['Be careful'],
      });
      const result = parseStructuredAssistantOutput(input);
      expect(result).toBeDefined();
      expect(result!.kind).toBe('error');
      if (result!.kind === 'error') {
        expect(result!.rootCause).toBe('Something broke');
        expect(result!.resolution).toBe('Fix it');
      }
    });

    it('returns undefined if rootCause is missing', () => {
      const input = JSON.stringify({ kind: 'error' });
      expect(parseStructuredAssistantOutput(input)).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it('handles JSON in code fence', () => {
      const input = '```json\n{"kind":"final","summary":"Done"}\n```';
      const result = parseStructuredAssistantOutput(input);
      expect(result).toBeDefined();
      expect(result!.kind).toBe('final');
    });

    it('handles JSON in plain code fence', () => {
      const input = '```\n{"kind":"final","summary":"Done"}\n```';
      const result = parseStructuredAssistantOutput(input);
      expect(result).toBeDefined();
    });

    it('returns undefined for non-JSON text', () => {
      expect(parseStructuredAssistantOutput('just plain text')).toBeUndefined();
    });

    it('returns undefined for invalid JSON', () => {
      expect(parseStructuredAssistantOutput('{broken json')).toBeUndefined();
    });

    it('returns undefined for JSON array', () => {
      expect(parseStructuredAssistantOutput('[1,2,3]')).toBeUndefined();
    });

    it('returns undefined for unknown kind', () => {
      const input = JSON.stringify({ kind: 'unknown', data: 'test' });
      expect(parseStructuredAssistantOutput(input)).toBeUndefined();
    });

    it('returns undefined for JSON that does not start/end with braces', () => {
      expect(parseStructuredAssistantOutput('  "hello"  ')).toBeUndefined();
    });
  });
});

// ── renderStructuredAssistantOutput ────────────────────────────────────

describe('renderStructuredAssistantOutput', () => {
  it('renders plan with summary and steps', () => {
    const output = {
      kind: 'plan' as const,
      summary: 'My plan',
      steps: [{ description: 'First step' }, { description: 'Second step' }],
    };
    const result = renderStructuredAssistantOutput(output);
    expect(result).toContain('My plan');
    expect(result).toContain('1. First step');
    expect(result).toContain('2. Second step');
  });

  it('renders plan without summary', () => {
    const output = {
      kind: 'plan' as const,
      steps: [{ description: 'Only step' }],
    };
    const result = renderStructuredAssistantOutput(output);
    expect(result).toContain('1. Only step');
  });

  it('renders final with all fields', () => {
    const output = {
      kind: 'final' as const,
      summary: 'All done',
      changedFiles: ['a.ts', 'b.ts'],
      warnings: ['Watch this'],
      nextSteps: ['Test it'],
    };
    const result = renderStructuredAssistantOutput(output);
    expect(result).toContain('All done');
    expect(result).toContain('Changed files: a.ts, b.ts');
    expect(result).toContain('Warnings: Watch this');
    expect(result).toContain('Next: Test it');
  });

  it('renders final with minimal fields', () => {
    const output = {
      kind: 'final' as const,
      summary: 'Just summary',
    };
    const result = renderStructuredAssistantOutput(output);
    expect(result).toBe('Just summary');
  });

  it('renders error with all fields', () => {
    const output = {
      kind: 'error' as const,
      rootCause: 'Broken pipe',
      resolution: 'Reconnect',
      warnings: ['Data loss possible'],
    };
    const result = renderStructuredAssistantOutput(output);
    expect(result).toContain('Root cause: Broken pipe');
    expect(result).toContain('Resolution: Reconnect');
    expect(result).toContain('Warnings: Data loss possible');
  });

  it('renders error with minimal fields', () => {
    const output = {
      kind: 'error' as const,
      rootCause: 'Unknown',
    };
    const result = renderStructuredAssistantOutput(output);
    expect(result).toBe('Root cause: Unknown');
  });
});

// ── normalizeStructuredAssistantText ───────────────────────────────────

describe('normalizeStructuredAssistantText', () => {
  it('normalizes valid JSON to rendered text', () => {
    const input = JSON.stringify({
      kind: 'final',
      summary: 'Completed successfully',
    });
    const result = normalizeStructuredAssistantText(input);
    expect(result.changed).toBe(true);
    expect(result.kind).toBe('final');
    expect(result.text).toContain('Completed successfully');
  });

  it('returns unchanged for non-structured text', () => {
    const result = normalizeStructuredAssistantText('Just regular text');
    expect(result.changed).toBe(false);
    expect(result.kind).toBeUndefined();
    expect(result.text).toBe('Just regular text');
  });

  it('returns unchanged for invalid JSON', () => {
    const result = normalizeStructuredAssistantText('{not valid');
    expect(result.changed).toBe(false);
  });
});
