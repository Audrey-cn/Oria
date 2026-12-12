import { describe, expect, it } from 'vitest';
import {
  sanitizeAssistantText,
  StreamingOutputSanitizer,
  createStreamingOutputSanitizer,
} from '../../electron/modules/response-policy/sanitizer';

// ── sanitizeAssistantText ──────────────────────────────────────────────

describe('sanitizeAssistantText', () => {
  describe('emoji stripping', () => {
    it('strips emoji outside fences', () => {
      const result = sanitizeAssistantText('Hello 🌍 World');
      expect(result.text).toBe('Hello  World');
      expect(result.reasons).toContain('emoji');
      expect(result.changed).toBe(true);
    });

    it('preserves emoji inside fences', () => {
      const input = 'text\n```python\nprint("hi 🌍")\n```\nmore';
      const result = sanitizeAssistantText(input);
      expect(result.text).toContain('🌍');
    });

    it('returns unchanged when no emoji', () => {
      const result = sanitizeAssistantText('Plain text');
      expect(result.changed).toBe(false);
      expect(result.reasons).not.toContain('emoji');
    });
  });

  describe('leading filler stripping', () => {
    it('strips Chinese leading filler', () => {
      const result = sanitizeAssistantText('好的，我来帮你分析一下\nactual content');
      expect(result.text.trim()).toBe('actual content');
      expect(result.reasons).toContain('leading-filler');
    });

    it('strips English leading filler', () => {
      const result = sanitizeAssistantText('Sure, let me help you analyze this.\nactual content');
      expect(result.text.trim()).toBe('actual content');
      expect(result.reasons).toContain('leading-filler');
    });

    it('strips short Chinese ack', () => {
      const result = sanitizeAssistantText('没问题，我来处理\nreal content');
      expect(result.text.trim()).toBe('real content');
    });

    it('does not strip in streaming mode', () => {
      const result = sanitizeAssistantText('好的，我来帮你分析\ncontent', {
        streaming: true,
      });
      expect(result.text).toContain('好的');
    });
  });

  describe('generic heading stripping', () => {
    it('strips Chinese generic heading', () => {
      const result = sanitizeAssistantText('## 详细分析\nactual content');
      expect(result.text.trim()).toBe('actual content');
      expect(result.reasons).toContain('generic-heading');
    });

    it('strips English summary heading', () => {
      const result = sanitizeAssistantText('# Summary\nactual content');
      expect(result.text.trim()).toBe('actual content');
    });

    it('strips "以下是" prefix', () => {
      const result = sanitizeAssistantText('以下是详细报告：content here');
      expect(result.text).toBe('content here');
    });
  });

  describe('trailing signoff stripping', () => {
    it('strips Chinese signoff', () => {
      const result = sanitizeAssistantText('actual content\n希望这对你有帮助');
      expect(result.text.trim()).toBe('actual content');
      expect(result.reasons).toContain('trailing-signoff');
    });

    it('strips English signoff', () => {
      const result = sanitizeAssistantText('actual content\nHope this helps.');
      expect(result.text.trim()).toBe('actual content');
    });

    it('strips "Let me know" signoff', () => {
      const result = sanitizeAssistantText('content\nLet me know if you need anything else.');
      expect(result.text.trim()).toBe('content');
    });
  });

  describe('whitespace normalization', () => {
    it('collapses excessive newlines', () => {
      const result = sanitizeAssistantText('a\n\n\n\n\n\nb');
      expect(result.text).toBe('a\n\n\nb');
      expect(result.reasons).toContain('whitespace');
    });

    it('strips trailing whitespace on lines', () => {
      const result = sanitizeAssistantText('line1   \nline2');
      expect(result.text).toBe('line1\nline2');
    });

    it('trims the result', () => {
      const result = sanitizeAssistantText('  content  ');
      expect(result.text).toBe('content');
    });
  });

  describe('combined pipeline', () => {
    it('applies all transformations in non-streaming mode', () => {
      const input = '好的，我来帮你分析\n## 详细分析\nactual content 🎉\n\n\n\nHope this helps.';
      const result = sanitizeAssistantText(input);
      expect(result.text).toContain('actual content');
      expect(result.text).not.toContain('🎉');
      expect(result.text).not.toContain('Hope this helps');
      expect(result.changed).toBe(true);
      expect(result.reasons.length).toBeGreaterThan(0);
    });

    it('handles null/undefined input gracefully', () => {
      const result = sanitizeAssistantText(null as unknown as string);
      expect(result.text).toBe('');
      expect(result.originalLength).toBe(0);
    });

    it('reports correct lengths', () => {
      const result = sanitizeAssistantText('Hello 🌍');
      expect(result.originalLength).toBe(8); // "Hello 🌍" — emoji is 2 code points
      expect(result.sanitizedLength).toBeLessThan(result.originalLength);
    });
  });
});

// ── StreamingOutputSanitizer ──────────────────────────────────────────

describe('StreamingOutputSanitizer', () => {
  it('holds buffer while raw is empty/whitespace', () => {
    const s = new StreamingOutputSanitizer();
    const chunk = s.pushDelta('  ');
    expect(chunk.held).toBe(true);
    expect(chunk.text).toBe('');
  });

  it('emits visible text once content arrives', () => {
    const s = new StreamingOutputSanitizer();
    s.pushDelta('  ');
    const chunk = s.pushDelta('Hello');
    expect(chunk.held).toBe(false);
    expect(chunk.text).toContain('Hello');
  });

  it('strips bridge punctuation after Chinese ack in stream', () => {
    const s = new StreamingOutputSanitizer();
    s.pushDelta('好的');
    const chunk = s.pushDelta('，已完成。');
    expect(chunk.text).toBe('已完成。');
  });

  it('accumulates text across multiple deltas', () => {
    const s = new StreamingOutputSanitizer();
    s.pushDelta('Hello ');
    const chunk = s.pushDelta('World');
    expect(chunk.accumulated).toContain('Hello');
    expect(chunk.accumulated).toContain('World');
  });

  it('setFull replaces raw and returns chunk', () => {
    const s = new StreamingOutputSanitizer();
    s.pushDelta('old');
    const chunk = s.setFull('new content');
    expect(chunk.accumulated).toContain('new content');
  });

  it('finish returns full sanitized result', () => {
    const s = new StreamingOutputSanitizer();
    s.pushDelta('Hello 🌍');
    const result = s.finish();
    expect(result.text).not.toContain('🌍');
    expect(result.changed).toBe(true);
  });

  it('finish with override value', () => {
    const s = new StreamingOutputSanitizer();
    const result = s.finish('Override 🎉 text');
    expect(result.text).not.toContain('🎉');
    expect(result.text).toContain('Override');
  });
});

// ── createStreamingOutputSanitizer factory ─────────────────────────────

describe('createStreamingOutputSanitizer', () => {
  it('returns a StreamingOutputSanitizer instance', () => {
    const s = createStreamingOutputSanitizer();
    expect(s).toBeInstanceOf(StreamingOutputSanitizer);
  });

  it('accepts options', () => {
    const s = createStreamingOutputSanitizer({ streaming: true });
    const chunk = s.pushDelta('test');
    expect(chunk).toBeDefined();
  });
});
