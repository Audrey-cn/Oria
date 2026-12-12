import { describe, expect, it } from 'vitest';
import {
  buildOutputPolicyInstruction,
  createStreamingOutputSanitizer,
} from '../../electron/modules/response-policy';

describe('response policy streaming behavior', () => {
  it('emits the first visible text delta instead of holding a long initial buffer', () => {
    const sanitizer = createStreamingOutputSanitizer({ mode: 'chat' });
    const first = sanitizer.pushDelta('A');

    expect(first.text).toBe('A');
    expect(first.held).toBe(false);
  });

  it('cleans acknowledgement bridge punctuation during streaming', () => {
    const sanitizer = createStreamingOutputSanitizer({ mode: 'chat' });

    expect(sanitizer.pushDelta('好的').text).toBe('好的');
    expect(sanitizer.pushDelta('，已完成。').text).toBe('已完成。');
  });

  it('does not force normal chat replies into a strict JSON wrapper', () => {
    const policy = buildOutputPolicyInstruction({ mode: 'chat' });

    expect(policy).not.toContain('strict JSON');
    expect(policy).toContain('Do not force a report template or JSON wrapper');
  });
});
