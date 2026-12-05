import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { STAFF_ROLES, staffCan, type StaffRole } from '@todo/shared';
import { useRegenerateBackupCodes, useStaff, useStaffAction } from '../api/admin';
import { Select } from '../components/Select';
import { TextField } from '../components/Field';
import { ErrorState, LoadingList, Spinner } from '../components/States';
import { useToast } from '../components/Toasts';
import { errorMessage } from '../lib/errors';
import { BackupCodes, FormError, Pill, useAction, useAdmin, useFmt } from './admin-bits';

function MySecurity() {
  const { t } = useTranslation();
  const regen = useRegenerateBackupCodes();
  const { act, error, busy } = useAction();
  const [codes, setCodes] = useState<string[] | null>(null);
  return (
    <section className="stack card" aria-labelledby="my-security">
      <h2 id="my-security" className="section-title">
        {t('admin.staff.mySecurity')}
      </h2>
      <p className="muted">{t('admin.staff.securityBody')}</p>
      {codes ? (
        <BackupCodes codes={codes} />
      ) : (
        <button
          type="button"
          className="btn btn--secondary btn--small"
          disabled={busy}
          onClick={() =>
            void act(() => regen.mutateAsync()).then((r) => r.ok && setCodes(r.value.backupCodes))
          }
        >
          {busy && <Spinner />}
          {t('admin.staff.newCodes')}
        </button>
      )}
      <FormError message={error} />
    </section>
  );
}

function Team() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const toast = useToast();
  const staff = useStaff(true);
  const action = useStaffAction();
  const { act, error, busy } = useAction();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StaffRole>('moderator');

  const grant = (e: FormEvent) => {
    e.preventDefault();
    void act(() => action.mutateAsync({ kind: 'grant', email: email.trim(), role })).then((r) => {
      if (r.ok) {
        setEmail('');
        toast(t('admin.staff.granted'));
      }
    });
  };

  return (
    <section className="stack card" aria-labelledby="team">
      <h2 id="team" className="section-title">
        {t('admin.staff.team')}
      </h2>
      {staff.isPending ? (
        <LoadingList rows={2} />
      ) : staff.isError ? (
        <ErrorState message={errorMessage(staff.error, t)} />
      ) : (
        <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {staff.data.map((s) => (
            <li
              key={s.userId}
              className="list-card__row row"
              style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
            >
              <span className="stack" style={{ gap: 2 }}>
                <span style={{ fontWeight: 600 }}>
                  {s.name} <Pill tone="accent">{t(`admin.roles.${s.role}`)}</Pill>
                  {!s.twoFactorEnabled && (
                    <>
                      {' '}
                      <Pill tone="alert">{t('admin.staff.no2fa')}</Pill>
                    </>
                  )}
                </span>
                <span className="meta">
                  {s.emailMasked}
                  {s.fixed
                    ? ` · ${t('admin.staff.fixed')}`
                    : s.grantedAt
                      ? ` · ${t('admin.staff.since', { date: fmt(s.grantedAt) })}`
                      : ''}
                </span>
              </span>
              {!s.fixed && (
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  disabled={busy}
                  onClick={() =>
                    void act(() => action.mutateAsync({ kind: 'revoke', userId: s.userId })).then(
                      (r) => r.ok && toast(t('admin.staff.removed')),
                    )
                  }
                >
                  {t('admin.staff.remove')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form className="row admin-inline-form" onSubmit={grant}>
        <TextField
          label={t('admin.staff.email')}
          hint={t('admin.staff.emailHint')}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="off"
        />
        <Select
          label={t('admin.staff.role')}
          value={role}
          onChange={setRole}
          options={STAFF_ROLES.map((r) => ({ value: r, label: t(`admin.roles.${r}`) }))}
        />
        <button
          type="submit"
          className="btn btn--primary btn--small"
          disabled={busy || !email.includes('@')}
        >
          {t('admin.staff.grant')}
        </button>
      </form>
      <p className="meta">{t('admin.staff.rolesHelp')}</p>
      <FormError message={error} />
    </section>
  );
}

export function AdminStaffPage() {
  const { me } = useAdmin();
  return (
    <div className="stack-lg" style={{ maxInlineSize: 760 }}>
      {staffCan(me.role, 'staff') && <Team />}
      <MySecurity />
    </div>
  );
}
