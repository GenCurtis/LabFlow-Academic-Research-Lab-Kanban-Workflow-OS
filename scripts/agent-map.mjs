#!/usr/bin/env node
/**
 * Agent code map: graphify wrapper with labels and sections that cannot drift.
 *
 *   node scripts/agent-map.mjs refresh [--full]  rebuild graphify-out/ (AST only, no API key)
 *   node scripts/agent-map.mjs check             exit 1 when the map is stale or mislabeled
 *
 * Why this exists: graphify community ids are positional. Any re-cluster can
 * renumber them, so a hand-written `{ "5": "Persistence" }` file silently
 * attaches names to the wrong communities. Here, community names are derived
 * from the files each community actually contains, and callflow sections are
 * declared by path in docs/graphify/sections.json and resolved to ids on every
 * refresh. Nothing in git refers to a community id.
 */
import { spawnSync, execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'graphify-out');
const GRAPH = path.join(OUT, 'graph.json');
const LABELS = path.join(OUT, '.graphify_labels.json');
const LABEL_SIGS = `${LABELS}.sig`;
const SECTIONS_SRC = path.join(ROOT, 'docs', 'graphify', 'sections.json');
const SECTIONS_RESOLVED = path.join(OUT, '.sections.resolved.json');

// Files whose edits change the code graph. Docs are not indexed (--code-only).
const CODE_FILE = /\.(tsx?|mjs|cjs|js|json|ya?ml|ps1|sh)$/i;
// New files of these kinds are always indexed; new JSON (fixtures, baselines)
// is not reliably picked up, so it does not mark the map stale.
const NEW_CODE_FILE = /\.(tsx?|mjs|cjs|js|ya?ml|ps1|sh)$/i;
const MAX_LABEL_FILES = 3;

function readGraph() {
  if (!fs.existsSync(GRAPH)) {
    throw new Error('graphify-out/graph.json not found. Run: npm run agent-map');
  }
  return JSON.parse(fs.readFileSync(GRAPH, 'utf8'));
}

function communitiesOf(graph) {
  const members = new Map();
  for (const node of graph.nodes || []) {
    if (node.community === null || node.community === undefined) continue;
    const cid = Number(node.community);
    if (!members.has(cid)) members.set(cid, []);
    members.get(cid).push(node);
  }
  return members;
}

/** Same fingerprint graphify uses (cluster.community_member_sigs). */
function memberSig(nodes) {
  const hash = crypto.createHash('sha256');
  for (const id of nodes.map((node) => String(node.id)).sort()) {
    hash.update(id, 'utf8');
    hash.update(Buffer.from([0]));
  }
  return hash.digest('hex').slice(0, 16);
}

function fileCounts(nodes) {
  const counts = new Map();
  for (const node of nodes) {
    const file = node.source_file;
    if (file) counts.set(file, (counts.get(file) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/**
 * A community is named after the files that make it up, e.g.
 * "storeCore.ts · assets.ts · mockData.ts +4". The name is a description of the
 * membership, so it is correct by construction and needs no maintenance.
 */
export function deriveLabels(graph) {
  const communities = communitiesOf(graph);
  const basenameUse = new Map();
  for (const node of graph.nodes || []) {
    if (!node.source_file) continue;
    const base = path.posix.basename(node.source_file);
    if (!basenameUse.has(base)) basenameUse.set(base, new Set());
    basenameUse.get(base).add(node.source_file);
  }
  const display = (file) => {
    const base = path.posix.basename(file);
    const generic = /^(index|route|page|layout)\./.test(base);
    if (!generic && (basenameUse.get(base)?.size || 0) <= 1) return base;
    return file.split('/').slice(-2).join('/');
  };

  const degree = new Map();
  for (const link of graph.links || graph.edges || []) {
    for (const end of [link.source, link.target]) degree.set(end, (degree.get(end) || 0) + 1);
  }
  // Highest-degree member that is not a whole-file node; ties break by id.
  const hubOf = (nodes) => {
    const candidates = nodes.filter((node) => node.source_location !== 'L1' || !node.source_file);
    const pool = candidates.length > 0 ? candidates : nodes;
    const hub = pool.reduce((best, node) => {
      const d = degree.get(node.id) || 0;
      const bd = degree.get(best.id) || 0;
      return d > bd || (d === bd && String(node.id) < String(best.id)) ? node : best;
    });
    return String(hub.label || hub.id).replace(/\(\)$/, '');
  };

  const base = new Map();
  for (const [cid, nodes] of communities) {
    const files = fileCounts(nodes);
    if (files.length === 0) {
      base.set(cid, hubOf(nodes));
      continue;
    }
    const picked = files.slice(0, MAX_LABEL_FILES);
    const rest = files.length - picked.length;
    base.set(cid, picked.map(([file]) => display(file)).join(' · ') + (rest > 0 ? ` +${rest}` : ''));
  }
  const uses = new Map();
  for (const label of base.values()) uses.set(label, (uses.get(label) || 0) + 1);

  // Communities carved out of one file (package.json deps vs scripts) get their
  // hub symbol appended so the names stay distinct and still say what is inside.
  const labels = new Map();
  const seen = new Map();
  for (const [cid, nodes] of [...communities.entries()].sort((a, b) => a[0] - b[0])) {
    let label = base.get(cid);
    if (uses.get(label) > 1) label = `${label}: ${hubOf(nodes)}`;
    const dup = seen.get(label) || 0;
    seen.set(label, dup + 1);
    labels.set(cid, dup ? `${label} (${dup + 1})` : label);
  }
  return { labels, communities };
}

function writeLabels(graph) {
  const { labels, communities } = deriveLabels(graph);
  const labelJson = {};
  const sigJson = {};
  for (const [cid, label] of labels) {
    labelJson[cid] = label;
    sigJson[cid] = memberSig(communities.get(cid));
  }
  fs.writeFileSync(LABELS, `${JSON.stringify(labelJson, null, 2)}\n`);
  fs.writeFileSync(LABEL_SIGS, `${JSON.stringify(sigJson, null, 2)}\n`);
  return labels.size;
}

function sectionFor(file, sections) {
  let best = null;
  let bestLength = -1;
  for (const section of sections) {
    for (const prefix of section.paths || []) {
      const matches = prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix;
      if (matches && prefix.length > bestLength) {
        best = section;
        bestLength = prefix.length;
      }
    }
  }
  return best;
}

/** Map path-declared sections to the community ids of this particular build. */
export function resolveSections(graph, config) {
  const sections = config.sections || [];
  const assigned = new Map(sections.map((section) => [section.id, []]));
  const unmapped = [];
  for (const [cid, nodes] of [...communitiesOf(graph).entries()].sort((a, b) => a[0] - b[0])) {
    const votes = new Map();
    for (const node of nodes) {
      const section = node.source_file ? sectionFor(node.source_file, sections) : null;
      if (section) votes.set(section.id, (votes.get(section.id) || 0) + 1);
    }
    let winner = null;
    for (const section of sections) {
      const count = votes.get(section.id) || 0;
      if (count > 0 && (!winner || count > votes.get(winner))) winner = section.id;
    }
    if (winner) assigned.get(winner).push(cid);
    else unmapped.push(cid);
  }
  const resolved = sections
    .map((section) => ({ id: section.id, name: section.name, communities: assigned.get(section.id) }))
    .filter((section) => section.communities.length > 0);
  if (unmapped.length > 0) {
    resolved.push({ id: 'unmapped', name: config.unmappedName || 'Unmapped', communities: unmapped });
  }
  return resolved;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function md5(file) {
  return crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
}

/**
 * Code files whose content differs from what graphify indexed. graphify's
 * manifest records an md5 per file, so this is exact and independent of
 * commits: a graph refreshed right before a commit stays fresh after it.
 */
export function staleFiles() {
  const manifestPath = path.join(OUT, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return ['(graphify-out/manifest.json missing)'];
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const changed = [];
  for (const [file, entry] of Object.entries(manifest)) {
    if (!CODE_FILE.test(file) || !entry || !entry.ast_hash) continue;
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) changed.push(`${file} (deleted)`);
    else if (md5(full) !== entry.ast_hash) changed.push(`${file} (modified)`);
  }
  let candidates = [];
  try {
    candidates = git(['ls-files', '--cached', '--others', '--exclude-standard']).split('\n');
  } catch {
    // Not a git checkout: new-file detection is skipped, edits are still caught.
  }
  for (const file of candidates) {
    if (NEW_CODE_FILE.test(file) && !file.startsWith('graphify-out/') && !manifest[file]) {
      changed.push(`${file} (new)`);
    }
  }
  return changed.sort();
}

function graphify(args, env = {}) {
  const result = spawnSync('graphify', args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (result.error) {
    throw new Error(`graphify not runnable (${result.error.message}). Install: uv tool install graphifyy`);
  }
  if (result.status !== 0) {
    throw new Error(`graphify ${args.join(' ')} exited with ${result.status}`);
  }
}

function refresh(full) {
  fs.mkdirSync(OUT, { recursive: true });
  if (full || !fs.existsSync(GRAPH)) {
    graphify(['extract', '.', '--code-only'], full ? { GRAPHIFY_FORCE: '1' } : {});
  } else {
    graphify(['update', '.']);
  }
  const count = writeLabels(readGraph());
  // Re-cluster is seeded and remapped by graphify, so the signatures written
  // above match and graphify adopts these labels for graph.json + the report.
  graphify(['cluster-only', '.']);

  const config = JSON.parse(fs.readFileSync(SECTIONS_SRC, 'utf8'));
  fs.writeFileSync(SECTIONS_RESOLVED, `${JSON.stringify(resolveSections(readGraph(), config), null, 2)}\n`);
  graphify(['export', 'callflow-html', '.', '--sections', SECTIONS_RESOLVED, '--lang', 'zh-CN']);

  // Wiki article file names come from labels; drop articles of old labels.
  fs.rmSync(path.join(OUT, 'wiki'), { recursive: true, force: true });
  graphify(['export', 'wiki', '.']);
  graphify(['tree', '--label', 'LabFlow']);
  console.log(`\nagent-map: ${count} communities labelled from their member files.`);
  return check();
}

function check() {
  const graph = readGraph();
  const problems = [];
  const files = staleFiles();
  if (files.length > 0) {
    const shown = files.slice(0, 12).map((file) => `    ${file}`).join('\n');
    const more = files.length > 12 ? `\n    ... ${files.length - 12} more` : '';
    problems.push(`${files.length} code file(s) changed since the graph was built:\n${shown}${more}`);
  }
  const { labels, communities } = deriveLabels(graph);
  const drift = [];
  for (const [cid, nodes] of communities) {
    const actual = nodes[0].community_name;
    if (actual !== labels.get(cid)) {
      drift.push(`    community ${cid}: "${actual}" should be "${labels.get(cid)}"`);
    }
  }
  if (drift.length > 0) {
    problems.push(`community names do not describe their members:\n${drift.slice(0, 8).join('\n')}`);
  }
  const builtAt = (graph.built_at_commit || '?').slice(0, 8);
  if (problems.length > 0) {
    console.error(`agent-map is STALE (built at ${builtAt}). Run \`npm run agent-map\` before trusting graphify output.\n`);
    console.error(problems.join('\n\n'));
    return 1;
  }
  console.log(`agent-map is fresh (built at ${builtAt}, ${graph.nodes.length} nodes, ${communities.size} communities).`);
  return 0;
}

function main() {
  const [command, ...flags] = process.argv.slice(2);
  try {
    if (command === 'refresh') process.exitCode = refresh(flags.includes('--full'));
    else if (command === 'check') process.exitCode = check();
    else {
      console.error('usage: node scripts/agent-map.mjs <refresh [--full] | check>');
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(`agent-map: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
