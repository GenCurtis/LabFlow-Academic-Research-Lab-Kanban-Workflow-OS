import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { lintRepository } from '../../scripts/lint-policy.mjs';

const tempDirs: string[] = [];

async function makeRepo(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'labflow-lint-policy-'));
  tempDirs.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, 'utf8');
  }
  return root;
}

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('policy lint is not trivially green', () => {
  it('flags auth-less mutations, server imports, eval and hollow tests', async () => {
    const root = await makeRepo({
      'src/app/api/thing/route.ts': `
        import { NextResponse } from 'next/server';
        export async function POST() {
          return NextResponse.json({ ok: true });
        }
      `,
      'src/app/api/alias/route.ts': `
        import { getRequestActor as auth } from '@/lib/session';
        export async function POST(req: Request) {
          auth(req);
          return new Response('ok');
        }
      `,
      'src/app/api/unchecked/route.ts': `
        import { getRequestActor } from '@/lib/session';
        export async function POST(req: Request) {
          const actor = await getRequestActor(req);
          return new Response('ok');
        }
      `,
      'src/app/api/callback/route.ts': `
        import { getRequestActor } from '@/lib/session';
        export async function POST(req: Request) {
          const unused = async () => {
            const actor = await getRequestActor(req);
            if (!actor.member) return;
          };
          return new Response('ok');
        }
      `,
      'src/app/api/auth/register/route.ts': `
        export async function POST() {
          return new Response('public');
        }
      `,
      'src/app/api/auth/admin/route.ts': `
        import { authenticateAdminPassword } from '@/lib/store';
        export async function POST(req: Request) {
          const body = await req.json();
          const auth = await authenticateAdminPassword(body.password);
          return new Response(String(auth.valid));
        }
      `,
      'src/app/api/labflow/route.ts': `
        import { getRequestActor } from '@/lib/session';
        export async function PUT(req: Request) {
          const actor = await getRequestActor(req);
          if (!actor.member) return new Response('unauthorized', { status: 401 });
          return new Response('ok');
        }
      `,
      'src/app/api/audit/route.ts': `
        import { getRequestActor } from '@/lib/session';
        export async function GET(req: Request) {
          const actor = await getRequestActor(req);
          return new Response(JSON.stringify(actor));
        }
      `,
      'src/app/api/notifications/digest/route.ts': `
        export async function GET() {
          return new Response('sent');
        }
      `,
      'src/lib/store.ts': `
        export async function saveWorkspaceData(data: unknown) {
          return data;
        }
      `,
      'src/components/Leak.tsx': `
        'use client';
        import { getPublicWorkspaceState } from '@/lib/store';
        export const Leak = () => null;
      `,
      'src/components/RelativeLeak.tsx': `
        'use client';
        import { readRecord } from '../../lib/store';
        export const RelativeLeak = () => null;
      `,
      'src/components/DynamicLeak.ts': `
        export async function load() {
          return import('@/lib/store');
        }
      `,
      'src/components/Forbidden.ts': `
        export function forbidden() {
          eval('1');
          console['log']('x');
          new Function('return 1');
          setTimeout('x', 1);
        }
      `,
      'src/components/Env.ts': `
        export const leaked = process.env.SECRET;
      `,
      'src/components/EnvBracket.ts': `
        export const leaked = globalThis['process'].env.SECRET;
        export const leaked2 = globalThis.process['env'].SECRET;
        export const leaked3 = (globalThis as any).process.env.SECRET;
      `,
      'src/components/StoreCoreLeak.tsx': `
        'use client';
        import { readRecord } from '@/lib/storeCore';
        export const Leak = () => null;
      `,
      'src/app/api/empty-auth/route.ts': `
        import { getRequestActor } from '@/lib/session';
        export async function POST(req: Request) {
          const actor = await getRequestActor(req);
          if (actor) {}
          return new Response('ok');
        }
      `,
      'src/app/api/property-auth/route.ts': `
        import { getRequestActor } from '@/lib/session';
        export async function POST(req: Request) {
          const actor = await getRequestActor(req);
          if (actor.member) {}
          return new Response('ok');
        }
      `,
      'src/app/api/negated-empty/route.ts': `
        import { getRequestActor } from '@/lib/session';
        export async function POST(req: Request) {
          const actor = await getRequestActor(req);
          if (!actor.member) { console.warn('no member'); }
          return new Response('ok');
        }
      `,
      'src/app/api/compare-empty/route.ts': `
        import { getRequestActor } from '@/lib/session';
        export async function POST(req: Request) {
          const actor = await getRequestActor(req);
          if (actor.member === undefined) {}
          return new Response('ok');
        }
      `,
      'src/app/api/nested-guard/route.ts': `
        import { getRequestActor } from '@/lib/session';
        export async function POST(req: Request) {
          const actor = await getRequestActor(req);
          if (!actor.member) {
            if (req.method === 'POST') return new Response('unauthorized', { status: 401 });
          }
          return new Response('ok');
        }
      `,
      'src/components/Admin.ts': `
        export const hint = 'admin888';
      `,
      'src/__tests__/bad.test.ts': `
        import { it, expect } from 'vitest';
        it.only('focused', () => {});
        it('tautology', () => { expect(true).toBe(true); });
        it('hollow', () => { const unused = () => expect(1).toBe(1); });
        it('weak', () => { const value = 1; expect(value).toBeDefined(); });
        it('unreachable', () => { if (false) { expect(1).toBe(2); } });
        it('empty', () => {});
      `,
      'src/lib/Big.ts': Array.from({ length: 1100 }, (_, index) => `export const value${index} = ${index};`).join('\n'),
      'src/lib/Minified.ts': `export const blob = "${'x'.repeat(160000)}";`,
    });

    const violations = lintRepository({ root });
    const rules = new Set(violations.map((violation: { rule: string }) => violation.rule));
    for (const expected of [
      'api-mutation-auth',
      'api-auth-result-unchecked',
      'client-server-boundary',
      'no-eval',
      'no-console-log',
      'no-new-function',
      'no-string-timer',
      'client-process-env',
      'hardcoded-admin-password',
      'test-focus-or-skip',
      'unreachable-assertion',
      'tautological-assertion',
      'test-without-assertion',
      'test-assertion-only-in-callback',
      'weak-only-assertion',
      'required-guard-call',
      'required-guard-pattern',
      'file-size-ratchet',
      'file-byte-ratchet',
    ]) {
      expect(rules.has(expected), `expected rule ${expected}`).toBe(true);
    }
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/app/api/auth/register/route.ts') &&
          violation.rule === 'api-mutation-auth'
      )
    ).toBe(false);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/app/api/unchecked/route.ts') &&
          violation.rule === 'api-auth-result-unchecked'
      )
    ).toBe(true);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/app/api/callback/route.ts') &&
          violation.rule === 'api-mutation-auth'
      )
    ).toBe(true);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/app/api/alias/route.ts') &&
          violation.rule === 'api-mutation-auth'
      )
    ).toBe(true);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/app/api/empty-auth/route.ts') &&
          violation.rule === 'api-auth-result-unchecked'
      )
    ).toBe(true);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/app/api/property-auth/route.ts') &&
          violation.rule === 'api-auth-result-unchecked'
      )
    ).toBe(true);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/app/api/negated-empty/route.ts') &&
          violation.rule === 'api-auth-result-unchecked'
      )
    ).toBe(true);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/app/api/compare-empty/route.ts') &&
          violation.rule === 'api-auth-result-unchecked'
      )
    ).toBe(true);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/app/api/nested-guard/route.ts') &&
          violation.rule === 'api-auth-result-unchecked'
      )
    ).toBe(true);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/components/EnvBracket.ts') &&
          violation.rule === 'client-process-env'
      )
    ).toBe(true);
    expect(
      violations.some(
        (violation: { file: string; rule: string }) =>
          violation.file.endsWith('src/components/StoreCoreLeak.tsx') &&
          violation.rule === 'client-server-boundary'
      )
    ).toBe(true);
  });

  it('passes a repo that actually follows the rules', async () => {
    const root = await makeRepo({
      'src/app/api/labflow/route.ts': `
        import { getRequestActor } from '@/lib/session';
        import { authorizeWorkspaceMutation } from '@/lib/authz';
        export async function PUT(req: Request) {
          const actor = await getRequestActor(req);
          if (!actor.member) return new Response('unauthorized', { status: 401 });
          const result = authorizeWorkspaceMutation(null, null, null);
          return new Response(JSON.stringify(result));
        }
      `,
      'src/app/api/goodalias/route.ts': `
        import { getRequestActor as auth } from '@/lib/session';
        export async function POST(req: Request) {
          const actor = await auth(req);
          if (!actor.member) return new Response('unauthorized', { status: 401 });
          return new Response('ok');
        }
      `,
      'src/lib/store.ts': `
        function preserveMemberPins() {}
        function sanitizeWorkspaceData() {}
        export async function saveWorkspaceData() {
          preserveMemberPins();
          sanitizeWorkspaceData();
        }
      `,
      'src/components/Ok.tsx': `
        'use client';
        export const Ok = () => null;
      `,
      'src/__tests__/ok.test.ts': `
        import { expect, it } from 'vitest';
        it('adds numbers', () => { expect(1 + 1).toBe(2); });
      `,
    });
    expect(lintRepository({ root })).toEqual([]);
  });
});

type Violation = { file: string; line: number; rule: string; message: string };

describe('code references in prose', () => {
  const source = `
    export async function saveWorkspaceData() {}
    export const preserveMemberPins = () => null;
    export interface WorkspaceRecord { revision: number }
  `;

  it('rejects line numbers in docs and comments, and stale paths or symbols', async () => {
    const root = await makeRepo({
      'src/utils/workspace.ts': source,
      'src/lib/storeAuth.ts': `
        // Session revocation, see workspace.ts:120 for the write path.
        import { saveWorkspaceData } from '../utils/workspace';
        export function revoke() { return saveWorkspaceData(); }
      `,
      'src/lib/url.ts': `
        // Docs live at https://example.org/a.ts and are not a line reference.
        export const docs = 'https://example.org/a.ts:80';
      `,
      'docs/colon.md': 'Save path: `src/utils/workspace.ts:878`.\n',
      'docs/anchor.md': 'See [save](src/utils/workspace.ts#L878).\n',
      'docs/range.md': 'The hydrate effect (`LabFlowContext.tsx` L570-L756).\n',
      'docs/paren.md': 'Read mapping falls back (`:663`).\n',
      'docs/zh.md': '见 workspace.ts 第 878 行。\n',
      'docs/missing-symbol.md': 'Moved: `src/utils/workspace.ts#writePostgresRecord`.\n',
      'docs/mention-only.md': 'Not declared there: `src/lib/storeAuth.ts#saveWorkspaceData`.\n',
      'docs/missing-file.md': 'Old facade: `src/lib/store.ts#saveWorkspaceData` and `scripts/gone.ps1`.\n',
    });
    const violations = lintRepository({ root }) as Violation[];
    const hit = (file: string, rule: string) =>
      violations.some((violation) => violation.file === file && violation.rule === rule);

    for (const file of ['docs/colon.md', 'docs/anchor.md', 'docs/range.md', 'docs/paren.md', 'docs/zh.md']) {
      expect(hit(file, 'doc-line-reference'), file).toBe(true);
    }
    expect(hit('src/lib/storeAuth.ts', 'doc-line-reference')).toBe(true);
    expect(hit('src/lib/url.ts', 'doc-line-reference')).toBe(false);
    expect(hit('docs/missing-symbol.md', 'doc-symbol-reference')).toBe(true);
    expect(hit('docs/mention-only.md', 'doc-symbol-reference')).toBe(true);
    expect(
      violations.filter((violation) => violation.file === 'docs/missing-file.md').map((v) => v.rule).sort()
    ).toEqual(['doc-path-reference', 'doc-symbol-reference']);
  });

  it('accepts path#Symbol references, plain paths and prose numbers', async () => {
    const root = await makeRepo({
      'src/utils/workspace.ts': source,
      'docs/ok.md': [
        '# Save path',
        '`src/utils/workspace.ts#saveWorkspaceData` keeps PINs via `src/utils/workspace.ts#preserveMemberPins`.',
        'The record type is `src/utils/workspace.ts#WorkspaceRecord`; directory `src/lib/` holds the server code.',
        'Docs, PDFs and images (docs/PDF/图片) are not indexed. 21 files / 121 tests pass; files over 1000 lines fail.',
        'Same-section links like [above](docs/ok.md#save-path) are fine.',
      ].join('\n'),
    });
    expect(lintRepository({ root })).toEqual([]);
  });
});
