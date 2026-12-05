import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { staffCan } from '@todo/shared';
import {
  useAdminGroup,
  useAdminUser,
  useAdminUserSearch,
  useRevealUser,
  useUserAction,
} from '../api/admin';
import { Dialog } from '../components/Dialog';
import { TextArea, TextField } from '../components/Field';
import { EmptyState, ErrorState, LoadingList, Spinner } from '../components/States';
import { useToast } from '../components/Toasts';
import { errorMessage } from '../lib/errors';
import { BackLink, Facts, FormError, Pill, useAction, useAdmin, useFmt } from './admin-bits';

export function AdminUsersPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const fmt = useFmt();
  const search = useSearch({ strict: false }) as { q?: string };
  const [text, setText] = useState(search.q ?? '');
  const q = search.q ?? '';
  const results = useAdminUserSearch(q);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void navigate({ to: '/admin/users', search: { q: text.trim() || undefined } });
  };

  return (
    <div className="stack-lg" style={{ maxInlineSize: 720 }}>
      <form className="row admin-inline-form" role="search" onSubmit={submit}>
        <TextField
          label={t('admin.users.search')}
          hint={t('admin.users.searchHint')}
          value={text}
          onChange={(e) => setText(e.target.value)}
          type="search"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="btn btn--primary" disabled={text.trim().length < 3}>
          {t('admin.users.find')}
        </button>
      </form>
      {q.length >= 3 &&
        (results.isPending ? (
          <LoadingList rows={2} />
        ) : results.isError ? (
          <ErrorState message={errorMessage(results.error, t)} />
        ) : results.data.length === 0 ? (
          <EmptyState
            icon="search"
            title={t('admin.users.none')}
            body={t('admin.users.noneBody')}
          />
        ) : (
          <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {results.data.map((u) => (
              <li key={u.id}>
                <Link to="/admin/users/$id" params={{ id: u.id }} className="report-row">
                  <span style={{ fontWeight: 600 }}>
                    {u.name} {u.suspended && <Pill tone="alert">{t('admin.suspended')}</Pill>}
                  </span>
                  <span className="meta">
                    {[u.emailMasked, u.phoneMasked].filter(Boolean).join(' · ')} ·{' '}
                    {t('admin.users.joined', { date: fmt(u.createdAt) })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

export function AdminUserPage() {
  const { t } = useTranslation();
  const { me } = useAdmin();
  const fmt = useFmt();
  const toast = useToast();
  const { id } = useParams({ strict: false }) as { id: string };
  const user = useAdminUser(id);
  const action = useUserAction(id);
  const reveal = useRevealUser(id);
  const { act, error, busy } = useAction();
  const [contact, setContact] = useState<{
    email: string | null;
    phoneNumber: string | null;
  } | null>(null);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [reason, setReason] = useState('');

  if (user.isPending) return <LoadingList rows={5} />;
  if (user.isError)
    return <ErrorState message={errorMessage(user.error, t)} onRetry={() => void user.refetch()} />;
  const u = user.data;
  const run = (
    kind: 'unlock' | 'revoke-sessions' | 'resend-verification' | 'unsuspend',
    done: string,
  ) => void act(() => action.mutateAsync({ kind })).then((r) => r.ok && toast(done));

  return (
    <div className="stack-lg" style={{ maxInlineSize: 820 }}>
      <BackLink to="/admin/users">{t('admin.nav.users')}</BackLink>
      <header className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <h2 className="section-title">{u.name}</h2>
        {u.suspended && <Pill tone="alert">{t('admin.suspended')}</Pill>}
        {u.lockedUntil && <Pill tone="alert">{t('admin.users.locked')}</Pill>}
        {u.staffRole && <Pill tone="accent">{t(`admin.roles.${u.staffRole}`)}</Pill>}
      </header>
      <Facts
        items={[
          [t('admin.users.email'), contact ? (contact.email ?? '—') : (u.emailMasked ?? '—')],
          [t('admin.users.phone'), contact ? (contact.phoneNumber ?? '—') : (u.phoneMasked ?? '—')],
          [
            t('admin.users.verified'),
            [
              u.emailVerified && t('admin.users.emailOk'),
              u.phoneVerified && t('admin.users.phoneOk'),
            ]
              .filter(Boolean)
              .join(', ') || t('admin.users.no'),
          ],
          [t('admin.users.joinedLabel'), fmt(u.createdAt)],
          [t('admin.users.lastActive'), fmt(u.lastActiveAt)],
          [t('admin.users.lockedUntil'), u.lockedUntil ? fmt(u.lockedUntil) : t('admin.users.no')],
          [t('admin.users.suspension'), u.suspensionReason ?? t('admin.users.no')],
          [
            t('admin.users.counts'),
            t('admin.users.countsValue', {
              groups: u.counts.groups,
              sessions: u.counts.sessions,
              tasks: u.counts.tasksCreated,
            }),
          ],
          [
            t('admin.users.reportsAgainst'),
            t('admin.users.reportsValue', {
              total: u.counts.reportsAgainst,
              open: u.counts.openReportsAgainst,
              by: u.counts.reportsBy,
            }),
          ],
        ]}
      />
      <p className="meta">{t('admin.users.noContent')}</p>

      {u.actionable ? (
        <section className="stack card" aria-labelledby="user-actions">
          <h3 id="user-actions" className="field__label">
            {t('admin.users.actions')}
          </h3>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {staffCan(me.role, 'reveal') && !contact && (
              <button
                type="button"
                className="btn btn--secondary btn--small"
                disabled={busy}
                onClick={() =>
                  void act(() => reveal.mutateAsync()).then((r) => r.ok && setContact(r.value))
                }
              >
                {t('admin.users.reveal')}
              </button>
            )}
            {u.lockedUntil && (
              <button
                type="button"
                className="btn btn--secondary btn--small"
                disabled={busy}
                onClick={() => run('unlock', t('admin.users.unlocked'))}
              >
                {t('admin.users.unlock')}
              </button>
            )}
            <button
              type="button"
              className="btn btn--secondary btn--small"
              disabled={busy || u.counts.sessions === 0}
              onClick={() => run('revoke-sessions', t('admin.users.signedOut'))}
            >
              {t('admin.users.signOut')}
            </button>
            {u.emailMasked && !u.emailVerified && (
              <button
                type="button"
                className="btn btn--secondary btn--small"
                disabled={busy}
                onClick={() => run('resend-verification', t('admin.users.codeSent'))}
              >
                {t('admin.users.resend')}
              </button>
            )}
            {u.suspended ? (
              <button
                type="button"
                className="btn btn--secondary btn--small"
                disabled={busy}
                onClick={() => run('unsuspend', t('admin.unsuspended'))}
              >
                {t('admin.unsuspend')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--danger btn--small"
                disabled={busy}
                onClick={() => setSuspendOpen(true)}
              >
                {t('admin.suspendUser')}
              </button>
            )}
          </div>
          {busy && <Spinner />}
          <FormError message={error} />
          {contact && <p className="meta">{t('admin.users.revealLogged')}</p>}
        </section>
      ) : (
        <p className="muted">{t('admin.users.self')}</p>
      )}

      {u.reportsAgainst.length > 0 && (
        <section className="stack">
          <h3 className="field__label">{t('admin.users.recentReports')}</h3>
          <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {u.reportsAgainst.map((r) => (
              <li key={r.id}>
                {staffCan(me.role, 'reports') ? (
                  <Link
                    to="/admin/reports"
                    search={{ report: r.id, status: r.status === 'open' ? undefined : r.status }}
                    className="report-row"
                  >
                    <span>
                      {t(`admin.targets.${r.targetType}`)} · {t(`report.reasons.${r.reason}`)}
                    </span>
                    <span className="meta">
                      {t(`admin.status.${r.status}`)} · {fmt(r.createdAt)}
                    </span>
                  </Link>
                ) : (
                  <span className="report-row">
                    <span>
                      {t(`admin.targets.${r.targetType}`)} · {t(`report.reasons.${r.reason}`)}
                    </span>
                    <span className="meta">
                      {t(`admin.status.${r.status}`)} · {fmt(r.createdAt)}
                    </span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {u.cases.length > 0 && (
        <section className="stack">
          <h3 className="field__label">{t('admin.nav.cases')}</h3>
          <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {u.cases.map((c) => (
              <li key={c.id}>
                <Link to="/admin/cases/$id" params={{ id: c.id }} className="report-row">
                  <span>
                    {c.ref} · {t(`cases.types.${c.type}`)}
                  </span>
                  <span className="meta">{t(`cases.status.${c.status}`)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Dialog
        open={suspendOpen}
        onClose={() => setSuspendOpen(false)}
        title={t('admin.users.suspendTitle', { name: u.name })}
        role="alertdialog"
      >
        <p className="muted">{t('admin.users.suspendBody')}</p>
        <TextArea
          label={t('admin.users.reason')}
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <FormError message={error} />
        <div className="row">
          <button
            type="button"
            className="btn btn--danger"
            disabled={busy || !reason.trim()}
            onClick={() =>
              void act(() => action.mutateAsync({ kind: 'suspend', reason })).then((r) => {
                if (r.ok) {
                  setSuspendOpen(false);
                  setReason('');
                  toast(t('admin.users.suspended'));
                }
              })
            }
          >
            {t('admin.suspendUser')}
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => setSuspendOpen(false)}>
            {t('common.cancel')}
          </button>
        </div>
      </Dialog>
    </div>
  );
}

export function AdminGroupPage() {
  const { t } = useTranslation();
  const { me } = useAdmin();
  const fmt = useFmt();
  const { id } = useParams({ strict: false }) as { id: string };
  const g = useAdminGroup(id);
  if (g.isPending) return <LoadingList rows={3} />;
  if (g.isError) return <ErrorState message={errorMessage(g.error, t)} />;
  const d = g.data;
  return (
    <div className="stack-lg" style={{ maxInlineSize: 720 }}>
      <header className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <h2 className="section-title">
          {d.kind === 'direct' ? t('admin.privateChat') : `${d.icon ?? ''} ${d.name}`}
        </h2>
        {d.removed && <Pill tone="alert">{t('admin.groups.removed')}</Pill>}
        {d.deleted && <Pill>{t('admin.groups.deleted')}</Pill>}
      </header>
      <Facts
        items={[
          [t('admin.groups.members'), String(d.memberCount)],
          [
            d.kind === 'direct' ? t('admin.groups.people') : t('admin.groups.admins'),
            d.admins.map((a, i) => (
              <span key={a.id}>
                {i > 0 && ', '}
                {staffCan(me.role, 'users') ? (
                  <Link to="/admin/users/$id" params={{ id: a.id }}>
                    {a.name}
                  </Link>
                ) : (
                  a.name
                )}
              </span>
            )),
          ],
          [t('admin.groups.created'), fmt(d.createdAt)],
        ]}
      />
      <p className="meta">{t('admin.groups.noTasks')}</p>
      {d.reports.length > 0 && (
        <section className="stack">
          <h3 className="field__label">{t('admin.nav.reports')}</h3>
          <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {d.reports.map((r) => (
              <li key={r.id} className="list-card__row">
                {staffCan(me.role, 'reports') ? (
                  <Link
                    to="/admin/reports"
                    search={{ report: r.id, status: r.status === 'open' ? undefined : r.status }}
                  >
                    {t(`admin.targets.${r.targetType}`)} · {t(`report.reasons.${r.reason}`)} ·{' '}
                    {t(`admin.status.${r.status}`)}
                  </Link>
                ) : (
                  <span>
                    {t(`admin.targets.${r.targetType}`)} · {t(`report.reasons.${r.reason}`)} ·{' '}
                    {t(`admin.status.${r.status}`)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
