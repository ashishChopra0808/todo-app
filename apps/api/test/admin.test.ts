import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { auditLogs, comments, deletedAccounts, legalHolds, tasks, users } from '../src/db/schema';
import { runMaintenance } from '../src/jobs/maintenance';
import { totpCode, totpStep } from '../src/lib/totp';
import {
  adminSession,
  client,
  createGroup,
  joinByLink,
  latestMessage,
  latestOtp,
  meId,
  outboxMessages,
  ownerWithSession,
  signUpWithEmail,
  signUpWithPhone,
  useApp,
  type Client,
} from './helpers';

const OWNER = 'owner@example.com';
const ctx = useApp({ OWNER_EMAILS: OWNER });

/** Two people in a group, a task and a comment by Ravi. */
async function world() {
  const asha = await signUpWithEmail(ctx);
  const ravi = await signUpWithPhone(ctx);
  const g = await createGroup(asha);
  await joinByLink(asha, ravi, g.id);
  const task = (
    await asha.post('/api/v1/tasks', { title: 'Plan Diwali dinner', groupId: g.id })
  ).json();
  const comment = (
    await ravi.post(`/api/v1/tasks/${task.id}/comments`, { body: 'Something nasty' })
  ).json();
  return { asha, ravi, g, task, comment, ids: { asha: await meId(asha), ravi: await meId(ravi) } };
}

/** Owner grants `role` to a new account and gives it 2FA + a session. */
async function staffMember(owner: Client, email: string, role: 'moderator' | 'support') {
  const c = await signUpWithEmail(ctx, email, `${role} person`);
  const res = await owner.post('/api/v1/admin/staff', { email, role });
  expect(res.statusCode).toBe(201);
  const s = await adminSession(ctx, c);
  return { c, ...s };
}

const actions = async () =>
  (await ctx.deps.db.select({ a: auditLogs.action }).from(auditLogs)).map((r) => r.a);

describe('staff access', () => {
  it('is invisible to everyone else (404), even with a valid sign-in', async () => {
    const { asha } = await world();
    for (const path of [
      '/api/v1/admin/me',
      '/api/v1/admin/home',
      '/api/v1/admin/cases',
      '/api/v1/admin/audit',
    ])
      expect((await asha.get(path)).statusCode, path).toBe(404);
    expect((await asha.post('/api/v1/admin/2fa/setup')).statusCode).toBe(404);
    expect((await client(ctx).get('/api/v1/admin/me')).statusCode).toBe(401);
  });

  it('owner must set up 2FA, then enter a code; wrong codes are counted and paused', async () => {
    const o = await signUpWithEmail(ctx, OWNER, 'App Owner');
    expect((await o.get('/api/v1/admin/me')).json()).toMatchObject({
      role: 'owner',
      twoFactorEnabled: false,
      sessionExpiresAt: null,
    });
    expect((await o.get('/api/v1/admin/home')).json().error.code).toBe('two_factor_setup_required');

    const setup = (await o.post('/api/v1/admin/2fa/setup')).json();
    expect(setup.otpauthUrl).toMatch(
      /^otpauth:\/\/totp\/ToDo%20admin%3Aowner%40example\.com\?secret=/,
    );
    expect((await o.post('/api/v1/admin/2fa/confirm', { code: '000000' })).json().error.code).toBe(
      'invalid_otp',
    );
    const ok = await o.post('/api/v1/admin/2fa/confirm', {
      code: totpCode(setup.secret, totpStep()),
    });
    expect(ok.statusCode).toBe(200);
    const backup = ok.json().backupCodes as string[];
    expect(backup).toHaveLength(10);
    // Confirming starts the session.
    expect((await o.get('/api/v1/admin/home')).statusCode).toBe(200);
    // Setup can't be restarted once on (an attacker with the session can't swap the secret).
    expect((await o.post('/api/v1/admin/2fa/setup')).statusCode).toBe(409);

    // End the session: everything but the entry routes needs a code again.
    expect((await o.del('/api/v1/admin/session')).statusCode).toBe(204);
    expect((await o.get('/api/v1/admin/home')).json().error.code).toBe('admin_session_required');

    // The same TOTP code can't be used twice.
    const used = totpCode(setup.secret, totpStep());
    expect((await o.post('/api/v1/admin/session', { code: used })).json().error.code).toBe(
      'invalid_otp',
    );

    // A backup code works once.
    expect((await o.post('/api/v1/admin/session', { code: backup[0] })).statusCode).toBe(200);
    await o.del('/api/v1/admin/session');
    expect((await o.post('/api/v1/admin/session', { code: backup[0] })).json().error.code).toBe(
      'invalid_otp',
    );

    // Five wrong codes in a row → paused (two already counted above: the confirm and the reuse).
    let last;
    for (let i = 0; i < 5; i++) last = await o.post('/api/v1/admin/session', { code: '123456' });
    expect(last!.json().error.code).toBe('too_many_attempts');
    expect(await actions()).toEqual(
      expect.arrayContaining([
        'two_factor_enable',
        'admin_session_start',
        'admin_code_failed',
        'admin_backup_code_used',
      ]),
    );
  });

  it('the admin session ends after 8 hours even if used, and is tied to the sign-in session', async () => {
    const { c: o } = await ownerWithSession(ctx);
    const keys = await ctx.deps.redis.keys('adm:s:*');
    expect(keys).toHaveLength(1);
    const raw = JSON.parse((await ctx.deps.redis.get(keys[0]!))!);
    await ctx.deps.redis.set(
      keys[0]!,
      JSON.stringify({ ...raw, startedAt: Date.now() - 8 * 3600_000 - 1 }),
      'EX',
      60,
    );
    expect((await o.get('/api/v1/admin/home')).json().error.code).toBe('admin_session_required');

    // Same account, another browser: needs its own code.
    const other = client(ctx);
    await other.post('/api/auth/sign-in/email', { email: OWNER, password: 'mango-river-lamp-91' });
    expect((await other.get('/api/v1/admin/home')).json().error.code).toBe(
      'admin_session_required',
    );
  });

  it('sensitive actions need a fresh code (step-up)', async () => {
    const { ids } = await world();
    const { c: o, code } = await ownerWithSession(ctx);
    for (const k of await ctx.deps.redis.keys('adm:up:*')) await ctx.deps.redis.del(k);
    const reveal = await o.post(`/api/v1/admin/users/${ids.ravi}/reveal`);
    expect(reveal.json().error.code).toBe('step_up_required');
    expect(
      (await o.post('/api/v1/admin/step-up', { code: await code() })).json().stepUpUntil,
    ).toBeTruthy();
    expect((await o.post(`/api/v1/admin/users/${ids.ravi}/reveal`)).json()).toEqual({
      email: null,
      phoneNumber: '+919876543210',
    });
  });

  it('roles: moderators get reports, support gets accounts, only owners get legal, staff and the full audit log', async () => {
    const { ids } = await world();
    const { c: o } = await ownerWithSession(ctx);
    const mod = await staffMember(o, 'mod@example.com', 'moderator');
    const sup = await staffMember(o, 'sup@example.com', 'support');

    expect((await mod.c.get('/api/v1/admin/me')).json().role).toBe('moderator');
    expect((await mod.c.get('/api/v1/admin/reports')).statusCode).toBe(200);
    expect((await mod.c.get(`/api/v1/admin/users?q=${ids.ravi}`)).statusCode).toBe(403);
    expect((await mod.c.get('/api/v1/admin/legal-requests')).statusCode).toBe(403);
    expect((await mod.c.get('/api/v1/admin/staff')).statusCode).toBe(403);

    expect((await sup.c.get('/api/v1/admin/reports')).statusCode).toBe(403);
    expect((await sup.c.get(`/api/v1/admin/users?q=${ids.ravi}`)).statusCode).toBe(200);
    expect((await sup.c.get('/api/v1/admin/legal-requests')).statusCode).toBe(403);

    // Home only shows what the role covers.
    expect((await mod.c.get('/api/v1/admin/home')).json()).toMatchObject({ legal: null });
    expect((await sup.c.get('/api/v1/admin/home')).json()).toMatchObject({
      reports: null,
      legal: null,
    });
    expect((await o.get('/api/v1/admin/home')).json().legal).toEqual({
      open: 0,
      dueSoon: 0,
      overdue: 0,
    });

    // Audit log: non-owners see only their own actions.
    const modAudit = (await mod.c.get('/api/v1/admin/audit')).json().items as Array<{
      actor: { id: string };
    }>;
    expect(modAudit.length).toBeGreaterThan(0);
    expect(modAudit.every((e) => e.actor?.id === mod.userId)).toBe(true);
    const ownerAudit = (await o.get('/api/v1/admin/audit?action=staff_role_grant')).json().items;
    expect(ownerAudit).toHaveLength(2);

    const staff = (await o.get('/api/v1/admin/staff')).json();
    expect(staff.map((s: { role: string; fixed: boolean }) => [s.role, s.fixed])).toEqual([
      ['owner', true],
      ['moderator', false],
      ['support', false],
    ]);
    // The OWNER_EMAILS owner can't be removed, nobody removes themselves; a revoked role stops working.
    const ownerId = staff[0].userId;
    expect((await o.del(`/api/v1/admin/staff/${ownerId}`)).statusCode).toBe(403);
    expect((await o.del(`/api/v1/admin/staff/${mod.userId}`)).statusCode).toBe(204);
    expect((await mod.c.get('/api/v1/admin/reports')).statusCode).toBe(404);
  });

  it('Cloudflare Access: with it on, staff without a valid Access token get 404', async () => {
    // Covered here for the "no token / bad token" paths; the token check itself is unit-tested.
    const { createAdminGuard } = await import('../src/plugins/admin-guard');
    const o = await signUpWithEmail(ctx, OWNER, 'App Owner');
    const guard = createAdminGuard({
      requireUser: ctx.deps.requireUser,
      staff: ctx.deps.staff,
      verifyAccess: async (t) => (t === 'good' ? OWNER : t === 'other' ? 'x@y.z' : null),
    })({ session: false });
    const req = (header?: string) =>
      ({
        headers: {
          ...(header ? { 'cf-access-jwt-assertion': header } : {}),
          cookie: [...o.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        },
      }) as never;
    await expect(guard(req(), {} as never)).rejects.toMatchObject({ code: 'not_found' });
    await expect(guard(req('other'), {} as never)).rejects.toMatchObject({ code: 'not_found' });
    const ok = req('good') as { staffRole?: string };
    await guard(ok as never, {} as never);
    expect(ok.staffRole).toBe('owner');
  });
});

describe('support tools', () => {
  it('exact lookups only, masked; detail has no content; actions are logged and not on yourself', async () => {
    const { ids } = await world();
    const { c: o } = await ownerWithSession(ctx);
    expect((await o.get('/api/v1/admin/users?q=asha')).json()).toEqual([]);
    const found = (await o.get('/api/v1/admin/users?q=ASHA@example.com')).json();
    expect(found).toEqual([
      expect.objectContaining({ id: ids.asha, emailMasked: 'a***@example.com', phoneMasked: null }),
    ]);
    expect((await o.get('/api/v1/admin/users?q=98765%2043210')).json()[0]).toMatchObject({
      id: ids.ravi,
      phoneMasked: '+91********10',
    });
    const detail = (await o.get(`/api/v1/admin/users/${ids.ravi}`)).json();
    expect(detail).toMatchObject({
      counts: { groups: 1, sessions: 1, tasksCreated: 0 },
      actionable: true,
    });
    expect(JSON.stringify(detail)).not.toContain('Something nasty');

    // Lockout: unlock clears it.
    await ctx.deps.db
      .update(users)
      .set({ lockedUntil: new Date(Date.now() + 600_000) })
      .where(eq(users.id, ids.asha));
    await ctx.deps.redis.set(`signin:lock:${ids.asha}:abc`, '1', 'EX', 600);
    expect((await o.get(`/api/v1/admin/users/${ids.asha}`)).json().lockedUntil).toBeTruthy();
    expect((await o.post(`/api/v1/admin/users/${ids.asha}/unlock`)).statusCode).toBe(204);
    expect((await o.get(`/api/v1/admin/users/${ids.asha}`)).json().lockedUntil).toBeNull();
    expect(await ctx.deps.redis.exists(`signin:lock:${ids.asha}:abc`)).toBe(0);

    // Log out everywhere.
    const ravi = (await o.post(`/api/v1/admin/users/${ids.ravi}/revoke-sessions`)).json();
    expect(ravi.revoked).toBe(1);

    const self = await meId(o);
    expect((await o.post(`/api/v1/admin/users/${self}/revoke-sessions`)).statusCode).toBe(403);
    expect((await o.get(`/api/v1/admin/users/${self}`)).json().actionable).toBe(false);
    expect(await actions()).toEqual(
      expect.arrayContaining(['user_unlock', 'user_sessions_revoke']),
    );
  });

  it('group detail shows facts, never tasks', async () => {
    const { g } = await world();
    const { c: o } = await ownerWithSession(ctx);
    const res = (await o.get(`/api/v1/admin/groups/${g.id}`)).json();
    expect(res).toMatchObject({
      name: 'Sharma family',
      memberCount: 2,
      admins: [{ name: 'Asha Verma' }],
    });
    expect(JSON.stringify(res)).not.toContain('Diwali');
  });
});

describe('reports queue', () => {
  it('urgent first with a 24-hour due date; filters; detail logs the view and shows repeat reports', async () => {
    const { c: o } = await ownerWithSession(ctx);
    const { asha, ravi, task, comment, ids } = await world();
    const second = (
      await ravi.post(`/api/v1/tasks/${task.id}/comments`, { body: 'Another one' })
    ).json();
    await asha.post('/api/v1/reports', {
      targetType: 'comment',
      targetId: comment.id,
      reason: 'spam',
    });
    const urgent = (
      await asha.post('/api/v1/reports', {
        targetType: 'comment',
        targetId: second.id,
        reason: 'sexual',
      })
    ).json();
    const list = (await o.get('/api/v1/admin/reports')).json().items;
    expect(list.map((r: { priority: string }) => r.priority)).toEqual(['urgent', 'normal']);
    const due = new Date(list[0].dueAt).getTime() - new Date(list[0].createdAt).getTime();
    expect(Math.round(due / 3600_000)).toBe(24);
    expect((await o.get('/api/v1/admin/reports?priority=normal')).json().items).toHaveLength(1);
    expect((await o.get('/api/v1/admin/reports?overdue=true')).json().items).toHaveLength(0);

    const detail = (await o.get(`/api/v1/admin/reports/${urgent.id}`)).json();
    expect(detail.earlier).toHaveLength(1);
    expect(detail.earlier[0]).toMatchObject({ reason: 'spam', targetType: 'comment' });
    expect(detail.owner.id).toBe(ids.ravi);
    expect(await actions()).toContain('report_view');

    // Staff were told about the urgent one (owner's email).
    const mail = await latestMessage(ctx, OWNER);
    expect(mail.subject).toContain('Urgent report');
  });

  it('restore puts back content removed by mistake', async () => {
    const { asha, ravi, task, comment } = await world();
    const rep = (
      await asha.post('/api/v1/reports', {
        targetType: 'comment',
        targetId: comment.id,
        reason: 'spam',
      })
    ).json();
    const { c: o } = await ownerWithSession(ctx);
    expect((await o.post(`/api/v1/admin/content/comment/${comment.id}/restore`)).statusCode).toBe(
      409,
    );
    await o.post(`/api/v1/admin/reports/${rep.id}/resolve`, { action: 'remove' });
    const hidden = (await ravi.get(`/api/v1/tasks/${task.id}/comments`)).json().items[0];
    expect(hidden.removed).toBe(true);
    expect((await o.get(`/api/v1/admin/reports/${rep.id}`)).json().restorable).toBe(true);
    expect((await o.post(`/api/v1/admin/content/comment/${comment.id}/restore`)).statusCode).toBe(
      204,
    );
    const back = (await ravi.get(`/api/v1/tasks/${task.id}/comments`)).json().items[0];
    expect(back).toMatchObject({ removed: false, body: 'Something nasty' });
    const row = await ctx.deps.db.query.comments.findFirst({ where: eq(comments.id, comment.id) });
    expect(row?.purgeAfter).toBeNull();
    expect(await actions()).toContain('content_restore');
  });
});

describe('complaints and data requests (cases)', () => {
  it('a member complains about a comment: case + linked report, acknowledged by email, staff alerted', async () => {
    const { asha, comment } = await world();
    const { c: o } = await ownerWithSession(ctx);
    const res = await asha.post('/api/v1/grievances', {
      type: 'content_complaint',
      details: 'This comment insults me in our family group.',
      link: { targetType: 'comment', targetId: comment.id },
    });
    expect(res.statusCode).toBe(201);
    const { ref } = res.json();
    expect(ref).toMatch(/^G-\d{4}-\d{4}$/);
    const ack = await latestMessage(ctx, 'asha@example.com');
    expect(ack.subject).toContain(ref);
    expect(ack.text).toContain('/requests');

    const cases = (await o.get('/api/v1/admin/cases')).json().items;
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({
      ref,
      status: 'acknowledged',
      type: 'content_complaint',
      overdue: false,
    });
    const detail = (await o.get(`/api/v1/admin/cases/${cases[0].id}`)).json();
    expect(detail.links.map((l: { targetType: string }) => l.targetType).sort()).toEqual([
      'comment',
      'report',
    ]);
    expect(
      detail.links.find((l: { targetType: string }) => l.targetType === 'comment').label,
    ).toContain('Something nasty');
    const reports = (await o.get('/api/v1/admin/reports')).json().items;
    expect(reports[0].caseId).toBe(cases[0].id);
    expect(
      (await outboxMessages(ctx)).some((m) => m.to === OWNER && m.subject?.includes(ref)),
    ).toBe(true);
  });

  it('content cases go to moderators, data cases to support', async () => {
    const { asha } = await world();
    const { c: o } = await ownerWithSession(ctx);
    const mod = await staffMember(o, 'mod@example.com', 'moderator');
    const sup = await staffMember(o, 'sup@example.com', 'support');
    await asha.post('/api/v1/grievances', {
      type: 'content_complaint',
      details: 'Rude task title in our group.',
    });
    await asha.post('/api/v1/grievances', {
      type: 'data_access',
      details: 'Please send me all my data.',
    });
    const types = async (c: Client) =>
      (await c.get('/api/v1/admin/cases'))
        .json()
        .items.map((x: { type: string }) => x.type)
        .sort();
    expect(await types(o)).toEqual(['content_complaint', 'data_access']);
    expect(await types(mod.c)).toEqual(['content_complaint']);
    expect(await types(sup.c)).toEqual(['data_access']);
    const dataCase = (await sup.c.get('/api/v1/admin/cases')).json().items[0];
    expect((await mod.c.get(`/api/v1/admin/cases/${dataCase.id}`)).statusCode).toBe(404);
    // Data requests get 90 days.
    const days =
      (new Date(dataCase.resolveDueAt).getTime() - new Date(dataCase.createdAt).getTime()) / 864e5;
    expect(Math.round(days)).toBe(90);
    // Can only be assigned to someone who handles that kind of case.
    expect(
      (await o.patch(`/api/v1/admin/cases/${dataCase.id}`, { assignedTo: mod.userId })).statusCode,
    ).toBe(400);
    expect(
      (await o.patch(`/api/v1/admin/cases/${dataCase.id}`, { assignedTo: sup.userId })).json()
        .assignedTo.id,
    ).toBe(sup.userId);
  });

  it('reply → requester sees it; their answer reopens work; closing needs a resolution', async () => {
    const { asha } = await world();
    const { c: o } = await ownerWithSession(ctx);
    const { ref } = (
      await asha.post('/api/v1/grievances', {
        type: 'account',
        details: 'I cannot change my phone number.',
      })
    ).json();
    const id = (await o.get('/api/v1/admin/cases')).json().items[0].id;

    await o.post(`/api/v1/admin/cases/${id}/notes`, {
      body: 'Internal: probably the SMS template.',
    });
    const replied = (
      await o.post(`/api/v1/admin/cases/${id}/reply`, {
        body: 'Which number are you moving to?',
        status: 'waiting_on_requester',
      })
    ).json();
    expect(replied.status).toBe('waiting_on_requester');
    expect((await latestMessage(ctx, 'asha@example.com')).text).toContain(
      'Which number are you moving to?',
    );

    const mine = (await asha.get(`/api/v1/me/grievances/${ref}`)).json();
    expect(mine.messages).toEqual([
      expect.objectContaining({ from: 'team', body: 'Which number are you moving to?' }),
    ]);
    expect(JSON.stringify(mine)).not.toContain('Internal');

    await asha.post(`/api/v1/me/grievances/${ref}/messages`, { body: 'To +91 99999 00000' });
    expect((await o.get(`/api/v1/admin/cases/${id}`)).json().status).toBe('in_progress');

    const noReason = await o.patch(`/api/v1/admin/cases/${id}`, { status: 'resolved' });
    expect(noReason.json().error.fields).toEqual({ resolution: 'required' });
    const closed = (
      await o.patch(`/api/v1/admin/cases/${id}`, {
        status: 'resolved',
        resolution: 'Fixed the template.',
      })
    ).json();
    expect(closed).toMatchObject({ status: 'resolved', resolution: 'Fixed the template.' });
    expect(
      (await asha.post(`/api/v1/me/grievances/${ref}/messages`, { body: 'Thanks' })).statusCode,
    ).toBe(409);
    expect((await asha.get('/api/v1/me/grievances')).json()[0]).toMatchObject({
      ref,
      status: 'resolved',
    });
    // Someone else's case is invisible.
    const ravi = await signUpWithEmail(ctx, 'other@example.com', 'Other');
    expect((await ravi.get(`/api/v1/me/grievances/${ref}`)).statusCode).toBe(404);
  });

  it('signed out (or suspended): confirm the email with a code first', async () => {
    const anon = client(ctx);
    const body = {
      type: 'account',
      details: 'My account was suspended by mistake.',
      email: 'someone@example.com',
    };
    expect((await anon.post('/api/v1/grievances', body)).json().error.fields).toEqual({
      code: 'required',
    });
    expect(
      (await anon.post('/api/v1/grievances/email-code', { email: 'someone@example.com' }))
        .statusCode,
    ).toBe(204);
    const code = await latestOtp(ctx, 'someone@example.com');
    expect(
      (
        await anon.post('/api/v1/grievances', {
          ...body,
          code: code === '000000' ? '111111' : '000000',
        })
      ).json().error.code,
    ).toBe('invalid_otp');
    const ok = await anon.post('/api/v1/grievances', { ...body, code, name: 'Someone' });
    expect(ok.statusCode).toBe(201);
    // The code is used up.
    expect((await anon.post('/api/v1/grievances', { ...body, code })).json().error.code).toBe(
      'otp_expired',
    );
    const ack = await latestMessage(ctx, 'someone@example.com');
    expect(ack.subject).toContain(ok.json().ref);
    const { c: o } = await ownerWithSession(ctx);
    const item = (await o.get('/api/v1/admin/cases')).json().items[0];
    expect(item.requester).toEqual({
      userId: null,
      name: 'Someone',
      contactMasked: 's******@example.com',
    });
  });

  it('staff can enter a case from the grievance email; deadlines count from when it arrived', async () => {
    const { c: o } = await ownerWithSession(ctx);
    const received = new Date(Date.now() - 20 * 864e5).toISOString();
    const res = await o.post('/api/v1/admin/cases', {
      type: 'content_complaint',
      summary: 'Email from a non-user about a group name.',
      requesterEmail: 'outside@example.com',
      receivedAt: received,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      overdue: true,
      status: 'acknowledged',
      replyChannel: 'email',
    });
    expect((await o.get('/api/v1/admin/cases?overdue=true')).json().items).toHaveLength(1);
    expect((await latestMessage(ctx, 'outside@example.com')).subject).toContain(res.json().ref);
  });
});

describe('legal requests and holds', () => {
  async function request(o: Client, scope: Record<string, unknown>) {
    const res = await o.post('/api/v1/admin/legal-requests', {
      agency: 'Cyber Cell, Pune',
      agencyReference: 'CC/123/2026',
      legalBasis: 'Section 94 BNSS notice',
      receivedAt: new Date().toISOString(),
      scope,
      notes: 'Received by registered post',
    });
    expect(res.statusCode).toBe(201);
    return res.json();
  }

  it('owner only; reveal needs a fresh code', async () => {
    const { ids } = await world();
    const owner = await ownerWithSession(ctx);
    const o = owner.c;
    const mod = await staffMember(o, 'mod@example.com', 'moderator');
    expect((await mod.c.get('/api/v1/admin/legal-requests')).statusCode).toBe(403);
    const r = await request(o, { userIds: [ids.ravi] });
    expect(r).toMatchObject({
      ref: expect.stringMatching(/^L-\d{4}-\d{4}$/),
      notes: 'Received by registered post',
      status: 'open',
    });
    for (const k of await ctx.deps.redis.keys('adm:up:*')) await ctx.deps.redis.del(k);
    expect((await o.post(`/api/v1/admin/legal-requests/${r.id}/reveal`)).json().error.code).toBe(
      'step_up_required',
    );
    await o.post('/api/v1/admin/step-up', { code: await owner.code() });
    const data = (await o.post(`/api/v1/admin/legal-requests/${r.id}/reveal`)).json();
    expect(data.people).toHaveLength(1);
    expect(data.people[0].tasks).toBeUndefined(); // content only when the scope asks for it
    const closed = (
      await o.patch(`/api/v1/admin/legal-requests/${r.id}`, { status: 'fulfilled' })
    ).json();
    expect(closed.closedAt).toBeTruthy();
  });

  it('holds stop the purge; releasing lets it run; deleting a held account keeps its records', async () => {
    const { asha, ravi, task, comment, ids } = await world();
    const owner = await ownerWithSession(ctx);
    const o = owner.c;
    const r = await request(o, { userIds: [ids.ravi], includeContent: true });

    const reveal = (await o.post(`/api/v1/admin/legal-requests/${r.id}/reveal`)).json();
    expect(reveal.people[0]).toMatchObject({ name: 'Ravi Kumar', phoneNumber: '+919876543210' });
    expect(reveal.people[0].comments[0].body).toBe('Something nasty');
    expect(JSON.stringify(reveal)).not.toContain('asha@example.com');
    const exp = await o.post(`/api/v1/admin/legal-requests/${r.id}/export`);
    expect(exp.headers['content-disposition']).toContain(`${r.ref}.json`);

    const hold = await o.post('/api/v1/admin/legal-holds', {
      legalRequestId: r.id,
      targetType: 'user',
      targetId: ids.ravi,
    });
    expect(hold.statusCode).toBe(201);

    // Ravi deletes his comment, then his account; time passes beyond 180 days.
    await ravi.del(`/api/v1/comments/${comment.id}`);
    const del = await ravi.del('/api/v1/me', {
      confirm: 'DELETE',
      password: 'mango-river-lamp-91',
    });
    expect(del.statusCode).toBe(204);
    const copied = await ctx.deps.db.select().from(legalHolds);
    expect(copied.map((h) => h.targetType).sort()).toEqual(['comment', 'deleted_account', 'user']);

    const later = new Date(Date.now() + 400 * 864e5);
    await runMaintenance(ctx.deps.db, ctx.deps.storage, later);
    expect(
      await ctx.deps.db.query.comments.findFirst({ where: eq(comments.id, comment.id) }),
    ).toBeTruthy();
    expect(await ctx.deps.db.select().from(deletedAccounts)).toHaveLength(1);

    // Asha deletes the task Ravi commented on: the held comment keeps the task too.
    await asha.del(`/api/v1/tasks/${task.id}`);
    await runMaintenance(ctx.deps.db, ctx.deps.storage, later);
    expect(await ctx.deps.db.query.tasks.findFirst({ where: eq(tasks.id, task.id) })).toBeTruthy();

    for (const h of (await o.get(`/api/v1/admin/legal-requests/${r.id}`)).json().holds)
      expect((await o.del(`/api/v1/admin/legal-holds/${h.id}`)).statusCode).toBe(200);
    await runMaintenance(ctx.deps.db, ctx.deps.storage, later);
    expect(
      await ctx.deps.db.query.comments.findFirst({ where: eq(comments.id, comment.id) }),
    ).toBeUndefined();
    expect(
      await ctx.deps.db.query.tasks.findFirst({ where: eq(tasks.id, task.id) }),
    ).toBeUndefined();
    expect(await ctx.deps.db.select().from(deletedAccounts)).toHaveLength(0);
    expect(await actions()).toEqual(
      expect.arrayContaining([
        'legal_request_create',
        'legal_reveal',
        'legal_export',
        'legal_hold_set',
        'legal_hold_release',
      ]),
    );
  });
});

describe('audit log', () => {
  it('is append-only at the database level (account deletion still anonymises the actor)', async () => {
    const asha = await signUpWithEmail(ctx);
    const refused = async (q: Promise<unknown>) => {
      const err = await q.then(
        () => null,
        (e: { cause?: { message?: string } }) => e,
      );
      return err?.cause?.message ?? '';
    };
    expect(await refused(ctx.deps.db.execute(sql`UPDATE audit_logs SET action = 'x'`))).toMatch(
      /append-only/,
    );
    expect(await refused(ctx.deps.db.execute(sql`DELETE FROM audit_logs`))).toMatch(/append-only/);
    const before = (await ctx.deps.db.select().from(auditLogs)).length;
    expect(
      (await asha.del('/api/v1/me', { confirm: 'DELETE', password: 'mango-river-lamp-91' }))
        .statusCode,
    ).toBe(204);
    const rows = await ctx.deps.db.select().from(auditLogs);
    expect(rows.length).toBeGreaterThanOrEqual(before);
    expect(rows.every((r) => r.actorUserId === null)).toBe(true);
  });

  it('owner export: CSV, needs a fresh code, formulas neutralised', async () => {
    const { c: o } = await ownerWithSession(ctx);
    await ctx.deps.audit('login', { actorUserId: null, metadata: { note: '=HYPERLINK("x")' } });
    const res = await o.post('/api/v1/admin/audit/export', {});
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.body.split('\r\n')[0]).toBe(
      'time_utc,action,actor_id,actor_name,target_type,target_id,metadata,ip_hash,request_id',
    );
    expect(res.body).not.toContain('"={');
    expect(await actions()).toContain('audit_export');
    for (const k of await ctx.deps.redis.keys('adm:up:*')) await ctx.deps.redis.del(k);
    expect((await o.post('/api/v1/admin/audit/export', {})).json().error.code).toBe(
      'step_up_required',
    );
  });
});
