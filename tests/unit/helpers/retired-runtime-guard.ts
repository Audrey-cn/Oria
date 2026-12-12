import * as ts from 'typescript';

export interface RetiredRuntimeFinding {
  file: string;
  reference: string;
  line: number;
  column: number;
}

const RETIRED_STATIC_REFERENCES = [
  'cline-sdk',
  '@cline/core',
  '@cline/shared',
  '@cline/agents',
  '@cline/llms',
  'agent-lifecycle',
  'cline-kernel-adapter',
  'agent-worker',
  'AgentWorker',
  'WorkerTypes',
  'worker-proxy',
] as const;

const RETIRED_IDENTIFIERS = new Set([
  'ClineKernelAdapter',
  'sendMessageViaWorker',
  'WorkerManagerToken',
  'getWorkerManager',
  'workerManager',
  'NEW_CC_AGENT_WORKER',
]);

function unwrapExpression(node: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
}

type ConstBindings = ReadonlyMap<string, ts.Expression>;

const MAX_STATIC_RESOLUTION_DEPTH = 32;

function resolveStaticArray(
  node: ts.Expression,
  bindings: ConstBindings,
  resolving: ReadonlySet<string>,
  depth: number
): ts.ArrayLiteralExpression | undefined {
  if (depth > MAX_STATIC_RESOLUTION_DEPTH) return undefined;
  const expression = unwrapExpression(node);
  if (ts.isArrayLiteralExpression(expression)) return expression;
  if (!ts.isIdentifier(expression) || resolving.has(expression.text)) return undefined;
  const initializer = bindings.get(expression.text);
  if (!initializer) return undefined;
  return resolveStaticArray(
    initializer,
    bindings,
    new Set([...resolving, expression.text]),
    depth + 1
  );
}

function evaluateStaticString(
  node: ts.Expression,
  bindings: ConstBindings,
  resolving: ReadonlySet<string> = new Set(),
  depth = 0
): string | undefined {
  if (depth > MAX_STATIC_RESOLUTION_DEPTH) return undefined;
  const expression = unwrapExpression(node);
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return expression.text;
  }
  if (ts.isIdentifier(expression)) {
    if (resolving.has(expression.text)) return undefined;
    const initializer = bindings.get(expression.text);
    if (!initializer) return undefined;
    return evaluateStaticString(
      initializer,
      bindings,
      new Set([...resolving, expression.text]),
      depth + 1
    );
  }
  if (ts.isTemplateExpression(expression)) {
    let result = expression.head.text;
    for (const span of expression.templateSpans) {
      const value = evaluateStaticString(span.expression, bindings, resolving, depth + 1);
      if (value === undefined) return undefined;
      result += value + span.literal.text;
    }
    return result;
  }
  if (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = evaluateStaticString(expression.left, bindings, resolving, depth + 1);
    const right = evaluateStaticString(expression.right, bindings, resolving, depth + 1);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (
    ts.isCallExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.name.text === 'join'
  ) {
    const array = resolveStaticArray(
      expression.expression.expression,
      bindings,
      resolving,
      depth + 1
    );
    if (!array) return undefined;
    const delimiter = expression.arguments[0]
      ? evaluateStaticString(expression.arguments[0], bindings, resolving, depth + 1)
      : ',';
    if (delimiter === undefined) return undefined;
    const parts = array.elements.map((element) =>
      ts.isSpreadElement(element)
        ? undefined
        : evaluateStaticString(element as ts.Expression, bindings, resolving, depth + 1)
    );
    return parts.some((part) => part === undefined)
      ? undefined
      : (parts as string[]).join(delimiter);
  }
  return undefined;
}

function containingFunction(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  let current = node.parent;
  while (current) {
    if (ts.isFunctionLike(current)) return current;
    current = current.parent;
  }
  return undefined;
}

function isMigrationCandidate(file: string, node: ts.Node, reference: string): boolean {
  if (
    reference !== 'cline-sdk' ||
    !file.replaceAll('\\', '/').endsWith('electron/services/message-normalization.ts') ||
    !ts.isStringLiteral(node)
  ) {
    return false;
  }
  const comparison = node.parent;
  if (
    !ts.isBinaryExpression(comparison) ||
    comparison.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    comparison.right !== node ||
    !ts.isPropertyAccessExpression(comparison.left) ||
    !ts.isIdentifier(comparison.left.expression) ||
    comparison.left.expression.text !== 'row' ||
    comparison.left.name.text !== 'source'
  ) {
    return false;
  }
  const fn = containingFunction(node);
  return Boolean(
    fn &&
    'name' in fn &&
    fn.name &&
    ts.isIdentifier(fn.name) &&
    fn.name.text === 'normalizeLegacyMessageSource'
  );
}

function collectReadonlyConstBindings(sourceFile: ts.SourceFile): ConstBindings {
  const candidates = new Map<string, ts.Expression>();
  const ambiguous = new Set<string>();
  const reassigned = new Set<string>();

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      if (candidates.has(node.name.text)) ambiguous.add(node.name.text);
      else candidates.set(node.name.text, node.initializer);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isIdentifier(node.left)
    ) {
      reassigned.add(node.left.text);
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken) &&
      ts.isIdentifier(node.operand)
    ) {
      reassigned.add(node.operand.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  for (const name of [...ambiguous, ...reassigned]) candidates.delete(name);
  return candidates;
}

export function findRetiredRuntimeReferences(
  file: string,
  sourceText: string
): RetiredRuntimeFinding[] {
  const sourceFile = ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const bindings = collectReadonlyConstBindings(sourceFile);
  const findings: RetiredRuntimeFinding[] = [];
  const seen = new Set<string>();
  const migrationCandidateKeys: string[] = [];

  const record = (node: ts.Node, reference: string) => {
    const position = node.getStart(sourceFile);
    const key = `${position}:${reference}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (isMigrationCandidate(file, node, reference)) migrationCandidateKeys.push(key);
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(position);
    findings.push({ file, reference, line: line + 1, column: character + 1 });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && RETIRED_IDENTIFIERS.has(node.text)) {
      record(node, node.text);
    }
    const isConstDeclarationName =
      ts.isIdentifier(node) && ts.isVariableDeclaration(node.parent) && node.parent.name === node;
    if (ts.isExpression(node) && !isConstDeclarationName) {
      const value = evaluateStaticString(node, bindings);
      if (value !== undefined) {
        for (const reference of RETIRED_STATIC_REFERENCES) {
          if (value.includes(reference)) record(node, reference);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  const allowedMigrationKey = migrationCandidateKeys[0];
  return findings
    .filter((finding) => {
      if (!allowedMigrationKey || finding.reference !== 'cline-sdk') return true;
      const position = sourceFile.getPositionOfLineAndCharacter(
        finding.line - 1,
        finding.column - 1
      );
      return `${position}:${finding.reference}` !== allowedMigrationKey;
    })
    .sort((left, right) => left.line - right.line || left.column - right.column);
}
