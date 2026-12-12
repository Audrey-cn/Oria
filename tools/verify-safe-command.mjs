#!/usr/bin/env node
import { validateSafeCommand, parseCommandLine } from '../dist/electron/shared/safe-command.js';

function test(name, fn) {
  try {
    fn();
    console.log(`✅ ${name}`);
  } catch (error) {
    console.error(`❌ ${name}:`, error.message);
    process.exitCode = 1;
  }
}

console.log('Testing safe-command structural adapter...\n');

test('git commit with a quoted message parses correctly', () => {
  const validation = validateSafeCommand('git commit -m "hello world"');
  if (!validation.valid) throw new Error('Expected structurally valid command');
  const parsed = parseCommandLine(validation.sanitized);
  if (!parsed.ok) throw new Error('Expected parsed command');
  if (parsed.command !== 'git') throw new Error('Expected command git');
  if (parsed.args.join('|') !== 'commit|-m|hello world') throw new Error('Unexpected args');
});

for (const command of [
  'echo hi; whoami',
  'echo hi && whoami',
  'echo %PATH%',
  'echo hello > file.txt',
  'cat < file.txt',
  'ls | grep test',
  'echo $(date)',
  'sudo launchctl list',
]) {
  test(`permission policy, not safe-command, owns: ${command}`, () => {
    if (!validateSafeCommand(command).valid) {
      throw new Error('Structural adapter duplicated a permission denial');
    }
  });
}

test('empty commands are rejected structurally', () => {
  if (validateSafeCommand('   ').valid) throw new Error('Expected invalid empty command');
});

test('oversized commands are rejected structurally', () => {
  if (validateSafeCommand('x'.repeat(10_001)).valid) {
    throw new Error('Expected invalid oversized command');
  }
});

test('unclosed quotes are reported by direct-exec parsing', () => {
  if (parseCommandLine('echo "hello world').ok) throw new Error('Expected parse failure');
});

console.log('\nAll tests completed!');
