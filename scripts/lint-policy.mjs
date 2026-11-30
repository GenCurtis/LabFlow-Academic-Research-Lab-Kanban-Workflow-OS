#!/usr/bin/env node
/**
 * Repository policy linter.
 *
 * This is deliberately not a style linter. It encodes incidents that ordinary
 * ESLint rules cannot express: API mutations must authenticate, client-safe
 * code must not import server-only modules, tests must contain real
 * assertions, and large files may not keep growing.
 *
 * The rules are tested against fixtures in `scripts/lint-fixtures/` by
 * `src/__tests__/lintPolicy.test.ts`. A rule that cannot fail on a fixture is
 * not a rule.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';
import { checkDocReferences } from './lint-doc-references.mjs';

const SERVER_ONLY_NODE_MODULES = new Set(['fs', 'crypto']);
const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const AUTH_CALLS = new Set([
  'getRequestActor',
  'isAdminSessionValid',
  'authenticateAdminPassword',
  'authenticateMemberPin',
  'getMemberBySession',
  'authorizeDigestTrigger',
  'attemptMemberLogin',
  'attemptAdminLogin',
]);

const REQUIRED_CALLS = [
  {
    file: 'src/app/api/labflow/route.ts',
    exportName: 'PUT',
    calls: ['authorizeWorkspaceMutation'],
    reason: 'workspace PUT must run server-side authz',
  },
  {
    file: 'src/lib/storeCore.ts',
    exportName: 'saveWorkspaceData',
    calls: ['preserveMemberPins', 'sanitizeWorkspaceData'],
    deep: true,
    reason: 'save path must preserve server-managed PIN hashes and sanitize input',
  },
  {
    file: 'src/app/api/notifications/digest/route.ts',
    exportName: 'GET',
    calls: ['authorizeDigestTrigger'],
    reason: 'digest GET can send external mail; it must authorize before dispatch',
  },
  {
    file: 'src/app/api/notifications/digest/route.ts',
    exportName: 'POST',
    calls: ['authorizeDigestTrigger'],
    reason: 'digest POST must authorize before dispatch',
  },
  {
    file: 'src/app/api/auth/member/route.ts',
    exportName: 'POST',
    calls: ['attemptMemberLogin'],
    reason: 'member sign-in must go through the lockout guard, not authenticateMemberPin directly',
  },
  {
    file: 'src/app/api/auth/admin/route.ts',
    exportName: 'POST',
    calls: ['attemptAdminLogin'],
    reason: 'admin sign-in must go through the lockout guard, not authenticateAdminPassword directly',
  },
  {
    file: 'src/app/api/auth/register/route.ts',
    exportName: 'POST',
    calls: ['registerWithInvite'],
    reason: 'registration is invite-only; it must consume a pending invite',
  },
  {
    file: 'src/app/api/audit/route.ts',
    exportName: 'GET',
    calls: ['getRequestActor'],
    patterns: [/\bactor\.isAdmin\b/],
    reason: 'audit read must be gated on an admin session',
  },
  {
    file: 'src/app/api/notifications/config/route.ts',
    exportName: 'GET',
    calls: ['isAdminSessionValid'],
    reason: 'integration config contains secret metadata; reads need an admin session',
  },
];

const DEFAULT_ALLOWLIST = {
  apiPublicMutations: [
    {
      file: 'src/app/api/auth/register/route.ts',
      exportName: 'POST',
      reason: 'Invite-gated registration: needs a single-use, expiring invite token; role and email come from the invite.',
      expires: '2027-06-30',
    },
  ],
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') {
        continue;
      }
      walkFiles(full, predicate, out);
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

function parseFile(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return {
    text,
    sourceFile: ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, scriptKind),
  };
}

function hasUseClientDirective(sourceFile) {
  const first = sourceFile.statements[0];
  return Boolean(
    first &&
      ts.isExpressionStatement(first) &&
      ts.isStringLiteral(first.expression) &&
      first.expression.text === 'use client'
  );
}

function isFunctionLike(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

function functionName(node) {
  if (ts.isFunctionDeclaration(node) && node.name) return node.name.text;
  if (ts.isMethodDeclaration(node) && node.name && ts.isIdentifier(node.name)) {
    return node.name.text;
  }
  return null;
}

function isExported(node) {
  return Boolean(
    node.modifiers && node.modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  );
}

function exportedFunctions(sourceFile) {
  const result = [];
  const visit = (node) => {
    if (
      (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
      isExported(node)
    ) {
      const name = functionName(node);
      if (name) result.push({ name, node });
    }
    if (ts.isVariableStatement(node) && isExported(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.initializer &&
          (ts.isArrowFunction(declaration.initializer) ||
            ts.isFunctionExpression(declaration.initializer))
        ) {
          result.push({ name: declaration.name.text, node: declaration.initializer });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return result;
}

function callName(node) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return node.getText();
}

function collectCallsWithin(node, deep = false) {
  const calls = [];
  const visit = (child) => {
    if (!deep && child !== node && isFunctionLike(child)) return;
    if (ts.isCallExpression(child)) {
      calls.push(child);
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return calls;
}

function assignedVariableName(call) {
  let node = call;
  while (
    node.parent &&
    (ts.isAwaitExpression(node.parent) || ts.isParenthesizedExpression(node.parent))
  ) {
    node = node.parent;
  }
  if (
    node.parent &&
    ts.isVariableDeclaration(node.parent) &&
    node.parent.initializer === node &&
    ts.isIdentifier(node.parent.name)
  ) {
    return node.parent.name.text;
  }
  return null;
}

function containsIdentifierName(node, name) {
  if (ts.isIdentifier(node) && node.text === name) return true;
  let found = false;
  ts.forEachChild(node, (child) => {
    if (!found && containsIdentifierName(child, name)) found = true;
  });
  return found;
}

const NULLABLE_AUTH_CALLS = new Set(['getMemberBySession', 'isAdminSessionValid']);

function authResultIsChecked(fn, call, aliases) {
  const variableName = assignedVariableName(call);
  if (!variableName) return false;
  const allowBareIdentifier = NULLABLE_AUTH_CALLS.has(
    callNameWithAliases(call, aliases)
  );
  const alwaysStops = (statement) => {
    if (!statement) return false;
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true;
    if (ts.isBlock(statement)) {
      for (const child of statement.statements) {
        if (alwaysStops(child)) return true;
      }
      return false;
    }
    if (ts.isIfStatement(statement)) {
      return Boolean(
        statement.elseStatement &&
          alwaysStops(statement.thenStatement) &&
          alwaysStops(statement.elseStatement)
      );
    }
    return false;
  };
  const readsProperty = (node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === variableName
    ) {
      return true;
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === variableName
    ) {
      return true;
    }
    let found = false;
    ts.forEachChild(node, (child) => {
      if (!found && readsProperty(child)) found = true;
    });
    return found;
  };
  let checked = false;
  const visit = (node) => {
    if (checked) return;
    if (node !== fn && isFunctionLike(node)) return;
    if (
      ts.isIfStatement(node) &&
      containsIdentifierName(node.expression, variableName) &&
      (readsProperty(node.expression) || allowBareIdentifier)
    ) {
      if (
        allowBareIdentifier ||
        alwaysStops(node.thenStatement) ||
        (node.elseStatement && alwaysStops(node.elseStatement))
      ) {
        checked = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return checked;
}

function matcherInfo(expectCall) {
  let node = expectCall.parent;
  let name = null;
  let negated = false;
  const modifiers = new Set(['resolves', 'rejects', 'not']);
  while (node && ts.isPropertyAccessExpression(node)) {
    const member = node.name.text;
    if (member === 'not') negated = true;
    else if (!modifiers.has(member)) name = member;
    node = node.parent;
  }
  if (name && node && ts.isCallExpression(node)) {
    return { name, negated, call: node };
  }
  return null;
}

function isWeakMatcher(info) {
  if (!info) return false;
  if (['toBeTruthy', 'toBeFalsy', 'toBeDefined', 'toBeUndefined'].includes(info.name)) {
    return true;
  }
  return info.negated && ['toBeNull', 'toBeUndefined'].includes(info.name);
}

function literalText(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return 'true';
  if (node.kind === ts.SyntaxKind.FalseKeyword) return 'false';
  if (node.kind === ts.SyntaxKind.NullKeyword) return 'null';
  if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) {
    return `${node.operator === ts.SyntaxKind.MinusToken ? '-' : ''}${node.operand.text}`;
  }
  return null;
}

function isStringTimer(call) {
  if (!ts.isIdentifier(call.expression)) return false;
  if (!['setTimeout', 'setInterval'].includes(call.expression.text)) return false;
  const first = call.arguments[0];
  return Boolean(first && ts.isStringLiteralLike(first));
}

function allStringLiterals(sourceFile) {
  const values = [];
  const visit = (node) => {
    if (ts.isStringLiteralLike(node) && node.text.includes('admin888')) {
      values.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return values;
}

function importSpecifiers(sourceFile) {
  const specs = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      specs.push({ value: node.moduleSpecifier.text, node });
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      specs.push({ value: node.moduleSpecifier.text, node });
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specs.push({ value: node.arguments[0].text, node });
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const first = node.arguments[0];
      if (first && ts.isStringLiteralLike(first)) {
        specs.push({ value: first.text, node });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return specs;
}

function importAliases(sourceFile) {
  const aliases = new Map();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    const clause = statement.importClause;
    if (clause.name) aliases.set(clause.name.text, 'default');
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = element.propertyName ? element.propertyName.text : element.name.text;
        aliases.set(element.name.text, imported);
      }
    }
  }
  return aliases;
}

function callNameWithAliases(call, aliases) {
  const raw = callName(call.expression);
  return aliases.get(raw) || raw;
}

function isConsoleLogExpression(expression) {
  if (ts.isPropertyAccessExpression(expression)) {
    const name = expression.name.text;
    if (name !== 'log') return false;
    const target = expression.expression;
    if (ts.isIdentifier(target) && target.text === 'console') return true;
    if (
      ts.isPropertyAccessExpression(target) &&
      target.name.text === 'console' &&
      ts.isIdentifier(target.expression) &&
      ['globalThis', 'window', 'self'].includes(target.expression.text)
    ) {
      return true;
    }
  }
  if (ts.isElementAccessExpression(expression)) {
    const arg = expression.argumentExpression;
    if (!arg || !ts.isStringLiteralLike(arg) || arg.text !== 'log') return false;
    const target = expression.expression;
    return ts.isIdentifier(target) && target.text === 'console';
  }
  return false;
}

function calleeHasName(expression, name) {
  if (ts.isIdentifier(expression)) return expression.text === name;
  if (ts.isPropertyAccessExpression(expression)) {
    return expression.name.text === name || calleeHasName(expression.expression, name);
  }
  if (ts.isElementAccessExpression(expression)) {
    return (
      (ts.isStringLiteralLike(expression.argumentExpression) &&
        expression.argumentExpression.text === name) ||
      calleeHasName(expression.expression, name)
    );
  }
  if (ts.isParenthesizedExpression(expression) || ts.isAwaitExpression(expression)) {
    return calleeHasName(expression.expression, name);
  }
  if (ts.isBinaryExpression(expression)) {
    return calleeHasName(expression.left, name) || calleeHasName(expression.right, name);
  }
  return false;
}

function isAllowedNodeEnv(node) {
  return Boolean(
    node.parent &&
      ts.isPropertyAccessExpression(node.parent) &&
      node.parent.expression === node &&
      node.parent.name.text === 'NODE_ENV'
  );
}

function isGlobalObjectExpression(node) {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return (
    ts.isIdentifier(current) && ['globalThis', 'window', 'self'].includes(current.text)
  );
}

function isProcessViolation(node) {
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'env') {
    const target = node.expression;
    if (ts.isIdentifier(target) && target.text === 'process') {
      return !isAllowedNodeEnv(node);
    }
    if (
      ts.isPropertyAccessExpression(target) &&
      target.name.text === 'process' &&
      isGlobalObjectExpression(target.expression)
    ) {
      return !isAllowedNodeEnv(node);
    }
    if (
      ts.isElementAccessExpression(target) &&
      isGlobalObjectExpression(target.expression) &&
      target.argumentExpression &&
      ts.isStringLiteralLike(target.argumentExpression) &&
      target.argumentExpression.text === 'process'
    ) {
      return !isAllowedNodeEnv(node);
    }
  }
  if (ts.isElementAccessExpression(node)) {
    const arg = node.argumentExpression;
    if (arg && ts.isStringLiteralLike(arg) && arg.text === 'env') {
      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'process'
      ) {
        return !isAllowedNodeEnv(node);
      }
      if (
        ts.isElementAccessExpression(node.expression) &&
        isGlobalObjectExpression(node.expression.expression) &&
        node.expression.argumentExpression &&
        ts.isStringLiteralLike(node.expression.argumentExpression) &&
        node.expression.argumentExpression.text === 'process'
      ) {
        return !isAllowedNodeEnv(node);
      }
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'process' &&
        isGlobalObjectExpression(node.expression.expression)
      ) {
        return !isAllowedNodeEnv(node);
      }
    }
  }
  if (ts.isIdentifier(node) && node.text === 'process') {
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) {
      return false;
    }
    return true;
  }
  return false;
}

function resolveModuleSpecifier(specifier, filePath, root) {
  if (specifier.startsWith('@/')) {
    return toPosix(path.join('src', specifier.slice(2))).replace(/\.(ts|tsx)$/, '');
  }
  if (specifier.startsWith('.')) {
    const resolved = path.resolve(path.dirname(filePath), specifier);
    return toPosix(path.relative(root, resolved)).replace(/\.(ts|tsx)$/, '');
  }
  return specifier;
}

const SERVER_ONLY_RESOLVED = [
  'src/lib/store',
  'src/lib/storeCore',
  'src/lib/storeAuth',
  'src/lib/workspaceSanitize',
  'src/lib/prisma',
  'src/lib/auth',
  'src/lib/authz',
  'src/lib/session',
  'src/lib/audit',
  'src/lib/workspaceAccess',
  'src/lib/requestSecurity',
  'src/lib/projectSnapshot',
  'src/lib/projectSnapshots',
];

function serverImportViolation(specifier, filePath, root) {
  if (SERVER_ONLY_NODE_MODULES.has(specifier)) return true;
  if (specifier.startsWith('@/app/api/') || specifier.startsWith('@prisma/client')) {
    return true;
  }
  const resolved = resolveModuleSpecifier(specifier, filePath, root);
  if (resolved.startsWith('src/app/api/')) return true;
  if (resolved.startsWith('@prisma/client')) return true;
  return SERVER_ONLY_RESOLVED.some(
    (serverPath) => resolved === serverPath || resolved.startsWith(`${serverPath}/`)
  );
}

function checkClientBoundary(root, filePath, rel, text, sourceFile, violations) {
  const isClientPath =
    hasUseClientDirective(sourceFile) ||
    rel.startsWith('src/components/') ||
    rel.startsWith('src/context/') ||
    rel.startsWith('src/utils/') ||
    rel.startsWith('src/data/');
  if (!isClientPath) return;

  for (const spec of importSpecifiers(sourceFile)) {
    if (serverImportViolation(spec.value, filePath, root)) {
      violations.push({
        file: rel,
        line: lineOf(sourceFile, spec.node),
        rule: 'client-server-boundary',
        message: `client-safe code must not import server-only module "${spec.value}"`,
      });
    }
  }
  const visit = (node) => {
    if (isProcessViolation(node)) {
      violations.push({
        file: rel,
        line: lineOf(sourceFile, node),
        rule: 'client-process-env',
        message: 'client-safe code must not reference process; secrets belong on the server',
      });
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      (!node.arguments[0] || !ts.isStringLiteralLike(node.arguments[0]))
    ) {
      violations.push({
        file: rel,
        line: lineOf(sourceFile, node),
        rule: 'dynamic-require',
        message: 'client-safe code must not use dynamic require()',
      });
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      (!node.arguments[0] || !ts.isStringLiteralLike(node.arguments[0]))
    ) {
      violations.push({
        file: rel,
        line: lineOf(sourceFile, node),
        rule: 'dynamic-import',
        message: 'client-safe code must not use computed dynamic import()',
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  for (const node of allStringLiterals(sourceFile)) {
    violations.push({
      file: rel,
      line: lineOf(sourceFile, node),
      rule: 'hardcoded-admin-password',
      message: 'client-safe code must not mention the development admin fallback password',
    });
  }
}

function checkForbiddenConstructs(filePath, rel, text, sourceFile, violations) {
  if (rel.startsWith('src/__tests__/')) return;
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      if (calleeHasName(node.expression, 'eval')) {
        violations.push({
          file: rel,
          line: lineOf(sourceFile, node),
          rule: 'no-eval',
          message: 'eval is forbidden',
        });
      }
      if (isConsoleLogExpression(node.expression)) {
        violations.push({
          file: rel,
          line: lineOf(sourceFile, node),
          rule: 'no-console-log',
          message: 'use console.warn/error or structured telemetry instead of console.log',
        });
      }
      if (isStringTimer(node)) {
        violations.push({
          file: rel,
          line: lineOf(sourceFile, node),
          rule: 'no-string-timer',
          message: 'string timers are implied eval; pass a function',
        });
      }
    }
    if (ts.isNewExpression(node) && calleeHasName(node.expression, 'Function')) {
      violations.push({
        file: rel,
        line: lineOf(sourceFile, node),
        rule: 'no-new-function',
        message: 'new Function is forbidden',
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (/dangerouslySetInnerHTML/.test(text)) {
    const line = text.slice(0, text.indexOf('dangerouslySetInnerHTML')).split(/\r?\n/).length;
    violations.push({
      file: rel,
      line,
      rule: 'no-dangerous-html',
      message: 'dangerouslySetInnerHTML requires an explicit reviewed exception',
    });
  }
}

function checkApiAuth(root, baseline, violations) {
  const allowlist = readJson(path.join(root, 'scripts/lint-allowlist.json'), DEFAULT_ALLOWLIST);
  const today = new Date().toISOString().slice(0, 10);
  const allow = new Map();
  for (const entry of allowlist.apiPublicMutations || []) {
    if (entry.expires && entry.expires < today) {
      violations.push({
        file: entry.file,
        line: 1,
        rule: 'expired-allowlist',
        message: `public mutation allowlist entry for ${entry.exportName} expired on ${entry.expires}; re-review it`,
      });
    }
    allow.set(`${entry.file}#${entry.exportName}`, entry.reason || 'allowlisted');
  }

  const routeFiles = walkFiles(
    path.join(root, 'src/app/api'),
    (file) => file.endsWith(`${path.sep}route.ts`) || file.endsWith(`${path.sep}route.tsx`)
  );

  for (const filePath of routeFiles) {
    const rel = toPosix(path.relative(root, filePath));
    const { text, sourceFile } = parseFile(filePath);
    const aliases = importAliases(sourceFile);
    const functions = exportedFunctions(sourceFile);
    for (const fn of functions) {
      if (!MUTATION_METHODS.has(fn.name)) continue;
      const key = `${rel}#${fn.name}`;
      if (allow.has(key)) continue;
      const calls = collectCallsWithin(fn.node);
      const authCalls = calls.filter(
        (call) =>
          AUTH_CALLS.has(callNameWithAliases(call, aliases)) &&
          assignedVariableName(call) !== null
      );
      if (authCalls.length === 0) {
        violations.push({
          file: rel,
          line: lineOf(sourceFile, fn.node),
          rule: 'api-mutation-auth',
          message: `${fn.name} must assign the result of an authentication helper before mutating state`,
        });
      } else if (!authCalls.some((call) => authResultIsChecked(fn.node, call, aliases))) {
        violations.push({
          file: rel,
          line: lineOf(sourceFile, authCalls[0]),
          rule: 'api-auth-result-unchecked',
          message: `${fn.name} assigns an auth result but never checks it in an if condition`,
        });
      }
    }

    for (const spec of REQUIRED_CALLS.filter((item) => item.file === rel)) {
      const fn = functions.find((item) => item.name === spec.exportName);
      if (!fn) {
        violations.push({
          file: rel,
          line: 1,
          rule: 'required-export-missing',
          message: `expected exported ${spec.exportName} (${spec.reason})`,
        });
        continue;
      }
      const calls = new Set(
        collectCallsWithin(fn.node, Boolean(spec.deep)).map((call) =>
          callNameWithAliases(call, aliases)
        )
      );
      for (const required of spec.calls) {
        if (!calls.has(required)) {
          violations.push({
            file: rel,
            line: lineOf(sourceFile, fn.node),
            rule: 'required-guard-call',
            message: `${spec.exportName} must call ${required}: ${spec.reason}`,
          });
        }
      }
      for (const pattern of spec.patterns || []) {
        if (!pattern.test(text)) {
          violations.push({
            file: rel,
            line: lineOf(sourceFile, fn.node),
            rule: 'required-guard-pattern',
            message: `${spec.exportName} is missing required guard pattern ${pattern}: ${spec.reason}`,
          });
        }
      }
    }
  }

  for (const spec of REQUIRED_CALLS.filter((item) => !item.file.startsWith('src/app/api/'))) {
    const filePath = path.join(root, spec.file);
    if (!fs.existsSync(filePath)) continue;
    const { sourceFile } = parseFile(filePath);
    const aliases = importAliases(sourceFile);
    const fn = exportedFunctions(sourceFile).find((item) => item.name === spec.exportName);
    if (!fn) {
      violations.push({
        file: spec.file,
        line: 1,
        rule: 'required-export-missing',
        message: `expected exported ${spec.exportName} (${spec.reason})`,
      });
      continue;
    }
    const calls = new Set(
      collectCallsWithin(fn.node, Boolean(spec.deep)).map((call) =>
        callNameWithAliases(call, aliases)
      )
    );
    for (const required of spec.calls) {
      if (!calls.has(required)) {
        violations.push({
          file: spec.file,
          line: lineOf(sourceFile, fn.node),
          rule: 'required-guard-call',
          message: `${spec.exportName} must call ${required}: ${spec.reason}`,
        });
      }
    }
  }
}

function checkTests(root, violations) {
  const dir = path.join(root, 'src/__tests__');
  const files = walkFiles(dir, (file) => file.endsWith('.test.ts') || file.endsWith('.test.tsx'));
  for (const filePath of files) {
    const rel = toPosix(path.relative(root, filePath));
    const { sourceFile } = parseFile(filePath);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const expr = node.expression;
        if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
          const kind = expr.expression.text;
          const member = expr.name.text;
          if (['it', 'test', 'describe'].includes(kind) && ['only', 'skip'].includes(member)) {
            violations.push({
              file: rel,
              line: lineOf(sourceFile, node),
              rule: 'test-focus-or-skip',
              message: `${kind}.${member} is forbidden; skipped/focused tests hide regressions`,
            });
          }
        }
        if (ts.isIdentifier(expr) && ['it', 'test'].includes(expr.text)) {
          const name = node.arguments[0];
          if (name && ts.isStringLiteralLike(name) && name.text.trim() === '') {
            violations.push({
              file: rel,
              line: lineOf(sourceFile, node),
              rule: 'empty-test-name',
              message: 'test name must describe the behavior under test',
            });
          }
          const body = node.arguments[1];
          if (body && isFunctionLike(body)) {
            const expects = [];
            let topLevelAssertions = 0;
            const collect = (child, nestedDepth) => {
              if (
                ts.isCallExpression(child) &&
                ts.isIdentifier(child.expression) &&
                child.expression.text === 'expect'
              ) {
                expects.push(child);
                if (nestedDepth === 0) topLevelAssertions += 1;
              }
              const nextDepth =
                child !== body && isFunctionLike(child) ? nestedDepth + 1 : nestedDepth;
              ts.forEachChild(child, (grandchild) => collect(grandchild, nextDepth));
            };
            collect(body, 0);
            if (expects.length === 0) {
              violations.push({
                file: rel,
                line: lineOf(sourceFile, node),
                rule: 'test-without-assertion',
                message: 'test has no expect(); it can pass without checking anything',
              });
            } else if (topLevelAssertions === 0) {
              violations.push({
                file: rel,
                line: lineOf(sourceFile, node),
                rule: 'test-assertion-only-in-callback',
                message: 'test assertions live only inside a nested callback; the test body itself checks nothing',
              });
            }
            const matcherInfos = expects
              .map((expectCall) => ({ expectCall, info: matcherInfo(expectCall) }))
              .filter((entry) => entry.info);
            const unreachableExpect = (expectCall) => {
              let current = expectCall.parent;
              while (current && current !== body) {
                if (
                  (ts.isIfStatement(current) || ts.isWhileStatement(current)) &&
                  current.expression
                ) {
                  const condition = current.expression;
                  if (condition.kind === ts.SyntaxKind.FalseKeyword) return true;
                  if (ts.isNumericLiteral(condition) && Number(condition.text) === 0) {
                    return true;
                  }
                }
                current = current.parent;
              }
              return false;
            };
            for (const expectCall of expects) {
              if (unreachableExpect(expectCall)) {
                violations.push({
                  file: rel,
                  line: lineOf(sourceFile, expectCall),
                  rule: 'unreachable-assertion',
                  message: 'assertion is inside a statically false branch and can never run',
                });
              }
            }
            for (const { expectCall, info } of matcherInfos) {
              const actual = literalText(expectCall.arguments[0]);
              if (actual === null || !info) continue;
              const expected = literalText(info.call.arguments[0]);
              if (
                expected !== null &&
                expected === actual &&
                ['toBe', 'toEqual', 'toStrictEqual'].includes(info.name)
              ) {
                violations.push({
                  file: rel,
                  line: lineOf(sourceFile, expectCall),
                  rule: 'tautological-assertion',
                  message: `expect(${actual}).${info.name}(${expected}) can never fail`,
                });
              }
              if (
                ['toBeTruthy', 'toBeFalsy'].includes(info.name) &&
                (actual === 'true' || actual === 'false')
              ) {
                violations.push({
                  file: rel,
                  line: lineOf(sourceFile, expectCall),
                  rule: 'tautological-assertion',
                  message: `expect(${actual}).${info.name}() can never fail`,
                });
              }
            }
            if (
              matcherInfos.length > 0 &&
              matcherInfos.every(({ info }) => isWeakMatcher(info))
            ) {
              violations.push({
                file: rel,
                line: lineOf(sourceFile, node),
                rule: 'weak-only-assertion',
                message: 'all assertions are existence/truthiness checks; assert the actual value or behavior',
              });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
}

function checkFileSizes(root, baseline, violations) {
  const baselineLines = baseline.fileLines || {};
  const baselineBytes = baseline.fileBytes || {};
  const grace = Number.isFinite(baseline.growthGraceLines) ? baseline.growthGraceLines : 50;
  const byteGrace = Number.isFinite(baseline.growthGraceBytes) ? baseline.growthGraceBytes : 0.1;
  const files = walkFiles(
    path.join(root, 'src'),
    (file) =>
      (file.endsWith('.ts') || file.endsWith('.tsx')) &&
      !file.includes(`${path.sep}__tests__${path.sep}`) &&
      !file.includes(`${path.sep}locales${path.sep}`)
  );
  for (const filePath of files) {
    const rel = toPosix(path.relative(root, filePath));
    const text = fs.readFileSync(filePath, 'utf8');
    const lines = text.split(/\r?\n/).length;
    const bytes = Buffer.byteLength(text, 'utf8');
    if (lines > 1000) {
      const allowed = baselineLines[rel] !== undefined ? baselineLines[rel] + grace : 1000;
      if (lines > allowed) {
        violations.push({
          file: rel,
          line: 1001,
          rule: 'file-size-ratchet',
          message: `file has ${lines} lines (allowed ${allowed}); split it or record a reviewed baseline`,
        });
      }
    }
    if (bytes > 150_000) {
      const allowed =
        baselineBytes[rel] !== undefined
          ? Math.floor(baselineBytes[rel] * (1 + byteGrace))
          : 150_000;
      if (bytes > allowed) {
        violations.push({
          file: rel,
          line: 1,
          rule: 'file-byte-ratchet',
          message: `file has ${bytes} bytes (allowed ${allowed}); split it or record a reviewed baseline`,
        });
      }
    }
  }
}

export function lintRepository(options = {}) {
  const root = path.resolve(options.root || REPO_ROOT);
  const baseline = options.baseline || readJson(path.join(root, 'scripts/lint-baseline.json'), {});
  const violations = [];

  const sourceFiles = walkFiles(
    path.join(root, 'src'),
    (file) => file.endsWith('.ts') || file.endsWith('.tsx')
  );
  for (const filePath of sourceFiles) {
    const rel = toPosix(path.relative(root, filePath));
    const { text, sourceFile } = parseFile(filePath);
    checkClientBoundary(root, filePath, rel, text, sourceFile, violations);
    checkForbiddenConstructs(filePath, rel, text, sourceFile, violations);
  }

  checkApiAuth(root, baseline, violations);
  checkTests(root, violations);
  checkFileSizes(root, baseline, violations);
  checkDocReferences(root, violations);

  return violations;
}

export function formatViolations(violations) {
  return violations
    .map((v) => `${v.file}:${v.line} [${v.rule}] ${v.message}`)
    .join('\n');
}

function main() {
  const violations = lintRepository();
  if (violations.length > 0) {
    console.error(`Policy lint failed with ${violations.length} violation(s):\n`);
    console.error(formatViolations(violations));
    process.exitCode = 1;
    return;
  }
  console.log('Policy lint passed.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main();
}
