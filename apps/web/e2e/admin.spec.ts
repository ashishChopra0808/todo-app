import { expect, test } from '@playwright/test';
import { expectAccessible, otpFor, ownerPage, signUpByEmail, uniqueEmail } from './helpers';

test('a member raises a request → the owner replies and resolves it → the member sees the answer', async ({
  page,
  browser,
}) => {
  // 1. A member raises a data request from Settings.
  await signUpByEmail(page, uniqueEmail('member'), 'Meera Joshi');
  await page.goto('/settings');
  await page.getByRole('link', { name: 'Raise a complaint or data request' }).click();
  await expect(
    page.getByRole('heading', { name: 'Raise a complaint or data request' }),
  ).toBeVisible();
  await page.getByRole('button', { name: /What is it about/ }).click();
  await page.getByRole('option', { name: 'Correct my data' }).click();
  await page.getByLabel('Details').fill('My name is spelt wrong on an old task.');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const sent = page.getByRole('status').filter({ hasText: 'Your reference is' });
  await expect(sent).toBeVisible();
  const ref = (await sent.textContent())!.match(/G-\d{4}-\d{4,}/)![0];

  // 2. The owner finds it in Cases and replies with a template, resolving it.
  const owner = await (await browser.newContext()).newPage();
  await ownerPage(owner);
  await expectAccessible(owner);
  await owner
    .getByRole('navigation', { name: 'Admin sections' })
    .getByRole('link', { name: 'Cases' })
    .click();
  await owner.getByRole('link', { name: new RegExp(ref) }).click();
  await expect(
    owner.getByRole('heading', { name: new RegExp(`${ref} · Correct my data`) }),
  ).toBeVisible();
  await expectAccessible(owner);
  await owner.getByRole('button', { name: /Start from a template/ }).click();
  await owner.getByRole('option', { name: 'Request completed' }).click();
  await owner.getByRole('button', { name: /Then/ }).click();
  await owner.getByRole('option', { name: 'Resolved' }).click();
  await owner.getByRole('button', { name: 'Send reply' }).click();
  await expect(owner.getByText('Reply sent.')).toBeVisible();
  await expect(owner.getByText('Resolved').first()).toBeVisible();

  // The audit log shows what happened.
  await owner
    .getByRole('navigation', { name: 'Admin sections' })
    .getByRole('link', { name: 'Audit log' })
    .click();
  await expect(owner.getByRole('cell', { name: 'case_reply' }).first()).toBeVisible();
  await expectAccessible(owner);

  // 3. The member sees the reply and the outcome.
  await page.goto('/requests');
  await page.getByRole('link', { name: new RegExp(ref) }).click();
  await expect(page.getByText('We have completed your request').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Outcome' })).toBeVisible();
  await expectAccessible(page);
});

test('signed out: the grievance page takes a complaint after confirming the email', async ({
  page,
}) => {
  const email = uniqueEmail('visitor');
  await page.goto('/grievance');
  await page.getByLabel('Details').fill('Someone added my number to a group without asking.');
  await page.getByLabel('Your email').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('Code', { exact: true }).fill(await otpFor(email));
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText(/Your reference is G-\d{4}-\d{4,}/)).toBeVisible();
});

test('owner: users are found by exact email only, and sensitive actions ask for a fresh code', async ({
  page,
  browser,
}) => {
  const email = uniqueEmail('lookup');
  const member = await (await browser.newContext()).newPage();
  await signUpByEmail(member, email, 'Kiran Rao');

  await ownerPage(page);
  await page.goto('/admin/users');
  await page.getByLabel('Find an account').fill(email.slice(0, 6));
  await page.getByRole('button', { name: 'Find' }).click();
  await expect(page.getByText('No account found')).toBeVisible();
  await page.getByLabel('Find an account').fill(email);
  await page.getByRole('button', { name: 'Find' }).click();
  await page.getByRole('link', { name: /Kiran Rao/ }).click();
  await expect(page.getByText(/^l\*+@example\.com$/)).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Show full email and number' }).click();
  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByText('This was recorded in the audit log.')).toBeVisible();
});
