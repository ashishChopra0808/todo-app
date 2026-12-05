import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { staffCan, type AdminReportDto } from '@todo/shared';
import {
  useAdminReport,
  useAdminReports,
  useResolveReport,
  useRestoreContent,
  useUserAction,
} from '../api/admin';
import { EmptyState, ErrorState, LoadingList, Spinner } from '../components/States';
import { useToast } from '../components/Toasts';
import { errorMessage } from '../lib/errors';
import { Due, FormError, Pill, useAction, useAdmin, useFmt } from './admin-bits';

type Status = 'open' | 'actioned' | 'dismissed';
export interface ReportsSearch {
  status?: string;
  report?: string;
  priority?: string;
  overdue?: string;
}

/** A snapshot/current record as label: value lines (plain text, never HTML). */
function Record({ data }: { data: Record<string, unknown> | null }) {
  const { t } = useTranslation();
  if (!data) return <p className="muted">{t('admin.purged')}</p>;
  const lines = Object.entries(data)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return <pre className="evidence">{lines.join('\n')}</pre>;
}

function Detail({ id, onClosed }: { id: string; onClosed: () => void }) {
  const { t } = useTranslation();
  const { me } = useAdmin();
  const fmt = useFmt();
  const toast = useToast();
  const report = useAdminReport(id);
  const resolve = useResolveReport();
  const restore = useRestoreContent();
  const ownerAction = useUserAction(report.data?.owner?.id ?? '');
  const { act, error, busy } = useAction();
  const [note, setNote] = useState('');
  const [alsoSuspend, setAlsoSuspend] = useState(false);

  if (report.isPending) return <LoadingList rows={4} />;
  if (report.isError) return <ErrorState message={errorMessage(report.error, t)} />;
  const r = report.data;
  const open = r.status === 'open';

  const decide = (action: 'remove' | 'dismiss') =>
    void act(() =>
      resolve.mutateAsync({
        id,
        action,
        suspendOwner: action === 'remove' && alsoSuspend,
        note: note || undefined,
      }),
    ).then((res) => {
      if (res.ok) {
        toast(t('admin.closed'));
        onClosed();
      }
    });

  return (
    <article className="card stack-lg" aria-labelledby="report-title">
      <header className="stack" style={{ gap: 4 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <h2 id="report-title" className="section-title">
            {t(`admin.targets.${r.targetType}`)} · {t(`report.reasons.${r.reason}`)}
          </h2>
          {r.priority === 'urgent' && <Pill tone="alert">{t('admin.urgent')}</Pill>}
          {open && <Due at={r.dueAt} />}
        </div>
        <p className="meta">
          {t('admin.reportedBy', { name: r.reporter?.name ?? '—' })} · {fmt(r.createdAt)}
          {r.group &&
            (r.group.kind === 'direct'
              ? ` · ${t('admin.privateChat')}`
              : ` · ${r.group.icon ?? ''} ${r.group.name}`)}
        </p>
        {r.sameTargetOpen > 1 && (
          <p className="meta" style={{ color: 'var(--color-alert)', fontWeight: 600 }}>
            {t('admin.sameTarget', { count: r.sameTargetOpen })}
          </p>
        )}
        {r.caseId && (
          <Link to="/admin/cases/$id" params={{ id: r.caseId }} className="meta">
            {t('admin.reports.partOfCase')}
          </Link>
        )}
      </header>
      {r.details && (
        <section className="stack">
          <h3 className="field__label">{t('admin.details')}</h3>
          <p className="evidence">{r.details}</p>
        </section>
      )}
      <section className="stack">
        <h3 className="field__label">{t('admin.snapshot')}</h3>
        <Record data={r.snapshot} />
      </section>
      <section className="stack">
        <h3 className="field__label">{t('admin.current')}</h3>
        <Record data={r.current} />
        {r.audio && (
          // eslint-disable-next-line jsx-a11y/media-has-caption -- a user's voice message; there is no transcript to caption it with
          <audio
            controls
            preload="none"
            src={r.audio.url}
            aria-label={t('admin.reports.recording')}
          />
        )}
        {r.restorable && (
          <button
            type="button"
            className="btn btn--secondary btn--small"
            disabled={restore.isPending}
            onClick={() =>
              void act(() =>
                restore.mutateAsync({
                  type: r.targetType as 'task' | 'comment' | 'group',
                  id: r.targetId,
                }),
              ).then((res) => res.ok && toast(t('admin.reports.restored')))
            }
          >
            {t('admin.reports.restore')}
          </button>
        )}
      </section>
      {r.context.length > 0 && (
        <section className="stack">
          <h3 className="field__label">{t('admin.context')}</h3>
          <ol className="activity">
            {r.context.map((c, i) => (
              <li key={i}>
                <span>
                  <strong>{c.label}:</strong> {c.text}
                </span>
                <time className="meta" dateTime={c.at}>
                  {fmt(c.at)}
                </time>
              </li>
            ))}
          </ol>
        </section>
      )}
      {r.earlier.length > 0 && (
        <section className="stack">
          <h3 className="field__label">
            {t('admin.reports.earlier', { count: r.earlier.length })}
          </h3>
          <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {r.earlier.map((e) => (
              <li key={e.id}>
                <Link
                  to="/admin/reports"
                  search={{ report: e.id, status: e.status === 'open' ? undefined : e.status }}
                  className="report-row"
                >
                  <span>
                    {t(`admin.targets.${e.targetType}`)} · {t(`report.reasons.${e.reason}`)}
                  </span>
                  <span className="meta">
                    {t(`admin.status.${e.status}`)} · {fmt(e.createdAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {r.owner && (
        <section className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span>
            <span className="field__label">{t('admin.owner')}: </span>
            {staffCan(me.role, 'users') ? (
              <Link to="/admin/users/$id" params={{ id: r.owner.id }}>
                {r.owner.name}
              </Link>
            ) : (
              r.owner.name
            )}
            {r.owner.suspended && <span className="badge-ok"> {t('admin.suspended')}</span>}
          </span>
          {r.owner.suspended && (
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={busy}
              onClick={() =>
                void act(() => ownerAction.mutateAsync({ kind: 'unsuspend' })).then(
                  (res) => res.ok && toast(t('admin.unsuspended')),
                )
              }
            >
              {t('admin.unsuspend')}
            </button>
          )}
        </section>
      )}
      <FormError message={error} />
      {open ? (
        <section className="stack">
          <label className="field__label" htmlFor="resolve-note">
            {t('admin.note')}
          </label>
          <textarea
            id="resolve-note"
            className="input"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {r.owner && r.targetType !== 'user' && !r.owner.suspended && (
            <label className="check">
              <input
                type="checkbox"
                checked={alsoSuspend}
                onChange={(e) => setAlsoSuspend(e.target.checked)}
              />
              <span>{t('admin.alsoSuspend', { name: r.owner.name })}</span>
            </label>
          )}
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              onClick={() => decide('remove')}
            >
              {busy && <Spinner />}
              {r.targetType === 'user' ? t('admin.suspendUser') : t('admin.remove')}
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => decide('dismiss')}
            >
              {t('admin.dismiss')}
            </button>
            {!r.caseId && (
              <Link to="/admin/cases/new" search={{ report: r.id }} className="btn btn--ghost">
                {t('admin.reports.openCase')}
              </Link>
            )}
          </div>
        </section>
      ) : (
        <p className="meta">
          {t(`admin.status.${r.status}`)}
          {r.resolvedAt && ` · ${fmt(r.resolvedAt)}`}
        </p>
      )}
    </article>
  );
}

export function AdminReportsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const fmt = useFmt();
  const search = useSearch({ strict: false }) as ReportsSearch;
  const status: Status =
    search.status === 'actioned' || search.status === 'dismissed' ? search.status : 'open';
  const priority = search.priority === 'urgent' ? 'urgent' : undefined;
  const overdue = search.overdue === '1' ? true : undefined;
  const list = useAdminReports({ status, priority, overdue });

  const tab = (s: Status) => ({ status: s === 'open' ? undefined : s });
  return (
    <div className="stack-lg">
      <nav aria-label={t('admin.tabs')} className="chips chips--scroll">
        {(['open', 'actioned', 'dismissed'] as const).map((s) => (
          <Link
            key={s}
            to="/admin/reports"
            search={tab(s)}
            className="chip-link"
            aria-current={status === s && !priority && !overdue ? 'page' : undefined}
          >
            {t(`admin.status.${s}`)}
          </Link>
        ))}
        <Link
          to="/admin/reports"
          search={{ priority: 'urgent' }}
          className="chip-link"
          aria-current={priority ? 'page' : undefined}
        >
          {t('admin.urgent')}
        </Link>
        <Link
          to="/admin/reports"
          search={{ overdue: '1' }}
          className="chip-link"
          aria-current={overdue ? 'page' : undefined}
        >
          {t('admin.overdue')}
        </Link>
      </nav>
      <div className="admin-grid">
        <section aria-label={t('admin.list')}>
          {list.isPending ? (
            <LoadingList rows={4} />
          ) : list.isError ? (
            <ErrorState message={errorMessage(list.error, t)} onRetry={() => void list.refetch()} />
          ) : list.data.items.length === 0 ? (
            <EmptyState icon="shield" title={t('admin.empty')} />
          ) : (
            <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {list.data.items.map((r: AdminReportDto) => (
                <li key={r.id}>
                  <Link
                    to="/admin/reports"
                    search={{ ...search, report: r.id }}
                    className="report-row"
                    aria-current={search.report === r.id ? 'true' : undefined}
                  >
                    <span style={{ fontWeight: 600 }}>
                      {r.priority === 'urgent' && <Pill tone="alert">{t('admin.urgent')}</Pill>}{' '}
                      {t(`admin.targets.${r.targetType}`)} · {t(`report.reasons.${r.reason}`)}
                    </span>
                    <span className="meta">
                      {fmt(r.createdAt)}
                      {r.sameTargetOpen > 1 &&
                        ` · ${t('admin.sameTarget', { count: r.sameTargetOpen })}`}
                    </span>
                    {r.status === 'open' && <Due at={r.dueAt} />}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-live="polite">
          {search.report ? (
            <Detail
              key={search.report}
              id={search.report}
              onClosed={() =>
                void navigate({ to: '/admin/reports', search: { ...search, report: undefined } })
              }
            />
          ) : (
            <p className="muted">{t('admin.pick')}</p>
          )}
        </section>
      </div>
    </div>
  );
}
