import { describe, it, expect } from 'vitest';
import {
  translateRunText,
  runStepTitle,
  runStepSummary,
  runBlockTitle,
  runBlockSummary,
} from '../../src/entities/run/lib/runStatusText';
import type { RunStep, RunBlock } from '../../src/entities/run/model/types';

// ── translateRunText() ────────────────────────────────────────────────────────

describe('translateRunText()', () => {
  it('returns Chinese text for zh language', () => {
    expect(translateRunText('model.running', undefined, 'zh')).toBe('正在生成回复');
  });

  it('returns English text for en language', () => {
    expect(translateRunText('model.running', undefined, 'en')).toBe('Generating response');
  });

  it('returns fallback when key is not found', () => {
    expect(translateRunText('nonexistent.key', 'Fallback text', 'zh')).toBe('Fallback text');
  });

  it('returns empty string when key undefined and no fallback', () => {
    expect(translateRunText(undefined, undefined, 'zh')).toBe('');
  });

  it('returns fallback when key undefined', () => {
    expect(translateRunText(undefined, 'Default', 'zh')).toBe('Default');
  });

  it('returns empty string when key not found and no fallback', () => {
    expect(translateRunText('missing.key', undefined, 'en')).toBe('');
  });

  it('handles all tool action keys in zh', () => {
    const keys = [
      'tool.read.running',
      'tool.read.complete',
      'tool.read.error',
      'tool.edit.running',
      'tool.edit.complete',
      'tool.edit.error',
      'tool.command.running',
      'tool.command.complete',
      'tool.command.error',
      'tool.search.running',
      'tool.search.complete',
      'tool.search.error',
    ];
    for (const key of keys) {
      const result = translateRunText(key, undefined, 'zh');
      expect(result).toBeTruthy();
    }
  });

  it('handles all tool action keys in en', () => {
    const keys = [
      'tool.read.running',
      'tool.read.complete',
      'tool.read.error',
      'tool.edit.running',
      'tool.edit.complete',
      'tool.edit.error',
    ];
    for (const key of keys) {
      const result = translateRunText(key, undefined, 'en');
      expect(result).toBeTruthy();
    }
  });
});

// ── runStepTitle() ─────────────────────────────────────────────────────────────

describe('runStepTitle()', () => {
  function makeStep(overrides: Partial<RunStep>): RunStep {
    return {
      id: 'step-1',
      type: 'tool',
      status: 'running',
      title: 'Fallback Title',
      ...overrides,
    };
  }

  it('returns translated title when titleKey matches', () => {
    const step = makeStep({ titleKey: 'tool.read.running' });
    expect(runStepTitle(step, 'zh')).toBe('正在读取文件');
  });

  it('returns fallback title when titleKey is missing', () => {
    const step = makeStep({ titleKey: undefined });
    expect(runStepTitle(step, 'en')).toBe('Fallback Title');
  });

  it('returns fallback title when key not found in dictionary', () => {
    const step = makeStep({ titleKey: 'missing.key' });
    expect(runStepTitle(step, 'zh')).toBe('Fallback Title');
  });
});

// ── runStepSummary() ───────────────────────────────────────────────────────────

describe('runStepSummary()', () => {
  function makeStep(overrides: Partial<RunStep>): RunStep {
    return {
      id: 'step-1',
      type: 'tool',
      status: 'complete',
      title: 'Title',
      summary: 'Fallback Summary',
      ...overrides,
    };
  }

  it('returns translated summary when summaryKey matches', () => {
    const step = makeStep({ summaryKey: 'model.completeSummary' });
    expect(runStepSummary(step, 'en')).toBe(
      'The assistant response has been written to the conversation.'
    );
  });

  it('returns fallback summary when summaryKey is missing', () => {
    const step = makeStep({ summaryKey: undefined });
    expect(runStepSummary(step, 'zh')).toBe('Fallback Summary');
  });
});

// ── runBlockTitle() ────────────────────────────────────────────────────────────

describe('runBlockTitle()', () => {
  function makeBlock(overrides: Partial<RunBlock>): RunBlock {
    return {
      id: 'block-1',
      kind: 'model',
      status: 'running',
      title: 'Block Fallback',
      ...overrides,
    };
  }

  it('returns translated title when titleKey matches', () => {
    const block = makeBlock({ titleKey: 'model.running' });
    expect(runBlockTitle(block, 'zh')).toBe('正在生成回复');
  });

  it('returns fallback title when titleKey is undefined', () => {
    const block = makeBlock({ titleKey: undefined });
    expect(runBlockTitle(block, 'en')).toBe('Block Fallback');
  });
});

// ── runBlockSummary() ──────────────────────────────────────────────────────────

describe('runBlockSummary()', () => {
  function makeBlock(overrides: Partial<RunBlock>): RunBlock {
    return {
      id: 'block-1',
      kind: 'diff',
      status: 'complete',
      title: 'Block',
      summary: 'Diff Summary Fallback',
      ...overrides,
    };
  }

  it('returns translated summary when summaryKey matches', () => {
    const block = makeBlock({ summaryKey: 'diff.cleanSummary' });
    expect(runBlockSummary(block, 'zh')).toBe('任务结束后没有检测到项目文件变化。');
  });

  it('returns English summary when summaryKey matches', () => {
    const block = makeBlock({ summaryKey: 'diff.cleanSummary' });
    expect(runBlockSummary(block, 'en')).toBe('The workspace did not change after this task.');
  });

  it('returns fallback summary when summaryKey is undefined', () => {
    const block = makeBlock({ summaryKey: undefined });
    expect(runBlockSummary(block, 'zh')).toBe('Diff Summary Fallback');
  });
});
