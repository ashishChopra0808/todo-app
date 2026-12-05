import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { staffCan, type StaffPermission } from '@todo/shared';
import {
  useAdminHome,
  useAdminMe,
  useConfirmTwoFactor,
  useEndAdminSession,
  useStartAdminSession,
  useTwoFactorSetup,
} from '../api/admin';
import { useMe } from '../api/queries';
import { ErrorState, LoadingList, Spinner } from '../components/States';
import { errorMessage } from '../lib/errors';
import { formatTime } from '../lib/format';
import { intlLocale } from '../lib/i18n';
import {
  AdminCtx,
  BackupCodes,
  CodeForm,
  FormError,
  QrCode,
  StepUpProvider,
  useAdminSessionWatch,
} from './admin-bits';
import { NotFoundPage } from './misc';

/** Search engines: never index the admin area (the server also sends X-Robots-Tag). */
function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
}

function TwoFactorSetup({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const setup = useTwoFactorSetup();
  const confirm = useConfirmTwoFactor();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = setup.mutate;
  useEffect(() => start(), [start]);

  if (codes)
    return (
      <section className="card stack-lg" aria-labelledby="tf-done">
        <h2 id="tf-done" className="section-title">
          {t('admin.twoFactor.backupTitle')}
        </h2>
        <BackupCodes codes={codes} />
        <button type="button" className="btn btn--primary" onClick={onDone}>
          {t('admin.twoFactor.saved')}
        </button>
      </section>
    );

  return (
    <section className="card stack-lg" aria-labelledby="tf-title">
      <h2 id="tf-title" className="section-title">
        {t('admin.twoFactor.title')}
      </h2>
      <p>{t('admin.twoFactor.intro')}</p>
      {setup.isPending && <LoadingList rows={2} />}
      {setup.isError && (
        <ErrorState message={errorMessage(setup.error, t)} onRetry={() => start()} />
      )}
      {setup.data && (
        <>
          <ol className="stack" style={{ paddingInlineStart: 20 }}>
            <li>{t('admin.twoFactor.step1')}</li>
            <li>
              {t('admin.twoFactor.step2')}
              <div className="qr-wrap">
                <QrCode text={setup.data.otpauthUrl} label={t('admin.twoFactor.qrLabel')} />
              </div>
              <p className="meta">
                {t('admin.twoFactor.manual')} <code className="secret">{setup.data.secret}</code>
              </p>
              <a className="btn btn--ghost btn--small" href={setup.data.otpauthUrl}>
                {t('admin.twoFactor.openApp')}
              </a>
            </li>
            <li>{t('admin.twoFactor.step3')}</li>
          </ol>
          <CodeForm
            label={t('admin.code.label')}
            submitLabel={t('admin.twoFactor.confirm')}
            allowBackup={false}
            pending={confirm.isPending}
            error={error}
            onSubmit={(code) =>
              confirm.mutate(code, {
                onSuccess: (r) => setCodes(r.backupCodes),
                onError: (err) => setError(errorMessage(err, t)),
              })
            }
          />
        </>
      )}
    </section>
  );
}

function CodePrompt() {
  const { t } = useTranslation();
  const start = useStartAdminSession();
  return (
    <section className="card stack-lg" aria-labelledby="code-title" style={{ maxInlineSize: 420 }}>
      <h2 id="code-title" className="section-title">
        {t('admin.code.title')}
      </h2>
      <p className="muted">{t('admin.code.body')}</p>
      <CodeForm
        label={t('admin.code.label')}
        submitLabel={t('admin.code.submit')}
        pending={start.isPending}
        error={start.error ? errorMessage(start.error, t) : null}
        onSubmit={(code) => start.mutate(code)}
      />
    </section>
  );
}

const NAV: Array<{ to: string; key: string; perm?: StaffPermission; exact?: boolean }> = [
  { to: '/admin', key: 'home', exact: true },
  { to: '/admin/reports', key: 'reports', perm: 'reports' },
  { to: '/admin/cases', key: 'cases', perm: 'cases' },
  { to: '/admin/users', key: 'users', perm: 'users' },
  { to: '/admin/legal', key: 'legal', perm: 'legal' },
  { to: '/admin/audit', key: 'audit' },
  { to: '/admin/staff', key: 'staff' },
];

/**
 * The admin area. Not linked anywhere in the app. Non-staff see "page not found"; staff set up
 * 2FA once, then enter a code to open an admin session (30 minutes idle, 8 hours at most).
 */
export function AdminLayout() {
  const { t } = useTranslation();
  useNoIndex();
  useAdminSessionWatch();
  const me = useAdminMe();
  const user = useMe();
  const end = useEndAdminSession();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const tz = user.data?.timeZone ?? 'Asia/Kolkata';
  const [, rerender] = useState(0);

  if (me.isPending) return <LoadingList rows={3} />;
  if (me.isError) return <NotFoundPage />;
  const m = me.data;

  let body;
  if (!m.twoFactorEnabled)
    body = <TwoFactorSetup onDone={() => void me.refetch().then(() => rerender((n) => n + 1))} />;
  else if (!m.sessionExpiresAt) body = <CodePrompt />;
  else
    body = (
      <AdminCtx.Provider value={{ me: m, tz }}>
        <StepUpProvider>
          <nav aria-label={t('admin.nav.label')} className="tabs admin-nav">
            {NAV.filter((n) => !n.perm || staffCan(m.role, n.perm)).map((n) => (
              <Link
                key={n.to}
                to={n.to}
                className="tab"
                aria-current={
                  (n.exact ? path === n.to || path === `${n.to}/` : path.startsWith(n.to))
                    ? 'page'
                    : undefined
                }
              >
                {t(`admin.nav.${n.key}`)}
              </Link>
            ))}
          </nav>
          <Outlet />
        </StepUpProvider>
      </AdminCtx.Provider>
    );

  return (
    <main id="main" className="page admin" style={{ maxInlineSize: 1200 }}>
      <header className="row admin-header">
        <h1 className="screen-title">{t('admin.title')}</h1>
        {m.sessionExpiresAt && (
          <div className="row" style={{ gap: 8 }}>
            <span className="meta">
              {t(`admin.roles.${m.role}`)} ·{' '}
              {t('admin.session.until', { time: formatTime(m.sessionExpiresAt, tz, intlLocale()) })}
            </span>
            <button
              type="button"
              className="btn btn--secondary btn--small"
              disabled={end.isPending}
              onClick={() => end.mutate()}
            >
              {end.isPending && <Spinner />}
              {t('admin.session.lock')}
            </button>
          </div>
        )}
      </header>
      {end.isError && <FormError message={errorMessage(end.error, t)} />}
      {body}
    </main>
  );
}

function Counter({
  to,
  label,
  value,
  tone,
  search,
}: {
  to: string;
  label: string;
  value: number;
  tone?: 'alert';
  search?: Record<string, unknown>;
}) {
  return (
    <Link
      to={to}
      search={search as never}
      className={`counter card${tone && value ? ' counter--alert' : ''}`}
    >
      <span className="counter__value">{value}</span>
      <span className="counter__label">{label}</span>
    </Link>
  );
}

export function AdminHomePage() {
  const { t } = useTranslation();
  const home = useAdminHome();
  if (home.isPending) return <LoadingList rows={3} />;
  if (home.isError)
    return <ErrorState message={errorMessage(home.error, t)} onRetry={() => void home.refetch()} />;
  const h = home.data;
  return (
    <div className="stack-lg">
      {h.reports && (
        <section className="stack" aria-labelledby="home-reports">
          <h2 id="home-reports" className="section-title">
            {t('admin.nav.reports')}
          </h2>
          <div className="counters">
            <Counter
              to="/admin/reports"
              search={{ priority: 'urgent' }}
              label={t('admin.home.urgentReports')}
              value={h.reports.urgent}
              tone="alert"
            />
            <Counter
              to="/admin/reports"
              search={{ overdue: '1' }}
              label={t('admin.home.overdueReports')}
              value={h.reports.overdue}
              tone="alert"
            />
            <Counter
              to="/admin/reports"
              label={t('admin.home.openReports')}
              value={h.reports.open}
            />
          </div>
        </section>
      )}
      {h.cases && (
        <section className="stack" aria-labelledby="home-cases">
          <h2 id="home-cases" className="section-title">
            {t('admin.nav.cases')}
          </h2>
          <div className="counters">
            <Counter
              to="/admin/cases"
              search={{ view: 'overdue' }}
              label={t('admin.home.overdueCases')}
              value={h.cases.overdue}
              tone="alert"
            />
            <Counter to="/admin/cases" label={t('admin.home.dueToday')} value={h.cases.dueToday} />
            <Counter
              to="/admin/cases"
              search={{ view: 'unassigned' }}
              label={t('admin.home.unassigned')}
              value={h.cases.unassigned}
            />
            <Counter to="/admin/cases" label={t('admin.home.openCases')} value={h.cases.open} />
          </div>
        </section>
      )}
      {h.legal && (
        <section className="stack" aria-labelledby="home-legal">
          <h2 id="home-legal" className="section-title">
            {t('admin.nav.legal')}
          </h2>
          <div className="counters">
            <Counter
              to="/admin/legal"
              label={t('admin.home.legalOverdue')}
              value={h.legal.overdue}
              tone="alert"
            />
            <Counter to="/admin/legal" label={t('admin.home.legalSoon')} value={h.legal.dueSoon} />
            <Counter to="/admin/legal" label={t('admin.home.legalOpen')} value={h.legal.open} />
          </div>
        </section>
      )}
      <p className="meta">{t('admin.home.privacy')}</p>
    </div>
  );
}
