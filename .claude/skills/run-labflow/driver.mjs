#!/usr/bin/env node
/**
 * Headless driver for a running LabFlow server (chromium-cli style).
 * One command per line on stdin; arguments after the first are split on " :: ".
 * Stops at the first failing command (exit 1) and prints the page URL.
 *
 *   node .claude/skills/run-labflow/driver.mjs <<'EOF'
 *   admin
 *   settings Lab Members
 *   ss members
 *   EOF
 *
 * Every browser context marks the onboarding walkthrough as seen before any
 * page script runs. Headless Chromium has no extensions, so Dark Reader is
 * not a concern here (it is in a real browser; see SKILL.md).
 */
import { chromium } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import readline from 'readline';

const BASE = process.env.LABFLOW_URL || `http://127.0.0.1:${process.env.E2E_PORT || 3210}`;
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'E2e-Admin-Pass-2026';
const SHOTS = path.resolve(process.env.LABFLOW_SHOTS || 'test-results/run-labflow');
const TOUR_KEY = 'labflow_onboarding_tour_seen_v1';
const MAX_OUT = 600;

const browser = await chromium.launch();
let context;
let page;
let shot = 0;
let lastInvite = '';
const errors = [];

async function newPerson() {
  context = await browser.newContext({
    baseURL: BASE,
    locale: process.env.LABFLOW_LOCALE || 'en-US',
    viewport: { width: 1440, height: 900 },
  });
  await context.addInitScript((key) => {
    try {
      localStorage.setItem(key, '1');
    } catch {}
  }, TOUR_KEY);
  page = await context.newPage();
  // Fail fast: a blocked click usually means an overlay is open, not slowness.
  page.setDefaultTimeout(Number(process.env.LABFLOW_TIMEOUT_MS || 10_000));
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
}

const clip = (value) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > MAX_OUT ? `${text.slice(0, MAX_OUT)}… (${text.length} chars)` : text;
};

async function signIn(member, secret) {
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.locator('form select').first().selectOption(member);
  await page.locator('form input[type="password"]').fill(secret);
  await page.locator('form button[type="submit"]').click();
}

const commands = {
  // nav <path-or-url>
  nav: async (target) => {
    await page.goto(target, { waitUntil: 'networkidle' });
    return page.url();
  },
  // admin  -> PI account with the e2e admin password (also unlocks admin mode)
  admin: async () => {
    await signIn('member-pi', ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Lock Admin Mode' }).waitFor();
    return 'signed in as PI (admin unlocked)';
  },
  // login <member display name> :: <pin>
  login: async (label, pin) => {
    await signIn({ label }, pin);
    await page.locator('header').getByRole('button', { name: label }).waitFor();
    return `signed in as ${label}`;
  },
  // person  -> a second person: fresh cookies and storage
  person: async () => {
    await newPerson();
    return 'new browser context';
  },
  // settings <tab label>  e.g. "Lab Members", "Audit Log", "Data & Backup"; `close` to leave
  settings: async (tab) => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: tab, exact: true }).click();
    return `settings: ${tab}`;
  },
  // invite <email> :: <English name> [:: <role, default PHD_CANDIDATE>]  (as admin)
  invite: async (email, nameEn, role = 'PHD_CANDIDATE') => {
    await commands.settings('Lab Members');
    const form = page.locator('form').filter({ has: page.getByPlaceholder('Invitee email *') });
    await form.getByPlaceholder('Invitee email *').fill(email);
    await form.getByPlaceholder('English name (prefill)').fill(nameEn);
    await form.locator('select').first().selectOption(role);
    await form.getByRole('button', { name: 'Send' }).click();
    const code = page.locator('code').filter({ hasText: '?invite=' });
    await code.waitFor();
    lastInvite = ((await code.textContent()) || '').trim();
    await commands.close();
    return lastInvite;
  },
  // close  -> closes the Settings overlay (Escape does not)
  close: async () => {
    await page.getByRole('button', { name: 'Close settings' }).click();
    await page.getByRole('button', { name: 'Close settings' }).waitFor({ state: 'detached' });
    return 'settings closed';
  },
  // register <pin>  -> open the last invite link in the current context and finish registration
  register: async (pin) => {
    if (!lastInvite) throw new Error('no invite yet: run `invite` first');
    await page.goto(lastInvite, { waitUntil: 'networkidle' });
    const finish = page.getByRole('button', { name: 'Finish Registration & Enter Workspace' });
    const form = page.locator('form').filter({ has: finish });
    await form.locator('input[type="password"]').nth(0).fill(pin);
    await form.locator('input[type="password"]').nth(1).fill(pin);
    await finish.click();
    await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
    return 'registered and signed in';
  },
  // click <selector>   (CSS, text=..., role=button[name="..."]; add ">> nth=0" if ambiguous)
  click: async (selector) => {
    await page.locator(selector).click();
    return 'clicked';
  },
  // fill <selector> :: <text>
  fill: async (selector, text) => {
    await page.locator(selector).fill(text);
    return 'filled';
  },
  // select <selector> :: <value or label>
  select: async (selector, value) => {
    await page.locator(selector).selectOption(value);
    return 'selected';
  },
  // press <key>  e.g. Escape, Enter, Control+K
  press: async (key) => {
    await page.keyboard.press(key);
    return 'pressed';
  },
  // wait <selector>
  wait: async (selector) => {
    await page.locator(selector).first().waitFor();
    return 'visible';
  },
  // see <text>  -> waits until the text is visible
  see: async (text) => {
    await page.getByText(text).first().waitFor();
    return 'seen';
  },
  // text <selector>  -> innerText (clipped)
  text: async (selector) => clip(await page.locator(selector).first().innerText()),
  // eval <expression>  -> evaluated in the page, JSON (clipped)
  eval: async (expression) => clip(await page.evaluate(expression)),
  url: async () => page.url(),
  // ss [name]  -> PNG under test-results/run-labflow/
  ss: async (name = 'shot') => {
    fs.mkdirSync(SHOTS, { recursive: true });
    shot += 1;
    const file = path.join(SHOTS, `${String(shot).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path: file });
    return file;
  },
  errors: async () => (errors.length ? clip(errors) : 'no console errors'),
};

await newPerson();
const lines = readline.createInterface({ input: process.stdin });
let failed = false;
for await (const raw of lines) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) continue;
  const space = line.indexOf(' ');
  const name = space === -1 ? line : line.slice(0, space);
  const args = space === -1 ? [] : line.slice(space + 1).split(' :: ');
  const handler = commands[name];
  try {
    if (!handler) throw new Error(`unknown command (${Object.keys(commands).join(', ')})`);
    process.stdout.write(`ok ${name}: ${await handler(...args)}\n`);
  } catch (error) {
    process.stdout.write(`ERR ${line}\n    ${String(error.message || error).split('\n')[0]}\n    at ${page.url()}\n`);
    failed = true;
    break;
  }
}
if (errors.length) process.stdout.write(`console errors: ${clip(errors)}\n`);
await browser.close();
process.exit(failed ? 1 : 0);
