---
name: run-labflow
description: Build, start, run and drive the LabFlow web app (Next.js) in a headless browser. Use when asked to run or launch LabFlow, start its server, take a screenshot of its UI, click through a flow (sign in, invite and register a member, settings, lockout), check a UI or auth change in the real app, or run its unit/e2e tests.
---

LabFlow is a Next.js app. Start the production server with `npm run e2e:server`,
then drive it with `.claude/skills/run-labflow/driver.mjs` (headless Chromium via
Playwright, one command per line on stdin). Paths are relative to the repo root.
Verified on Windows 11 + Git Bash, Node 24 (CI uses Node 20); not run on Linux.

## Prerequisites

Node 20+ and the Playwright Chromium build (one-time, ~200 MB; took >10 min here):

```bash
npm ci
npx playwright install chromium
```

## Build

The server runs from `.next/standalone`, so every code change needs a rebuild:

```bash
npm run build
```

## Run (agent path)

```bash
mkdir -p test-results
(npm run e2e:server > test-results/e2e-server.log 2>&1 &)
timeout 60 bash -c 'until curl -sf http://127.0.0.1:3210/api/health >/dev/null; do sleep 1; done'
node .claude/skills/run-labflow/driver.mjs <<'EOF'
admin
invite new.student@uni.edu :: New Student
person
register 2468
ss new-student
errors
EOF
```

`e2e:server` (`scripts/e2e-server.mjs`) runs `.next/standalone/server.js` the way the
Docker image does: bound to `0.0.0.0:3210`, fresh temp data dir with seed data, local
file storage, admin password `E2e-Admin-Pass-2026`, all mail/webhook credentials
removed. The driver prints one `ok <cmd>: …` line per command, stops at the first
`ERR` (exit 1) and prints the URL. Screenshots → `test-results/run-labflow/NN-<name>.png`;
server log → `test-results/e2e-server.log`. Look at the screenshots.

Stop the server (Windows; it does not stop on its own):

```bash
taskkill //PID $(netstat -ano | grep -E ':3210\s.*LISTENING' | awk '{print $NF}' | head -1) //T //F
```

| command | what it does |
|---|---|
| `admin` | sign in as the PI (`member-pi`) with the admin password; unlocks admin mode |
| `login <name> :: <pin>` | sign in as a member by display name |
| `invite <email> :: <English name> [:: <role>]` | as admin: issue an invite (role default `PHD_CANDIDATE`), print the link, close Settings |
| `person` | switch to a fresh browser context (another person, own cookies) |
| `register <pin>` | open the last invite link in this context and finish registration |
| `settings <tab>` / `close` | open Settings on a tab (`Lab Members`, `Audit Log`, `Data & Backup`, …) / close it |
| `nav <path>` | go to a path or URL |
| `click <selector>` | Playwright selector: CSS, `text=…`, `role=button[name="…"]`; add `>> nth=0` if ambiguous |
| `fill <selector> :: <text>` / `select <selector> :: <value>` / `press <key>` | input |
| `wait <selector>` / `see <text>` | wait until visible |
| `text <selector>` / `eval <js expression>` / `url` | read (output clipped to 600 chars) |
| `ss [name]` / `errors` | screenshot / console + page errors so far |

Lines starting with `#` are ignored. Every context skips the onboarding walkthrough.
Env: `LABFLOW_URL`, `E2E_PORT`, `E2E_ADMIN_PASSWORD`, `LABFLOW_LOCALE` (default `en-US`),
`LABFLOW_TIMEOUT_MS` (default 10000).

### In the user's real browser (Browse MCP)

Same server, `http://127.0.0.1:3210`. Before signing in, and again after every
`goto`/`reload`, run this in `page`; it skips the walkthrough and makes Dark Reader
stand down (its restyling and injected `data-darkreader-*` attributes skew screenshots
and colors):

```js
await page.evaluate(() => {
  localStorage.setItem('labflow_onboarding_tour_seen_v1', '1');
  if (!document.querySelector('meta[name="darkreader-lock"]')) {
    const meta = document.createElement('meta');
    meta.name = 'darkreader-lock';
    document.head.appendChild(meta);
  }
});
```

Two people in one browser: `127.0.0.1` and `127.0.0.2` keep separate cookies. Scope
`snapshot()` with `within`/`find`; a full-board snapshot costs thousands of tokens.

## Direct invocation (server logic)

Route handlers are plain functions: tests call them with `NextRequest` against a temp
`LABFLOW_DATA_DIR`. For auth/invite/lockout/authz changes:

```bash
npx vitest run src/__tests__/securityHardening.test.ts
```

## Test

```bash
npm test
npx tsc --noEmit
npm run lint
npm run e2e
```

CI (`.github/workflows/docker.yml`, job `e2e`) runs the same `npm run e2e` on
ubuntu-latest after `npx playwright install --with-deps chromium`; on failure it uploads
`test-results/` (traces, screenshots) as the `playwright-test-results` artifact.

`npm test`: 22 files / 147 tests. `npm run e2e`: `next build` + 5 Playwright tests
(`e2e/invite-registration.spec.ts`, ~10 s after the build; starts its own server on 3210,
so stop any `e2e:server` first).

## Gotchas

- **`npm ci` warns `allow-scripts … have install scripts not yet covered by allowScripts`**
  (`@prisma/client`, `@prisma/engines`, `esbuild`, `prisma`; npm 11). Harmless for this
  path: the repo's own `postinstall` still runs `prisma generate`, and build, unit and e2e
  tests pass. Do not approve scripts just to silence it.
- **Reach the server through `127.0.0.1`, not `localhost`/`0.0.0.0`.** `req.nextUrl` is the
  bind address; same-origin checks now use the Host header. Browsing via another host is
  what catches regressions here (every POST used to fail with `CSRF_ORIGIN_MISMATCH`).
- **Registration is invite-only.** A new test account needs `admin` → `invite` → `person` →
  `register`. Without mail configured the link is shown once in the Settings panel.
- **Onboarding walkthrough** opens ~0.5 s after a first sign-in and covers the header
  ("… data-tour-root subtree is on top of it"). Dismissing it right after login misses it;
  set `labflow_onboarding_tour_seen_v1=1` before signing in (the driver and e2e do).
- **Settings is not `role=dialog` and Escape does not close it**; use the "Close settings"
  button (`close`). Tabs are buttons named "Lab Members", "Audit Log", ….
- **`next start` is the wrong server** for this repo (`output: standalone`); use
  `npm run e2e:server`. The standalone server needs `.next/static` and `public/` copied in
  (the script does it) or pages load without CSS/JS.
- **Production mode rejects weak admin passwords** (`admin888`, <8 chars) and generates a
  random one into the log; `e2e:server` sets one. It also clears `DATABASE_URL` so a local
  `.env` cannot switch the run to Postgres.

## Troubleshooting

- **Playwright: `Process from config.webServer was not able to start. Exit code: 1`**: the
  last `next build` failed (an ESLint error fails the build) so `.next/standalone/server.js`
  is missing, or port 3210 is taken by a running `e2e:server`. Rebuild / stop it.
- **Driver: `locator.click: Timeout 10000ms exceeded` on a header button** (also seen as
  `Target page, context or browser has been closed`): an overlay is open, usually Settings.
  Run `close` first; `ss` shows what is on top.
- **`npx playwright install chromium` seems stuck**: it is downloading; it replaces an older
  cached revision under `%LOCALAPPDATA%\ms-playwright`.
- **Leftover `labflow-e2e-*` folders in the temp dir**: a hard kill (taskkill, Playwright)
  skips cleanup; the next `e2e:server` start sweeps folders older than 6 h.
