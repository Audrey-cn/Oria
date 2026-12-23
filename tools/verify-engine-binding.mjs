// Inspect the runtime comparison itself. A sidecar generated after compilation
// or an unrelated copy of the expected hash cannot prove the pairing.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractFile, listPackage } from '@electron/asar';
import ts from 'typescript';

function methodReceiver(call, name) {
  return ts.isCallExpression(call) &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === name
    ? call.expression.expression
    : undefined;
}

function manifestPin(statement) {
  const branch = statement.thenStatement;
  const failure = ts.isBlock(branch) ? branch.statements[0] : branch;
  if (
    !failure ||
    !ts.isThrowStatement(failure) ||
    !ts.isCallExpression(failure.expression) ||
    failure.expression.arguments[0]?.text !== 'engine-manifest.json'
  )
    return;
  const guard = statement.expression;
  if (
    !ts.isBinaryExpression(guard) ||
    guard.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken
  )
    return;
  const comparison = ts.skipParentheses(guard.right);
  if (
    !ts.isBinaryExpression(comparison) ||
    comparison.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    !ts.isStringLiteral(comparison.right)
  )
    return;
  const digest = comparison.left;
  const update = methodReceiver(digest, 'digest');
  const hash = update && methodReceiver(update, 'update');
  if (
    hash &&
    ts.isCallExpression(hash) &&
    hash.arguments[0]?.text === 'sha256' &&
    digest.arguments[0]?.text === 'hex'
  )
    return comparison.right.text;
}

export function verifyPins(sources, manifest) {
  const digest = createHash('sha256').update(manifest).digest('hex');
  const pins = [];
  for (const source of sources) {
    if (!source.includes('engine-manifest.json')) continue;
    const file = ts.createSourceFile('main.js', source, ts.ScriptTarget.Latest);
    if (file.parseDiagnostics.length)
      throw new Error('Cannot parse compiled desktop manifest guard');
    function visit(node) {
      if (ts.isIfStatement(node)) {
        const pin = manifestPin(node);
        if (pin !== undefined) pins.push(pin);
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  if (pins.length !== 1 || pins[0] !== digest)
    throw new Error(
      'Expected one matching desktop manifest guard. Rebuild after updating the engine manifest.'
    );
  return digest;
}

export async function checkOutput(root) {
  const main = join(root, 'out', 'main');
  const names = (await readdir(main, { recursive: true })).filter((f) => /\.[cm]?js$/u.test(f));
  return verifyPins(
    await Promise.all(names.map((f) => readFile(join(main, f), 'utf8'))),
    await readFile(join(root, 'runtime', 'engine-manifest.json'))
  );
}

export function checkAsar(resources, manifest) {
  const archive = join(resources, 'app.asar');
  const entries = listPackage(archive).filter((f) =>
    /^[\\/]out[\\/]main[\\/].*\.[cm]?js$/u.test(f)
  );
  return verifyPins(
    entries.map((f) => extractFile(archive, f.slice(1)).toString('utf8')),
    manifest
  );
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  console.log('Desktop manifest verified', await checkOutput(process.cwd()));
