// Run node docs/demo/ci-retries/log-budget.mjs [python-executable].
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { Tiktoken } from 'js-tiktoken/lite';
import o200kBase from 'js-tiktoken/ranks/o200k_base';

const script = fileURLToPath(new URL('./log_budget.py', import.meta.url));
const output = execFileSync(process.argv[2] || 'python3', ['-B', script], { encoding: 'utf8' });
const tokenizer = new Tiktoken(o200kBase);
const results = JSON.parse(output).map((sample) => {
  const standard = tokenizer.encode(sample.default).length;
  const strict = tokenizer.encode(sample.strict).length;
  return { lines: sample.lines, standard, strict, saved: standard - strict };
});
process.stdout.write(JSON.stringify(results, null, 2) + '\n');
