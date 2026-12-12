import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));

test('锁文件根节点与全部直接依赖声明一致', () => {
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    assert.deepEqual(lock.packages[''][field] ?? {}, manifest[field] ?? {}, field);
  }
});

test('npm 接受直接依赖、override 和锁文件的组合', () => {
  // 使用 npm 自身的校验规则，避免自行实现选择器与 $ 引用语义。
  // dry-run 不修改安装树，offline 保证此检查不依赖网络。
  // 通过 npm run verify:package-lock 运行，使用当前 npm 的 JS 入口兼容 Windows。
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, '请通过 npm run verify:package-lock 运行此检查');
  const result = spawnSync(process.execPath, [npmCli, 'ci', '--dry-run', '--ignore-scripts', '--offline'], {
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test('锁文件中的传递依赖满足调用方的版本范围', () => {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, '请通过 npm run verify:package-lock 运行此检查');
  const result = spawnSync(
    process.execPath,
    [npmCli, 'ls', '--all', '--package-lock-only', '--offline', '--json'],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  assert.equal(result.error, undefined);
  if (result.status !== 0) {
    const { problems } = JSON.parse(result.stdout || '{}');
    assert.fail(problems?.join('\n') || result.stderr || 'npm ls failed');
  }
});
