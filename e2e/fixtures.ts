import { test as base, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export { expect };

export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'E2e-Admin-Pass-2026';

// Same key as TOUR_STORAGE_KEY in src/context/UIContext.tsx. The walkthrough
// auto-opens ~0.5 s after a first sign-in and covers the header, so every
// context marks it as already seen before any page script runs.
const TOUR_SEEN_KEY = 'labflow_onboarding_tour_seen_v1';

export async function skipOnboardingTour(context: BrowserContext): Promise<void> {
  await context.addInitScript((key) => {
    try {
      localStorage.setItem(key, '1');
    } catch {
      // storage disabled: the tour check fails closed and does not open
    }
  }, TOUR_SEEN_KEY);
}

export const test = base.extend({
  context: async ({ context }, use) => {
    await skipOnboardingTour(context);
    await use(context);
  },
});

/** A second person on another computer: own cookies and storage, tour skipped. */
export async function newVisitor(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'en-US' });
  await skipOnboardingTour(context);
  return context.newPage();
}

export const settingsButton = (page: Page) =>
  page.getByRole('button', { name: 'Settings', exact: true });

/** Signs in from the account gate. `member` is a member id or `{ label }`. */
export async function signIn(page: Page, member: string | { label: string }, secret: string): Promise<void> {
  await page.goto('/');
  const select = page.locator('form select').first();
  await select.selectOption(member);
  await page.locator('form input[type="password"]').fill(secret);
  await page.locator('form button[type="submit"]').click();
}

/** PI accounts sign in with the admin password, which also unlocks admin mode. */
export async function signInAsAdmin(page: Page): Promise<void> {
  await signIn(page, 'member-pi', ADMIN_PASSWORD);
  await expect(page.getByRole('button', { name: 'Lock Admin Mode' })).toBeVisible();
}

/** Settings is a plain overlay (not role=dialog); its tabs are buttons. */
export async function openSettings(page: Page, tab: string): Promise<void> {
  await settingsButton(page).click();
  await page.getByRole('button', { name: tab, exact: true }).click();
}
