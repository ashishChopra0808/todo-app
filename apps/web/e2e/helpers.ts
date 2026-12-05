import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUTBOX = fileURLToPath(new URL('./.outbox', import.meta.url));
export const PASSWORD = 'mango-river-lamp-91';

export const uniqueEmail = (tag: string) =>
  `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
export const uniquePhone = () => `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

/** Polls the file outbox for the newest code sent to an email or phone. */
export async function otpFor(to: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const files = readdirSync(OUTBOX).sort().reverse();
    for (const f of files) {
      const m = JSON.parse(readFileSync(join(OUTBOX, f), 'utf8')) as {
        to: string;
        text: string;
        code?: string;
      };
      if (m.to === to) {
        const code = m.code ?? m.text.match(/\b(\d{6})\b/)?.[1];
        if (code) return code;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no OTP for ${to}`);
}

/** WCAG 2.2 AA checks with axe. */
export async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const summary = results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(summary, summary.join('\n')).toEqual([]);
}

export async function signUpByEmail(page: Page, email = uniqueEmail('user'), name = 'Asha Verma') {
  await page.goto('/sign-up');
  await page.getByRole('textbox', { name: 'Your name' }).fill(name);
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/verify/);
  // The email or phone number never goes in the address (history, error reports, analytics).
  expect(decodeURIComponent(page.url())).not.toMatch(/target=|@|\+91/);
  await page.getByLabel('6-digit code').fill(await otpFor(email));
  await expect(page).toHaveURL(/\/today/);
  return email;
}

/** Sign-up that doesn't assume where the app lands afterwards (e.g. back on an invite). */
export async function signUpAndVerify(page: Page, email: string, name: string) {
  await page.getByRole('textbox', { name: 'Your name' }).fill(name);
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/verify/);
  // The email or phone number never goes in the address (history, error reports, analytics).
  expect(decodeURIComponent(page.url())).not.toMatch(/target=|@|\+91/);
  await page.getByLabel('6-digit code').fill(await otpFor(email));
}

/**
 * A fresh authenticator code for a staff account: reads its 2FA secret from the e2e database
 * (as a phone app would hold it) and rewinds "last used" so codes can be reused within 30 s.
 */
export async function adminCode(email: string): Promise<string> {
  const pg = (await import('pg')).default;
  const { createCrypto } = await import('../../api/src/lib/crypto');
  const { totpCode, totpStep } = await import('../../api/src/lib/totp');
  const db = new pg.Client({
    connectionString:
      process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/todo_e2e',
  });
  await db.connect();
  try {
    for (let i = 0; i < 40; i++) {
      const res = await db.query<{ secret_encrypted: string; user_id: string }>(
        'SELECT t.secret_encrypted, t.user_id FROM staff_two_factor t JOIN users u ON u.id = t.user_id WHERE u.email = $1',
        [email.toLowerCase()],
      );
      const row = res.rows[0];
      if (row) {
        await db.query('UPDATE staff_two_factor SET last_step = 0 WHERE user_id = $1', [
          row.user_id,
        ]);
        const crypto = createCrypto({
          encryptionKey: Buffer.alloc(32, 3).toString('base64'),
          ipSalt: 'e2e-salt-e2e-salt',
        });
        return totpCode(crypto.decrypt(row.secret_encrypted), totpStep());
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`no 2FA secret for ${email}`);
  } finally {
    await db.end();
  }
}

/** Opens /admin as a staff member: sets up 2FA the first time, otherwise enters a code. */
export async function openAdmin(page: Page, email: string) {
  await page.goto('/admin');
  const setup = page.getByRole('heading', { name: 'Set up two-step verification' });
  const prompt = page.getByRole('heading', { name: 'Enter your code' });
  await expect(setup.or(prompt)).toBeVisible();
  if (await setup.isVisible()) {
    await expect(
      page.getByRole('img', { name: 'QR code for your authenticator app' }),
    ).toBeVisible();
    await page.getByLabel('6-digit code').fill(await adminCode(email));
    await page.getByRole('button', { name: 'Turn on' }).click();
    await expect(page.getByRole('heading', { name: 'Save your backup codes' })).toBeVisible();
    await page.getByRole('button', { name: "I've saved them" }).click();
  } else {
    await page.getByLabel('6-digit code').fill(await adminCode(email));
    await page.getByRole('button', { name: 'Continue' }).click();
  }
  await expect(page.getByRole('navigation', { name: 'Admin sections' })).toBeVisible();
}

/** Signs up the owner, or logs in if an earlier test (or the other device run) already did. */
export async function ownerPage(page: Page, email = 'owner@e2e.test') {
  await signUpByEmail(page, email, 'App Owner').catch(async () => {
    await page.goto('/sign-in');
    await page.getByRole('textbox', { name: 'Email' }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page).toHaveURL(/\/today/);
  });
  await openAdmin(page, email);
}
