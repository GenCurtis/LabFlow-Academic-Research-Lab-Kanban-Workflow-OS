import {
  expect,
  newVisitor,
  openSettings,
  signIn,
  signInAsAdmin,
  test,
} from './fixtures';

const invitee = {
  email: 'e2e.student@uni.edu',
  nameZh: '测试同学',
  nameEn: 'E2E Student',
  pin: '7531',
};

/**
 * One invite, followed through its whole life: issued by the PI, registered
 * by the invitee on another "computer", rejected on reuse, then the new
 * account is locked by wrong PINs, unlocked by the admin, and signed out.
 */
test.describe.serial('invite-only registration and login lockout', () => {
  let inviteLink = '';

  test('admin issues an invite and gets a one-time link when no mail transport exists', async ({ page, baseURL }) => {
    await signInAsAdmin(page);
    await openSettings(page, 'Lab Members');

    const form = page.locator('form').filter({ has: page.getByPlaceholder('Invitee email *') });
    await form.getByPlaceholder('Invitee email *').fill(invitee.email);
    await form.getByPlaceholder('Chinese name (prefill)').fill(invitee.nameZh);
    await form.getByPlaceholder('English name (prefill)').fill(invitee.nameEn);
    await form.locator('select').first().selectOption('PHD_CANDIDATE');
    await form.getByRole('button', { name: 'Send' }).click();

    const link = page.locator('code').filter({ hasText: '?invite=' });
    await expect(link).toBeVisible();
    await expect(page.getByText(/Email was not sent/)).toBeVisible();
    inviteLink = ((await link.textContent()) || '').trim();
    // The link must use the host the admin browsed to, not the 0.0.0.0 bind address.
    expect(new URL(inviteLink).host).toBe(new URL(baseURL!).host);
    await expect(page.getByText(invitee.email, { exact: true }).locator('xpath=..')).toContainText('Pending');
  });

  test('invitee registers from a prefilled form and never sees the token', async ({ browser, baseURL }) => {
    const page = await newVisitor(browser, baseURL);
    await page.goto(inviteLink);

    const finish = page.getByRole('button', { name: 'Finish Registration & Enter Workspace' });
    await expect(finish).toBeVisible();
    await expect(page).not.toHaveURL(/invite=/);

    const form = page.locator('form').filter({ has: finish });
    await expect(form.locator('input[type="text"]').nth(0)).toHaveValue(invitee.nameZh);
    await expect(form.locator('input[type="text"]').nth(1)).toHaveValue(invitee.nameEn);
    // Email and role are fixed by the invite: shown, not editable.
    await expect(form.locator('input[type="email"]')).toHaveCount(0);
    await expect(form).toContainText(invitee.email);
    await expect(form).toContainText('PhD Candidate');

    await form.locator('input[type="password"]').nth(0).fill(invitee.pin);
    await form.locator('input[type="password"]').nth(1).fill(invitee.pin);
    await finish.click();

    await expect(page.locator('header').getByRole('button', { name: /E2E Student/ })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('labflow_invite_token'))).toBeNull();
    await page.context().close();
  });

  test('a used invite link cannot register again', async ({ browser, baseURL }) => {
    const page = await newVisitor(browser, baseURL);
    await page.goto(inviteLink);
    await expect(page.getByText('This invite was already used')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Accept Invite' })).toHaveCount(0);
    await expect(page).not.toHaveURL(/invite=/);
    await page.context().close();
  });

  test('five wrong PINs lock the account until an admin unlocks it', async ({ page, browser, baseURL }) => {
    const visitor = await newVisitor(browser, baseURL);
    await visitor.goto('/');
    await visitor.locator('form select').first().selectOption({ label: invitee.nameEn });
    const pin = visitor.locator('form input[type="password"]');
    const submit = visitor.locator('form button[type="submit"]');
    const gate = visitor.locator('form');

    const expected = [
      'Incorrect personal PIN',
      '3 attempt(s) left before a temporary lock',
      '2 attempt(s) left before a temporary lock',
      '1 attempt(s) left before a temporary lock',
      'this account is locked for 15 min',
    ];
    for (const message of expected) {
      await pin.fill('0000');
      await submit.click();
      await expect(gate).toContainText(message);
    }
    // The right PIN is refused while locked.
    await pin.fill(invitee.pin);
    await submit.click();
    await expect(gate).toContainText('this account is locked');

    await signInAsAdmin(page);
    await openSettings(page, 'Lab Members');
    const badge = page.getByRole('button', { name: /Locked · Unlock/ });
    await expect(badge).toHaveAttribute('title', /Locked after failed PINs until/);
    await badge.click();
    await expect(badge).toHaveCount(0);

    await page.getByRole('button', { name: 'Audit Log', exact: true }).click();
    await expect(page.getByText(/PIN for E2E Student locked after 5 failed attempts/)).toBeVisible();
    await expect(page.getByText(`Login lock cleared for ${invitee.nameEn}`)).toBeVisible();

    await pin.fill(invitee.pin);
    await submit.click();
    await expect(visitor.locator('header').getByRole('button', { name: /E2E Student/ })).toBeVisible();
    await visitor.context().close();
  });

  test('signing out leaves no lab data in the browser', async ({ page }) => {
    await signIn(page, { label: invitee.nameEn }, invitee.pin);
    const account = page.locator('header').getByRole('button', { name: /E2E Student/ });
    await expect(account).toBeVisible();
    const cachedTasks = () =>
      page.evaluate(() => JSON.parse(localStorage.getItem('labflow_tasks_v3') || '[]').length);
    await expect.poll(cachedTasks).toBeGreaterThan(0);

    await account.click();
    await page.getByRole('button', { name: /sign out/i }).first().click();
    await expect(page.locator('form select').first()).toBeVisible();

    await expect.poll(cachedTasks).toBe(0);
    const leftovers = await page.evaluate(() => {
      const list = (key: string) => JSON.parse(localStorage.getItem(key) || '[]') as Array<{ email?: string }>;
      return {
        projects: list('labflow_projects_v3').length,
        weeklyTodos: list('labflow_weekly_todos_v3').length,
        requests: list('labflow_direct_requests_v3').length,
        memberEmails: list('labflow_members_v3').filter((member) => member.email).length,
        currentUser: localStorage.getItem('labflow_current_user_v3'),
      };
    });
    expect(leftovers).toEqual({ projects: 0, weeklyTodos: 0, requests: 0, memberEmails: 0, currentUser: null });
  });
});
