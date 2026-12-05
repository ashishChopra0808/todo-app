# Launch checklist (Phase 4)

What has to be true before ToDo goes public. Items marked **(you)** need an account, a decision
or a person; everything else is already in the code and checked by CI.

## 1. Accounts and settings (you)

- [ ] **Domain** bought and added to Cloudflare. Pages project uses it; Railway `APP_ORIGIN` matches.
- [ ] **Resend**: domain verified (SPF/DKIM). Until then email only reaches your own address.
- [ ] **MSG91 + DLT**: OTP template and invite template approved; `SMS_DRIVER=msg91`,
      `MSG91_OTP_TEMPLATE_ID`, `MSG91_INVITE_TEMPLATE_ID` set.
- [ ] **Web push keys** (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:<you>`) on the
      Railway `api` service. Generate once with `npx web-push generate-vapid-keys`; never change
      them (every device would have to turn push on again).
- [ ] **Google sign-in**: production redirect URI added in Google Cloud.
- [ ] **Sentry** DSNs set for web (`VITE_SENTRY_DSN`) and API (`SENTRY_DSN`).
- [ ] **OWNER_EMAILS** set to your account. Open `/admin` once and set up two-step verification with an
      authenticator app; keep the backup codes away from your phone.
- [ ] **Cloudflare Access** in front of the admin panel (free plan; needed before production, which
      refuses to start without it):
  1. Cloudflare dashboard → **Zero Trust** → choose a team name (e.g. `todo-app`). Plan: Free.
  2. **Access → Applications → Add an application → Self-hosted.** Name: `ToDo admin`. Add two
     public hostnames on your domain: path `admin` and path `api/v1/admin`.
  3. Policy: **Allow**, Include → **Emails** → your staff emails. Login method: one-time PIN.
  4. Copy the application's **Audience (AUD) tag** (Overview tab).
  5. Railway `api` variables: `ADMIN_REQUIRE_ACCESS=true`,
     `CF_ACCESS_TEAM_DOMAIN=<team>.cloudflareaccess.com`, `CF_ACCESS_AUD=<the tag>`.
  6. Check: in a private window, `/admin` asks for the Cloudflare email code first. Calling the
     Railway URL's `/api/v1/admin/me` directly returns 404.
- [ ] **Uptime monitor** on `https://<domain>/api/health` and `<railway url>/health/ready`.
      `/health/ready` also shows `version` (the deployed commit) and `ms.database` / `ms.redis`
      (should be under 10; higher means the database or Redis is in a different region).
- [ ] Separate **production** Railway environment and Pages project, with their own secrets
      (`APP_ENV=production`). Staging keeps `SMS_DRIVER=forward-email`, which production refuses.

## 2. Legal (you + a lawyer)

- [ ] Privacy policy, Terms and acceptable use reviewed by a lawyer (draft text under `legal` in
      `packages/i18n/src/locales/en.json` and `hi.json`, shown at `/legal/...`).
- [ ] Grievance officer named, with a working email (IT Rules 2021, DPDP Act). Put the name and email
      in `legal.grievance.officerValue` / `emailValue` (en + hi). Complaints sent there are entered in
      **Admin → Cases → New case**; the app and the grievance page create cases directly.
- [ ] Lawyer confirms the deadlines in `packages/shared/src/enums.ts` (`DEADLINES`), how long to keep
      closed cases and legal requests (`ADMIN.caseRetentionYears`, 3 years), and how to check a legal
      request is genuine before revealing anything.
- [ ] Hindi text reviewed by a native speaker (strings in `packages/i18n/src/locales/hi.json`).

## 3. Backups

- Daily `pg_dump` at 02:30 IST to a private R2 bucket: `.github/workflows/backup.yml`. It skips
  itself until these GitHub secrets exist: `BACKUP_DATABASE_URL`, `BACKUP_S3_ENDPOINT`,
  `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`.
- [ ] **(you)** Create the `todo-backups` bucket and an R2 token for it only. Add two lifecycle
      rules that delete objects after 30 days, one for the prefix `daily/` and one for
      `files-deleted/`. **Not** a rule for the whole bucket: that would delete the copy of every
      recording after 30 days. Add the secrets, then run the workflow once by hand
      (Actions → Daily database backup → Run workflow).
- [ ] **(you)** Recordings and photos: create a second R2 token with Object Read on the app's
      files bucket only, then add the secrets `FILES_S3_BUCKET`, `FILES_S3_ACCESS_KEY_ID` and
      `FILES_S3_SECRET_ACCESS_KEY`. The same workflow then copies new files to `files/` and moves
      files the app has deleted to `files-deleted/` (kept 30 days, so a mistake can be undone).
- [ ] **Restore drill** (do once before launch, then every few months):
  1. Download the newest `daily/todo-*.dump` from the bucket.
  2. Create an empty database (a new Railway Postgres, or locally).
  3. `pg_restore --no-owner --no-privileges -d "<empty database URL>" todo-<date>.dump`
  4. Point a staging API at it and sign in. (Checked locally on 24 Nov 2026: users, tasks and
     groups came back intact.)
- Recordings and photos live in R2, not the database. To restore them, copy `files/` (and, for
  something deleted by mistake, the file from `files-deleted/`) back into the app bucket, e.g.
  `aws s3 sync s3://todo-backups/files/ s3://<app bucket>/ --endpoint-url <R2 endpoint>`.

## 4. Quality gates (in CI on every push)

- Lint, types, 178 unit/API tests, 39 browser tests on a phone and a desktop screen with axe
  accessibility checks (light, dark, Hindi), Lighthouse (performance, accessibility, best
  practices), API Docker build.
- [ ] **(you)** Try the app with TalkBack (Android) or VoiceOver (iPhone) on the main flows,
      and on a cheap Android phone on a slow connection.

## 5. Known gaps (decided or deferred)

- **Speech-to-text** is not in the MVP (decision of 18 Nov). Voice notes have no transcript,
  so deaf or hard-of-hearing users can't follow voice-only messages. Recordings are labelled
  with who and how long; the `transcript` columns are ready for when a provider is added
  (Sarvam AI or Google Chirp 3 were the candidates).
- **iPhone push** only works after "Add to Home Screen" (an Apple rule). Settings explains this.
- **Offline**: text tasks, ticking done/undo and text comments queue offline; editing a task and
  recording need a connection (the app says so).
- **Simple mode** is switched on per person in Settings (a family member can do it on their
  phone). Admins can't switch it on for someone remotely.
- **People and groups are separate** (decision of 5 Dec), like WhatsApp. A message to a person
  goes to a private space only the two of them see (`groups.kind = 'direct'`, hidden from group
  lists, never managed or invited to). You can only message people you share a real group with;
  if that stops, the chat stays readable but nothing new can be sent. A message to a group is for
  everyone in it. In the full app, private chats are under Groups → People.

## 6. Beta metrics

`DATABASE_URL=<read-only URL> pnpm --filter @todo/api metrics` prints the last 8 weeks: active
people, groups with real sharing, tasks per person, share of voice tasks, share done, sign-ups and
Day-7 return. Demo accounts are left out. Use a read-only database user.
