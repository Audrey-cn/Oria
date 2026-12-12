import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = process.cwd();
const srcRoot = path.join(root, 'src');
const electronRoot = path.join(root, 'electron');
const baselinePath = path.join(root, 'tools/check-boundaries-baseline.json');
const managedLayers = new Set(['entities', 'features', 'widgets', 'shared', 'modules']);
const layerRank = new Map([
  ['shared', 0],
  ['entities', 1],
  ['features', 2],
  ['widgets', 3],
  ['modules', 4],
]);
const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const retiredRuntimePackages = ['@cline/core', '@cline/shared', '@cline/agents', '@cline/llms'];
const retiredRuntimeSourceRoots = ['electron', 'src', 'packages'];
const retiredElectronModuleRoots = ['electron/modules/plugin-marketplace'];
// Historical documentation and migration-only fixtures are intentionally outside the active
// production scan. Keep these exclusions explicit if the scan roots are widened later.
const retiredRuntimeExcludedPrefixes = ['docs/', 'references/', 'tests/fixtures/migrations/'];

const violations = [];
const rendererFindings = [];
const electronGraph = new Map();

function toRelative(filePath) {
  return path.relative(root, filePath).replace(/\\/g, '/');
}

function isSourceFile(fileName) {
  return sourceExtensions.includes(path.extname(fileName));
}

function walk(dir, visitFile) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
        walk(fullPath, visitFile);
      }
    } else if (isSourceFile(entry.name)) {
      visitFile(fullPath);
    }
  }
}

function moduleFor(filePath) {
  const rel = path.relative(srcRoot, filePath).replace(/\\/g, '/');
  const parts = rel.split('/');
  const layer = parts[0];
  if (!managedLayers.has(layer)) return null;
  const slice = parts[1];
  if (!slice) return null;
  return {
    layer,
    slice,
    full: rel,
  };
}

function scriptKindFor(filePath) {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function importDeclarationHasRuntimeValue(node) {
  if (!node.importClause) return true;
  if (node.importClause.isTypeOnly) return false;
  if (node.importClause.name) return true;
  const bindings = node.importClause.namedBindings;
  if (!bindings || ts.isNamespaceImport(bindings)) return true;
  return bindings.elements.some((element) => !element.isTypeOnly);
}

function exportDeclarationHasRuntimeValue(node) {
  if (node.isTypeOnly) return false;
  if (!node.exportClause || !ts.isNamedExports(node.exportClause)) return true;
  return node.exportClause.elements.some((element) => !element.isTypeOnly);
}

function collectModuleReferences(filePath, content) {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filePath)
  );
  const bindings = collectConstBindings(sourceFile);
  const references = [];

  const addReference = (node, specifier, runtime = true) => {
    if (!specifier) return;
    references.push({
      specifier,
      runtime,
      line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
    });
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      addReference(node, node.moduleSpecifier.text, importDeclarationHasRuntimeValue(node));
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      addReference(node, node.moduleSpecifier.text, exportDeclarationHasRuntimeValue(node));
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression
    ) {
      addReference(
        node,
        evaluateStaticString(node.moduleReference.expression, bindings),
        !node.isTypeOnly
      );
    } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (isDynamicImport || isRequire) {
        addReference(node, evaluateStaticString(node.arguments[0], bindings));
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return references;
}

function sourceFileCandidates(basePath) {
  const candidates = [basePath];
  const extension = path.extname(basePath);
  if (sourceExtensions.includes(extension)) {
    const withoutExtension = basePath.slice(0, -extension.length);
    for (const sourceExtension of sourceExtensions) {
      candidates.push(`${withoutExtension}${sourceExtension}`);
    }
  } else {
    for (const sourceExtension of sourceExtensions) {
      candidates.push(`${basePath}${sourceExtension}`);
    }
  }
  for (const sourceExtension of sourceExtensions) {
    candidates.push(path.join(basePath, `index${sourceExtension}`));
  }
  return [...new Set(candidates)];
}

function resolveExistingSource(basePath) {
  return sourceFileCandidates(basePath).find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

function resolveRendererReference(filePath, specifier) {
  let basePath;
  if (specifier.startsWith('@/')) {
    basePath = path.join(srcRoot, specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    basePath = path.resolve(path.dirname(filePath), specifier);
  } else {
    return null;
  }

  const targetFile = resolveExistingSource(basePath);
  const targetPath = targetFile ?? basePath;
  const relative = path.relative(srcRoot, targetPath).replace(/\\/g, '/');
  if (relative.startsWith('../') || path.isAbsolute(relative)) return null;
  return { relative, targetFile };
}

function isSlicePublicEntry(target) {
  const parts = target.relative.split('/');
  if (parts.length === 2) return true;
  if (parts.length !== 3) return false;
  return /^index\.(?:[cm]?[jt]sx?)$/.test(parts[2]);
}

function rendererFindingId(sourceFile, target) {
  const targetPath = target.targetFile ? toRelative(target.targetFile) : `src/${target.relative}`;
  return `${toRelative(sourceFile)} -> ${targetPath}`;
}

function analyzeRendererFile(filePath) {
  const source = moduleFor(filePath);
  if (!source) return;

  const content = fs.readFileSync(filePath, 'utf-8');
  for (const reference of collectModuleReferences(filePath, content)) {
    const target = resolveRendererReference(filePath, reference.specifier);
    if (!target) continue;
    const targetParts = target.relative.split('/');
    const targetLayer = targetParts[0];
    const targetSlice = targetParts[1];
    if (!managedLayers.has(targetLayer) || !targetSlice) continue;
    if (source.layer === targetLayer && source.slice === targetSlice) continue;

    const pointsUpward = layerRank.get(source.layer) < layerRank.get(targetLayer);
    // Shared is segmented by technical role (ui/hooks/services), not by business slice.
    // Its leaf modules are public import targets, while entities/features/widgets/modules
    // must expose cross-slice dependencies through an entry point.
    const bypassesPublicEntry = targetLayer !== 'shared' && !isSlicePublicEntry(target);
    if (!pointsUpward && !bypassesPublicEntry) continue;

    const reasons = [];
    if (pointsUpward) {
      reasons.push(`${source.layer} must not depend on the higher ${targetLayer} layer`);
    }
    if (bypassesPublicEntry) {
      reasons.push('cross-slice dependencies must use the target slice public entry');
    }
    rendererFindings.push({
      id: rendererFindingId(filePath, target),
      baselineCategory: bypassesPublicEntry ? 'rendererDeepImports' : 'rendererLayerViolations',
      file: toRelative(filePath),
      line: reference.line,
      specifier: reference.specifier,
      message: `Renderer cross-slice deep import: ${reasons.join('; ')}.`,
    });
  }
}

function getLineNumber(content, index) {
  return content.slice(0, index).split('\n').length;
}

function addViolation(filePath, line, specifier, message) {
  violations.push({ file: toRelative(filePath), line, specifier, message });
}

function isRetiredRuntimeScanExcluded(filePath) {
  const relative = path.relative(root, filePath).replace(/\\/g, '/');
  return retiredRuntimeExcludedPrefixes.some((prefix) => relative.startsWith(prefix));
}

function collectConstBindings(sourceFile) {
  const bindings = new Map();
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      bindings.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return bindings;
}

function evaluateStaticString(node, bindings, resolving = new Set(), depth = 0) {
  if (depth > 24) return undefined;
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return evaluateStaticString(node.expression, bindings, resolving, depth + 1);
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isIdentifier(node)) {
    if (resolving.has(node.text)) return undefined;
    const initializer = bindings.get(node.text);
    if (!initializer) return undefined;
    return evaluateStaticString(
      initializer,
      bindings,
      new Set([...resolving, node.text]),
      depth + 1
    );
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evaluateStaticString(node.left, bindings, resolving, depth + 1);
    const right = evaluateStaticString(node.right, bindings, resolving, depth + 1);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let value = node.head.text;
    for (const span of node.templateSpans) {
      const expression = evaluateStaticString(span.expression, bindings, resolving, depth + 1);
      if (expression === undefined) return undefined;
      value += expression + span.literal.text;
    }
    return value;
  }
  return undefined;
}

function analyzeRetiredRuntimeFile(filePath) {
  if (isRetiredRuntimeScanExcluded(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf-8');
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const bindings = collectConstBindings(sourceFile);
  const seen = new Set();
  const visit = (node) => {
    if (ts.isExpression(node)) {
      const value = evaluateStaticString(node, bindings);
      if (value !== undefined) {
        for (const packageName of retiredRuntimePackages) {
          const key = `${node.getStart(sourceFile)}:${packageName}`;
          if (value.includes(packageName) && !seen.has(key)) {
            seen.add(key);
            addViolation(
              filePath,
              getLineNumber(content, node.getStart(sourceFile)),
              packageName,
              'Active production code must use New CC-owned runtime contracts.'
            );
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

function walkRetiredRuntimeSources(directory) {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
      continue;
    }
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) walkRetiredRuntimeSources(fullPath);
    else if (
      sourceExtensions.includes(path.extname(entry.name)) &&
      !/\.(?:test|spec)\.[^.]+$/.test(entry.name)
    ) {
      analyzeRetiredRuntimeFile(fullPath);
    }
  }
}

function resolveElectronReference(filePath, specifier) {
  let basePath;
  if (specifier.startsWith('.')) {
    basePath = path.resolve(path.dirname(filePath), specifier);
  } else if (specifier.startsWith('@electron/')) {
    basePath = path.join(electronRoot, specifier.slice('@electron/'.length));
  } else {
    return null;
  }

  const targetFile = resolveExistingSource(basePath);
  if (!targetFile) return null;
  const relative = path.relative(electronRoot, targetFile);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return targetFile;
}

function analyzeElectronRuntimeFile(filePath) {
  if (filePath.endsWith('.d.ts')) return;
  const content = fs.readFileSync(filePath, 'utf8');
  const dependencies = new Set();
  for (const reference of collectModuleReferences(filePath, content)) {
    if (!reference.runtime) continue;
    let referencedPath;
    if (reference.specifier.startsWith('@electron/')) {
      referencedPath = path.join(electronRoot, reference.specifier.slice('@electron/'.length));
    } else if (reference.specifier.startsWith('.')) {
      referencedPath = path.resolve(path.dirname(filePath), reference.specifier);
    }
    const referencedRelative = referencedPath ? toRelative(referencedPath) : '';
    if (
      retiredElectronModuleRoots.some(
        (retiredRoot) =>
          referencedRelative === retiredRoot || referencedRelative.startsWith(`${retiredRoot}/`)
      )
    ) {
      addViolation(
        filePath,
        reference.line,
        reference.specifier,
        'Retired Electron modules must not be referenced by active production code.'
      );
    }
    const targetFile = resolveElectronReference(filePath, reference.specifier);
    if (targetFile && !targetFile.endsWith('.d.ts')) dependencies.add(targetFile);
  }
  electronGraph.set(filePath, dependencies);
}

function findElectronRuntimeSccs() {
  let nextIndex = 0;
  const indices = new Map();
  const lowLinks = new Map();
  const stack = [];
  const onStack = new Set();
  const components = [];

  const connect = (node) => {
    indices.set(node, nextIndex);
    lowLinks.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);

    for (const dependency of electronGraph.get(node) ?? []) {
      if (!electronGraph.has(dependency)) continue;
      if (!indices.has(dependency)) {
        connect(dependency);
        lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(dependency)));
      } else if (onStack.has(dependency)) {
        lowLinks.set(node, Math.min(lowLinks.get(node), indices.get(dependency)));
      }
    }

    if (lowLinks.get(node) !== indices.get(node)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      component.push(member);
    } while (member !== node);

    const isSelfCycle =
      component.length === 1 && electronGraph.get(component[0])?.has(component[0]);
    if (component.length > 1 || isSelfCycle) {
      components.push(
        component.sort((left, right) => toRelative(left).localeCompare(toRelative(right)))
      );
    }
  };

  for (const node of [...electronGraph.keys()].sort()) {
    if (!indices.has(node)) connect(node);
  }

  return components
    .map((component) => {
      const members = component.map(toRelative);
      return {
        id: members.join(' <-> '),
        file: members[0],
        line: 1,
        specifier: members.join(' <-> '),
        message: `Electron runtime cycle: ${members.join(' <-> ')}.`,
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id));
}

function readBoundaryBaseline() {
  if (!fs.existsSync(baselinePath)) {
    throw new Error(`Missing explicit boundary baseline: ${toRelative(baselinePath)}`);
  }
  const parsed = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const rendererDeepImports = parsed.rendererDeepImports;
  const rendererLayerViolations = parsed.rendererLayerViolations;
  const electronRuntimeSccs = parsed.electronRuntimeSccs;
  if (
    !Array.isArray(rendererDeepImports) ||
    !rendererDeepImports.every((entry) => typeof entry === 'string') ||
    !Array.isArray(rendererLayerViolations) ||
    !rendererLayerViolations.every((entry) => typeof entry === 'string') ||
    !Array.isArray(electronRuntimeSccs) ||
    !electronRuntimeSccs.every((entry) => typeof entry === 'string')
  ) {
    throw new Error(
      'Boundary baseline must contain string arrays: rendererDeepImports, rendererLayerViolations, and electronRuntimeSccs.'
    );
  }
  return {
    rendererDeepImports: new Set(rendererDeepImports),
    rendererLayerViolations: new Set(rendererLayerViolations),
    electronRuntimeSccs: new Set(electronRuntimeSccs),
  };
}

function analyzeDependencyMetadata(fileName) {
  const filePath = path.join(root, fileName);
  const content = fs.readFileSync(filePath, 'utf-8');
  for (const packageName of retiredRuntimePackages) {
    const index = content.indexOf(packageName);
    if (index >= 0) {
      addViolation(
        filePath,
        getLineNumber(content, index),
        packageName,
        'Retired Cline runtime packages must not appear in dependency metadata.'
      );
    }
  }
}

let baseline;
let electronFindings;
try {
  for (const retiredRoot of retiredElectronModuleRoots) {
    if (fs.existsSync(path.join(root, retiredRoot))) {
      addViolation(
        path.join(root, retiredRoot),
        1,
        retiredRoot,
        'Retired Electron module directory must not be restored.'
      );
    }
  }
  walk(srcRoot, analyzeRendererFile);
  walk(electronRoot, analyzeElectronRuntimeFile);
  for (const sourceRoot of retiredRuntimeSourceRoots) {
    walkRetiredRuntimeSources(path.join(root, sourceRoot));
  }
  analyzeDependencyMetadata('package.json');
  analyzeDependencyMetadata('package-lock.json');
  baseline = readBoundaryBaseline();
  electronFindings = findElectronRuntimeSccs();
} catch (err) {
  console.error('Error scanning source directory:', err.message);
  process.exit(1);
}

const uniqueRendererFindings = [
  ...new Map(rendererFindings.map((item) => [item.id, item])).values(),
].sort((left, right) => left.id.localeCompare(right.id));
const knownRenderer = uniqueRendererFindings.filter((item) =>
  baseline[item.baselineCategory].has(item.id)
);
const knownElectron = electronFindings.filter((item) => baseline.electronRuntimeSccs.has(item.id));
const newRenderer = uniqueRendererFindings.filter(
  (item) => !baseline[item.baselineCategory].has(item.id)
);
const newElectron = electronFindings.filter((item) => !baseline.electronRuntimeSccs.has(item.id));
const currentRendererIdsByCategory = {
  rendererDeepImports: new Set(
    uniqueRendererFindings
      .filter((item) => item.baselineCategory === 'rendererDeepImports')
      .map((item) => item.id)
  ),
  rendererLayerViolations: new Set(
    uniqueRendererFindings
      .filter((item) => item.baselineCategory === 'rendererLayerViolations')
      .map((item) => item.id)
  ),
};
const currentElectronIds = new Set(electronFindings.map((item) => item.id));
const staleBaselineCount =
  [...baseline.rendererDeepImports].filter(
    (id) => !currentRendererIdsByCategory.rendererDeepImports.has(id)
  ).length +
  [...baseline.rendererLayerViolations].filter(
    (id) => !currentRendererIdsByCategory.rendererLayerViolations.has(id)
  ).length +
  [...baseline.electronRuntimeSccs].filter((id) => !currentElectronIds.has(id)).length;
const knownCount = knownRenderer.length + knownElectron.length;

if (knownCount > 0) {
  console.log(`\nℹ️ Known baseline violations: ${knownCount}`);
  for (const finding of knownRenderer) {
    const label =
      finding.baselineCategory === 'rendererDeepImports'
        ? 'renderer-deep-import'
        : 'renderer-layer-direction';
    console.log(`  [${label}] ${finding.id}`);
  }
  for (const finding of knownElectron) console.log(`  [electron-runtime-scc] ${finding.id}`);
}
if (staleBaselineCount > 0) {
  console.log(`\nℹ️ Resolved baseline entries awaiting cleanup: ${staleBaselineCount}`);
}

const newViolations = [...violations, ...newRenderer, ...newElectron];
if (newViolations.length > 0) {
  console.log(`\n❌ Found ${newViolations.length} new module boundary violation(s):\n`);
  for (const v of newViolations) {
    console.log(`  ${v.file}:${v.line}`);
    console.log(`    Import: ${v.specifier}`);
    if (v.id) console.log(`    Baseline ID: ${v.id}`);
    console.log(`    Issue:  ${v.message}\n`);
  }
  process.exit(1);
} else if (knownCount > 0) {
  console.log(
    '\n✅ All new module boundaries are respected; known debt matches the explicit baseline.'
  );
} else {
  console.log('✅ All module boundaries are respected.');
}
