# P1 / P2 Status

> Last updated: 2026-11-29
> Verification: `npx tsc --noEmit`, `npm run lint`, `npm test -- --run` (21 files / 121 tests), `npm run build`, real HTTP E2E + targeted red-team recheck.

## P1 — implemented

| Module | Status | Entry points | Notes |
| :--- | :--- | :--- | :--- |
| iCal deadline feed | ✅ | `GET /api/calendar/feed.ics` | authenticated, viewer-filtered all-day events |
| Resource movement ledger | ✅ | `ResourceModal`; `ResourceMovement`; `WorkspaceConfig.resourceMovements` | append-only; members append own CLAIM/RELEASE; managers may ADJUST |
| Literature library | ✅ | Settings → Literature; `LiteratureItem`; `WorkspaceConfig.literatureItems` | owner/manager authz; DOI normalization; 5000 cap |
| BibTeX import | ✅ | `src/utils/bibtex.ts`; Literature tab | nested braces, authors, keywords; malformed entries skipped |
| DOI metadata lookup | ✅ | `GET /api/literature/doi?doi=` | auth + 20/min + 8s timeout; Crossref, not persisted |
| Project snapshot / hash | ✅ | `POST/GET /api/projects/[projectId]/snapshot`; project editor | server-computed SHA-256; `?verify=1`; 200 snapshots cap |

## P1 — remaining

- Protocol / ExperimentRun module (steps, materials, templates, run status).
- Inventory consume/restock, low-stock/expiry/batches, reservation windows.
- Literature BibTeX/RIS/CSV bulk import (BibTeX done), Zotero/Paperlib sync, DOI enrichment for existing rows.
- Project snapshot export JSON/Markdown/PDF, diff/restore, Zenodo/OSF DOI.
- Calendar signed subscription tokens, group-meeting/weekly-todo events, recurring task templates.

## P2 — implemented

| Module | Status | Entry points | Notes |
| :--- | :--- | :--- | :--- |
| Command palette | ✅ | `CommandPalette.tsx`; `Ctrl/Cmd+K`; Header search button | views/tasks/projects/members/literature/settings |
| Saved views | ◐ local-first | `SavedViewsMenu.tsx`; Header bookmark | view + scope + filters + search in this browser, keyed per member; no cross-device sync |

## P2 — remaining

- Saved views sync to member preferences (requires context split first).
- Batch operations and CSV/XLSX import/export.
- API tokens + webhook + MCP server.
- Backup verification / restore drill / GDPR export.
- Plugin/extension API.
- Dynamic custom fields (`customFields` JSON, not a schema builder).

## Structural constraints

- `LabFlowContext.tsx` is ~3961 lines and at the lint ratchet ceiling; extract cache/serialize/action modules before adding more persisted fields.
- `ArchitectureCloudView.tsx` was split (`ProjectEditorModal` and `ProjectLineageFields` extracted) down to ~1252 lines; keep new project UI in separate components.
- `store.ts` is a 10-line facade; do not add implementation there.
- Postgres has no live integration test in this environment; new JSON columns are code-level verified only.
