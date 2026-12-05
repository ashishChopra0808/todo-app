import { useNavigate, useSearch } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { staffCan } from '@todo/shared';
import { downloadFile, useAudit, type AuditFilters } from '../api/admin';
import { TextField } from '../components/Field';
import { EmptyState, ErrorState, LoadingList } from '../components/States';
import { errorMessage } from '../lib/errors';
import { FormError, useAction, useAdmin, useFmt } from './admin-bits';

const iso = (v: string | undefined) => (v ? new Date(v).toISOString() : undefined);

export function AdminAuditPage() {
  const { t } = useTranslation();
  const { me } = useAdmin();
  const fmt = useFmt();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as AuditFilters;
  const [form, setForm] = useState({
    action: search.action ?? '',
    actor: search.actor ?? '',
    targetId: search.targetId ?? '',
    from: '',
    to: '',
  });
  const filters: AuditFilters = {
    action: search.action,
    actor: search.actor,
    targetType: search.targetType,
    targetId: search.targetId,
    from: search.from,
    to: search.to,
  };
  const list = useAudit(filters);
  const { act, error, busy } = useAction();
  const all = staffCan(me.role, 'audit_all');
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const apply = (e: FormEvent) => {
    e.preventDefault();
    void navigate({
      to: '/admin/audit',
      search: {
        action: form.action.trim().toLowerCase() || undefined,
        actor: form.actor.trim() || undefined,
        targetId: form.targetId.trim() || undefined,
        from: iso(form.from),
        to: iso(form.to),
      },
    });
  };

  return (
    <div className="stack-lg">
      <p className="muted">{all ? t('admin.audit.introOwner') : t('admin.audit.introOwn')}</p>
      <form className="admin-filters" onSubmit={apply}>
        <TextField
          label={t('admin.audit.action')}
          placeholder="content_remove"
          value={form.action}
          onChange={(e) => setForm({ ...form, action: e.target.value })}
          spellCheck={false}
        />
        {all && (
          <TextField
            label={t('admin.audit.actor')}
            value={form.actor}
            onChange={(e) => setForm({ ...form, actor: e.target.value })}
            spellCheck={false}
          />
        )}
        <TextField
          label={t('admin.audit.target')}
          value={form.targetId}
          onChange={(e) => setForm({ ...form, targetId: e.target.value })}
          spellCheck={false}
        />
        <TextField
          label={t('admin.audit.from')}
          type="datetime-local"
          value={form.from}
          onChange={(e) => setForm({ ...form, from: e.target.value })}
        />
        <TextField
          label={t('admin.audit.to')}
          type="datetime-local"
          value={form.to}
          onChange={(e) => setForm({ ...form, to: e.target.value })}
        />
        <div className="row" style={{ gap: 8, alignSelf: 'end' }}>
          <button type="submit" className="btn btn--primary btn--small">
            {t('admin.audit.apply')}
          </button>
          {all && (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              disabled={busy}
              onClick={() =>
                void act(() => downloadFile('/api/v1/admin/audit/export', filters, 'audit.csv'))
              }
            >
              {t('admin.audit.export')}
            </button>
          )}
        </div>
      </form>
      <FormError message={error} />
      {list.isPending ? (
        <LoadingList rows={5} />
      ) : list.isError ? (
        <ErrorState message={errorMessage(list.error, t)} onRetry={() => void list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon="list" title={t('admin.audit.empty')} />
      ) : (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling table must be reachable by keyboard (WCAG 2.1.1)
        <div className="table-wrap" tabIndex={0} role="region" aria-label={t('admin.nav.audit')}>
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">{t('admin.audit.when')}</th>
                <th scope="col">{t('admin.audit.action')}</th>
                <th scope="col">{t('admin.audit.actor')}</th>
                <th scope="col">{t('admin.audit.target')}</th>
                <th scope="col">{t('admin.audit.details')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id}>
                  <td>{fmt(e.createdAt)}</td>
                  <td>
                    <code>{e.action}</code>
                  </td>
                  <td>{e.actor ? e.actor.name || e.actor.id : '—'}</td>
                  <td>
                    {e.targetType ? (
                      <>
                        <span>{e.targetType}</span> <code className="id">{e.targetId}</code>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="admin-table__json">
                    {Object.keys(e.metadata).length ? JSON.stringify(e.metadata) : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.hasNextPage && (
        <button
          type="button"
          className="btn btn--secondary"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {t('admin.more')}
        </button>
      )}
    </div>
  );
}
