#!/usr/bin/env node
import {
  buildOutputPolicyInstruction,
  createStreamingOutputSanitizer,
  normalizeStructuredAssistantText,
  parseStructuredAssistantOutput,
  sanitizeAssistantText,
} from '../dist/electron/modules/response-policy/index.js';

function test(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

function expectEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}. Expected "${expected}", got "${actual}"`);
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

console.log('Testing provider-agnostic response policy...\n');

test('policy instruction is provider agnostic', () => {
  const instruction = buildOutputPolicyInstruction({
    providerId: 'any-openai-compatible-provider',
    modelId: 'local-model',
  });
  expect(instruction.includes('every configured LLM provider'), 'Expected generic provider scope');
  expect(!/deepseek/i.test(instruction), 'Policy instruction must not target DeepSeek');
});

test('Chinese leading filler and emoji are removed', () => {
  const noisy = `好的，我来帮你分析一下 ${String.fromCodePoint(0x1f60a)}\n已修复输出契约。`;
  const result = sanitizeAssistantText(noisy);
  expectEqual(result.text, '已修复输出契约。', 'Expected concise sanitized text');
  expect(result.reasons.includes('leading-filler'), 'Expected leading-filler reason');
  expect(result.reasons.includes('emoji'), 'Expected emoji reason');
});

test('English leading filler and signoff are removed', () => {
  const noisy = 'Sure! I will help.\nFixed the failing hook.\n\nHope this helps.';
  const result = sanitizeAssistantText(noisy);
  expectEqual(result.text, 'Fixed the failing hook.', 'Expected English filler cleanup');
});

test('short meaningful answers are not erased as filler', () => {
  const ok = sanitizeAssistantText('OK');
  expectEqual(ok.text, 'OK', 'Expected exact short answer to survive cleanup');
  const sure = sanitizeAssistantText('Sure.');
  expectEqual(sure.text, 'Sure.', 'Expected standalone acknowledgement to survive cleanup');
});

test('generic report heading is removed', () => {
  const result = sanitizeAssistantText('## Summary\n\nCompleted the migration.');
  expectEqual(result.text, 'Completed the migration.', 'Expected heading cleanup');
});

test('code fences are preserved while surrounding prose is cleaned', () => {
  const code = '```ts\nconst label = "Sure!"; // keep text in code\n```';
  const noisy = `当然可以！\n${code}\n\n如果你还有问题请告诉我`;
  const result = sanitizeAssistantText(noisy);
  expect(result.text.includes(code), 'Expected code fence to remain unchanged');
  expect(!result.text.includes('当然可以'), 'Expected prose filler to be removed');
});

test('streaming sanitizer emits initial visible text immediately', () => {
  const sanitizer = createStreamingOutputSanitizer();
  const first = sanitizer.pushDelta('好的');
  expectEqual(first.text, '好的', 'Expected initial visible text to stream immediately');
  expect(!first.held, 'Expected initial visible text not to be held');
  const second = sanitizer.pushDelta('，已完成。');
  expectEqual(second.text, '已完成。', 'Expected follow-up stream delta to reflect cleanup');
});

test('streaming sanitizer emits normal code fence immediately', () => {
  const sanitizer = createStreamingOutputSanitizer();
  const chunk = sanitizer.pushDelta('```ts\n');
  expectEqual(chunk.text, '```ts', 'Expected code fence to stream immediately after trimming');
});

test('structured plan JSON is parsed and rendered', () => {
  const raw = JSON.stringify({
    kind: 'plan',
    summary: 'Implementation plan',
    steps: [
      { description: 'Inspect the current output path' },
      { description: 'Add the generic response policy' },
      { description: 'Run verification' },
    ],
  });
  const parsed = parseStructuredAssistantOutput(raw);
  expect(parsed?.kind === 'plan', 'Expected plan contract');
  const normalized = normalizeStructuredAssistantText(raw);
  expect(normalized.changed, 'Expected structured output to normalize');
  expect(
    normalized.text.includes('1. Inspect the current output path'),
    'Expected numbered plan text'
  );
});

test('structured final JSON is rendered into concise text', () => {
  const normalized = normalizeStructuredAssistantText(
    JSON.stringify({
      kind: 'final',
      summary: 'Implemented the generic LLM output contract.',
      changedFiles: ['agent-bridge/service.ts'],
      warnings: ['Electron E2E still needs manual verification'],
    })
  );
  expect(normalized.changed, 'Expected final contract to normalize');
  expect(
    normalized.text.includes('Implemented the generic LLM output contract.'),
    'Expected summary text'
  );
  expect(
    normalized.text.includes('Changed files: agent-bridge/service.ts'),
    'Expected changed files text'
  );
});

console.log('\nResponse policy tests completed.');
