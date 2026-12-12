import { describe, expect, it, vi } from 'vitest';
import { parseDreamSparkResponse } from '../../electron/modules/memory/dream';
import { loggerService } from '../../electron/modules/logger/service';

const spark = {
  id: 'spark-one',
  title: 'Review the notes',
  insight: 'The projects share a deadline.',
  actionPrompt: 'Compare the schedules.',
};
const next = { ...spark, id: 'spark-two' };

describe('parseDreamSparkResponse', () => {
  it('never salvages a plausible draft from hidden reasoning, including an open-ended thought', () => {
    const hidden = JSON.stringify([spark]);
    expect(parseDreamSparkResponse('<think>' + hidden)).toEqual([]);
    expect(parseDreamSparkResponse(hidden + '</THINKING>\n[]')).toEqual([]);
    expect(
      parseDreamSparkResponse('<thought>' + hidden + '</thought>\n' + JSON.stringify([next]))
    ).toEqual([next]);
  });

  it('parses a strict JSON array', () => {
    expect(parseDreamSparkResponse(JSON.stringify([spark, next]))).toEqual([spark, next]);
  });

  it('still accepts a list of ideas inside an object wrapper', () => {
    const idea = { ...spark, evidence: ['launch deadline', 'review schedule'] };
    expect(parseDreamSparkResponse(JSON.stringify({ sparks: [idea] }))).toEqual([idea]);
  });

  it.each([
    ['bare', '', ''],
    ['fenced', '```json\n', '\n```'],
    ['with prose', 'One idea:\n', '\nDone.'],
    ['fenced with prose', 'One idea:\n```json\n', '\n```\nDone.'],
  ])('keeps evidence inside a single %s idea object', (_, prefix, suffix) => {
    const idea = { ...spark, evidence: ['launch deadline', 'review schedule'] };
    expect(parseDreamSparkResponse(prefix + JSON.stringify(idea) + suffix)).toEqual([idea]);
  });

  it('repairs a bare idea without treating its evidence as the response array', () => {
    const idea = { ...spark, evidence: ['launch deadline', 'review schedule'] };
    const response = JSON.stringify(idea).replace(']}', ',],}');
    expect(parseDreamSparkResponse(response)).toEqual([idea]);
  });

  it('does not count an empty evidence array as intentional abstention', () => {
    const log = vi.spyOn(loggerService, 'log').mockImplementation(() => {});
    try {
      expect(parseDreamSparkResponse(JSON.stringify({ ...spark, evidence: [] }))).toEqual([]);
      expect(log).toHaveBeenCalledWith('warn', expect.any(String), 'memory');
    } finally {
      log.mockRestore();
    }
  });

  it('finds fenced JSON surrounded by prose', () => {
    expect(
      parseDreamSparkResponse(
        'Here are the sparks:\n```json\n' + JSON.stringify([spark]) + '\n```\nThat is all.'
      )
    ).toEqual([spark]);
  });

  it('repairs trailing commas and raw control characters while preserving string content', () => {
    const insight = 'Compare {notes,} and [dates,].\nThen check "the plan".';
    const object = JSON.stringify({ ...spark, insight }).replace('\\n', '\n');
    expect(parseDreamSparkResponse(`[${object.slice(0, -1)},},]`)).toEqual([{ ...spark, insight }]);
  });

  it('salvages sparks on either side of malformed JSON', () => {
    const first = { ...spark, insight: 'Review {"notes"} before continuing.' };
    const response = `[${JSON.stringify(first)}, {"title": nope}, ${JSON.stringify(next)}]`;
    expect(parseDreamSparkResponse(response)).toEqual([first, next]);
  });

  it('salvages sparks after an unterminated string', () => {
    const response = `[{"title": "unfinished}, ${JSON.stringify(next)}]`;
    expect(parseDreamSparkResponse(response)).toEqual([next]);
  });

  it('validates each array item independently', () => {
    expect(parseDreamSparkResponse(JSON.stringify([spark, { ...next, title: '' }]))).toEqual([
      spark,
    ]);
  });

  it('warns and returns an empty array for garbage', () => {
    const log = vi.spyOn(loggerService, 'log').mockImplementation(() => {});
    try {
      expect(parseDreamSparkResponse('No JSON here')).toEqual([]);
      expect(log).toHaveBeenCalledWith('warn', expect.any(String), 'memory');
    } finally {
      log.mockRestore();
    }
  });

  it('accepts an intentionally empty array without warning', () => {
    const log = vi.spyOn(loggerService, 'log').mockImplementation(() => {});
    try {
      expect(parseDreamSparkResponse('[]')).toEqual([]);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
