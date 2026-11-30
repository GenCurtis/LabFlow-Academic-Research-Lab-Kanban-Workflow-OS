/**
 * Policy rules for how prose points at code (Markdown docs and code comments).
 *
 * Line numbers rot on the next edit above them and nothing notices. A reference
 * must instead name something that survives edits and that this linter can
 * verify: `src/lib/storeCore.ts#saveWorkspaceData` (file + declared symbol), or
 * a plain repo path. Both are checked against the working tree, so a moved
 * symbol or deleted file fails lint instead of silently misleading an agent.
 *
 *   doc-line-reference    no `file:<n>`, `#L<n>`, `L<a>-L<b>`, `(:<n>)`, `第 <n> 行`, `line <n>`
 *   doc-symbol-reference  `path#Symbol` must name an existing file that declares Symbol
 *   doc-path-reference    repo paths written in docs (src/, scripts/, ...) must exist
 */
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const SKIP_DIRS = new Set([
  'node_modules',
  '.next',
  '.git',
  'graphify-out',
  'coverage',
  '.data',
  'out',
  'build',
  'postgres_data',
]);
const MARKDOWN_FILE = /\.mdx?$/i;
const COMMENTED_CODE_FILE = /\.(tsx?|jsx?|mjs|cjs)$/i;
const EXT = '(?:tsx?|jsx?|mjs|cjs|prisma|json|ya?ml|ps1|sh|css|sql)';

const LINE_PATTERNS = [
  new RegExp(`\\.${EXT}:\\d+`, 'i'),
  /#L\d+/,
  new RegExp(`\\.${EXT}\`?\\s*[（(]?\\s*L\\d+\\b`, 'i'),
  /\bL\d+\s*[-–~]\s*L?\d+\b/,
  // A bare ":<n>" continuing an earlier file mention, e.g. "(:<n>)" or ", :<a>-<b>".
  /(?:^|[\s,，、（(])`?:\d+(?:\s*[-–]\s*\d+)?\b/,
  /第\s*\d+\s*(?:[-–~至]\s*\d+\s*)?行/,
  /\blines?\s+\d+(?:\s*[-–]\s*\d+)?\b/i,
];

const REPO_ROOTS = '(?:src|scripts|prisma|docs|public|\\.github)';
const PATH_CHARS = '[A-Za-z0-9_.\\-/\\[\\]@]';
const SYMBOL_REF = new RegExp(
  `(?<![\\w./@-])(${REPO_ROOTS}/${PATH_CHARS}+?\\.[A-Za-z]{1,6})#([A-Za-z_$][\\w$]*)`,
  'g'
);
const PATH_REF = new RegExp(`(?<![\\w./@-])(${REPO_ROOTS}/${PATH_CHARS}*)`, 'g');
// Only file paths are verified; "docs/PDF/..." style prose and directory
// mentions are too ambiguous to fail a build on.
const FILE_LIKE = /\/[^/]*[^/.]\.[A-Za-z][A-Za-z0-9]{0,5}$/;

const LINE_HINT =
  'line numbers rot on the next edit; cite code as `path#Symbol` (e.g. `src/lib/storeCore.ts#saveWorkspaceData`) or name the file and symbol';

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function walk(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), predicate, out);
    } else if (predicate(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function lineNumberAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/** Earliest line-number reference in `text`, with every distinct one listed. */
function findLineReference(text) {
  const found = [];
  for (const pattern of LINE_PATTERNS) {
    for (const match of text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
      found.push({ index: match.index, text: match[0].trim() });
    }
  }
  if (found.length === 0) return null;
  found.sort((a, b) => a.index - b.index);
  const all = [...new Set(found.map((item) => item.text))];
  return { index: found[0].index, 0: all.join('", "') };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const declaredCache = new Map();

/** Names a TS/JS file declares: functions, classes, types, variables, members, exports. */
function declaredNames(text, file) {
  const key = `${file}\0${text.length}`;
  if (declaredCache.has(key)) return declaredCache.get(key);
  const kind = /\.(tsx|jsx)$/i.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const names = new Set();
  const addName = (name) => {
    if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name))) {
      names.add(name.text);
    }
  };
  const addBinding = (name) => {
    if (!name) return;
    if (ts.isIdentifier(name)) names.add(name.text);
    else for (const element of name.elements || []) if (element.name) addBinding(element.name);
  };
  const visit = (node) => {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isModuleDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isMethodSignature(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertySignature(node) ||
      ts.isPropertyAssignment(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isEnumMember(node) ||
      ts.isExportSpecifier(node)
    ) {
      addName(node.name);
    } else if (ts.isVariableDeclaration(node)) {
      addBinding(node.name);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  declaredCache.set(key, names);
  return names;
}

/** True when `text` declares (not merely mentions) `symbol`. */
export function declaresSymbol(text, symbol, file) {
  const sym = escapeRegExp(symbol);
  if (file.endsWith('.prisma')) return new RegExp(`^\\s*(?:model|enum|type)\\s+${sym}\\b`, 'm').test(text);
  if (file.endsWith('.json')) return new RegExp(`"${sym}"\\s*:`).test(text);
  if (!COMMENTED_CODE_FILE.test(file)) return new RegExp(`\\b${sym}\\b`).test(text);
  return declaredNames(text, file).has(symbol);
}

function stripTrailing(ref) {
  return ref.replace(/[.:;!?]+$/, '');
}

function checkMarkdown(root, filePath, violations) {
  const rel = toPosix(path.relative(root, filePath));
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const match = findLineReference(line);
    if (match) {
      violations.push({
        file: rel,
        line: index + 1,
        rule: 'doc-line-reference',
        message: `"${match[0]}": ${LINE_HINT}`,
      });
    }
  });

  for (const match of text.matchAll(SYMBOL_REF)) {
    const [whole, refPath, symbol] = match;
    const full = path.join(root, refPath);
    const line = lineNumberAt(text, match.index);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      violations.push({
        file: rel,
        line,
        rule: 'doc-symbol-reference',
        message: `\`${whole}\`: ${refPath} does not exist`,
      });
    } else if (!MARKDOWN_FILE.test(refPath) && !declaresSymbol(fs.readFileSync(full, 'utf8'), symbol, refPath)) {
      violations.push({
        file: rel,
        line,
        rule: 'doc-symbol-reference',
        message: `\`${whole}\`: ${refPath} does not declare ${symbol}; point at the file that defines it`,
      });
    }
  }

  for (const match of text.matchAll(PATH_REF)) {
    const ref = stripTrailing(match[1]);
    if (text[match.index + match[0].length] === '#') continue; // checked as a symbol reference
    if (!FILE_LIKE.test(ref)) continue;
    if (!fs.existsSync(path.join(root, ref))) {
      violations.push({
        file: rel,
        line: lineNumberAt(text, match.index),
        rule: 'doc-path-reference',
        message: `\`${ref}\` does not exist; fix the path or drop the reference`,
      });
    }
  }
}

function commentRanges(text, filePath) {
  const kind = /\.tsx$|\.jsx$/i.test(filePath) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind);
  const seen = new Map();
  const collect = (ranges) => {
    for (const range of ranges || []) seen.set(range.pos, range);
  };
  const visit = (node) => {
    collect(ts.getLeadingCommentRanges(text, node.pos));
    collect(ts.getTrailingCommentRanges(text, node.end));
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  collect(ts.getLeadingCommentRanges(text, sourceFile.endOfFileToken.pos));
  return [...seen.values()];
}

function checkCodeComments(root, filePath, violations) {
  const text = fs.readFileSync(filePath, 'utf8');
  for (const range of commentRanges(text, filePath)) {
    const comment = text.slice(range.pos, range.end);
    const match = findLineReference(comment);
    if (match) {
      violations.push({
        file: toPosix(path.relative(root, filePath)),
        line: lineNumberAt(text, range.pos + match.index),
        rule: 'doc-line-reference',
        message: `comment cites "${match[0]}": ${LINE_HINT}`,
      });
    }
  }
}

export function checkDocReferences(root, violations) {
  for (const filePath of walk(root, (name) => MARKDOWN_FILE.test(name))) {
    checkMarkdown(root, filePath, violations);
  }
  for (const dir of ['src', 'scripts']) {
    for (const filePath of walk(path.join(root, dir), (name) => COMMENTED_CODE_FILE.test(name))) {
      checkCodeComments(root, filePath, violations);
    }
  }
}
