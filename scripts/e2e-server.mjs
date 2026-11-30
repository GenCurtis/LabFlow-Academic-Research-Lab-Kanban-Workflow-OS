#!/usr/bin/env node
/**
 * Starts the production standalone server the way the Docker image runs it,
 * with throwaway state, for Playwright and for agents driving the app.
 *
 *   npm run e2e:server            # then open http://127.0.0.1:3210
 *
 * - Requires `npm run build` first (uses .next/standalone/server.js).
 * - Copies .next/static and public/ into the standalone folder, like the
 *   Dockerfile does; without them the page loads with no CSS/JS.
 * - Binds 0.0.0.0. Reach it through 127.0.0.1 (or a LAN IP), never only
 *   through the bind address: that is what exposed the same-origin bug.
 * - Fresh LABFLOW_DATA_DIR per run (seed data, no invites, no locks), local
 *   file storage (DATABASE_URL cleared), deleted on exit unless
 *   E2E_KEEP_DATA=1.
 *
 * Env: E2E_PORT (3210), E2E_ADMIN_PASSWORD (E2e-Admin-Pass-2026),
 *      E2E_DATA_DIR (reuse a directory instead of a fresh one).
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STANDALONE = path.join(ROOT, '.next', 'standalone');
const SERVER = path.join(STANDALONE, 'server.js');

export const E2E_PORT = Number(process.env.E2E_PORT || 3210);
export const E2E_ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'E2e-Admin-Pass-2026';

// Never let a test run reach real mailboxes or lab channels, even if the
// developer's shell has credentials exported.
const OUTBOUND_ENV = [
  'RESEND_API_KEY',
  'LABFLOW_RESEND_API_KEY',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASS',
  'MAIL_FROM',
  'LABFLOW_MAIL_FROM',
  'LABFLOW_DIGEST_EMAIL_TO',
  'TEAMS_WEBHOOK_URL',
  'LABFLOW_TEAMS_WEBHOOK_URL',
  'SLACK_WEBHOOK_URL',
  'LABFLOW_SLACK_WEBHOOK_URL',
  'CRON_SECRET',
  'LABFLOW_CRON_SECRET',
  'NEXT_PUBLIC_APP_URL',
];

function copyDir(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
}

function main() {
  if (!fs.existsSync(SERVER)) {
    console.error('e2e-server: .next/standalone/server.js not found. Run `npm run build` first.');
    process.exit(1);
  }
  copyDir(path.join(ROOT, '.next', 'static'), path.join(STANDALONE, '.next', 'static'));
  copyDir(path.join(ROOT, 'public'), path.join(STANDALONE, 'public'));

  // A hard kill (Playwright stopping the server, taskkill /F) skips the exit
  // handler below, so sweep leftovers from earlier runs first.
  for (const entry of fs.readdirSync(os.tmpdir())) {
    if (!entry.startsWith('labflow-e2e-')) continue;
    const full = path.join(os.tmpdir(), entry);
    try {
      if (Date.now() - fs.statSync(full).mtimeMs > 6 * 60 * 60_000) {
        fs.rmSync(full, { recursive: true, force: true });
      }
    } catch {
      // in use or already gone
    }
  }

  const reuse = process.env.E2E_DATA_DIR;
  const dataDir = reuse || fs.mkdtempSync(path.join(os.tmpdir(), 'labflow-e2e-'));
  const cleanup = () => {
    if (!reuse && process.env.E2E_KEEP_DATA !== '1') {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  };

  const env = { ...process.env };
  for (const name of OUTBOUND_ENV) delete env[name];
  const child = spawn(process.execPath, [SERVER], {
    cwd: STANDALONE,
    stdio: 'inherit',
    env: {
      ...env,
      NODE_ENV: 'production',
      HOSTNAME: '0.0.0.0',
      PORT: String(E2E_PORT),
      DATABASE_URL: '',
      LABFLOW_DATA_DIR: dataDir,
      LABFLOW_DEFAULT_ADMIN_PASSWORD: E2E_ADMIN_PASSWORD,
      LABFLOW_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      LABFLOW_TRUST_PROXY: '',
      LABFLOW_APP_URL: '',
    },
  });
  process.stdout.write(`e2e-server: http://127.0.0.1:${E2E_PORT} (bound 0.0.0.0, data ${dataDir})\n`);

  const stop = () => child.kill();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  child.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
