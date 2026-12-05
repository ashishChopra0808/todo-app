import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { HOLD_TARGETS, type LegalRequestDto } from '@todo/shared';
import {
  downloadFile,
  useCreateLegal,
  useLegalAction,
  useLegalList,
  useLegalRequest,
  useLegalReveal,
} from '../api/admin';
import { Select } from '../components/Select';
import { TextArea, TextField } from '../components/Field';
import { EmptyState, ErrorState, LoadingList, Spinner } from '../components/States';
import { useToast } from '../components/Toasts';
import { errorMessage, fieldErrors } from '../lib/errors';
import { BackLink, Due, Facts, FormError, Pill, useAction, useFmt } from './admin-bits';

const STATUSES = ['active', 'fulfilled', 'rejected', 'closed'] as const;
type ListStatus = (typeof STATUSES)[number];

export function AdminLegalPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const search = useSearch({ strict: false }) as { status?: string };
  const status: ListStatus = (STATUSES as readonly string[]).includes(search.status ?? '')
    ? (search.status as ListStatus)
    : 'active';
  const list = useLegalList(status);
  return (
    <div className="stack-lg">
      <p className="muted" style={{ maxInlineSize: 720 }}>
        {t('admin.legal.intro')}
      </p>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <nav aria-label={t('admin.legal.views')} className="chips chips--scroll">
          {STATUSES.map((s) => (
            <Link
              key={s}
              to="/admin/legal"
              search={{ status: s === 'active' ? undefined : s }}
              className="chip-link"
              aria-current={status === s ? 'page' : undefined}
            >
              {t(`admin.legal.status.${s}`)}
            </Link>
          ))}
        </nav>
        <Link to="/admin/legal/new" className="btn btn--primary btn--small">
          {t('admin.legal.new')}
        </Link>
      </div>
      {list.isPending ? (
        <LoadingList rows={3} />
      ) : list.isError ? (
        <ErrorState message={errorMessage(list.error, t)} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon="shield" title={t('admin.legal.empty')} />
      ) : (
        <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {list.data.items.map((r: LegalRequestDto) => (
            <li key={r.id}>
              <Link to="/admin/legal/$id" params={{ id: r.id }} className="report-row">
                <span style={{ fontWeight: 600 }}>
                  {r.ref} · {r.agency}
                </span>
                <span className="meta">
                  {r.agencyReference} · {t('admin.legal.receivedOn', { date: fmt(r.receivedAt) })}
                </span>
                <span className="row" style={{ gap: 8 }}>
                  {r.status === 'open' && r.dueAt && <Due at={r.dueAt} />}
                  {r.holds.some((h) => !h.releasedAt) && (
                    <Pill tone="accent">{t('admin.legal.onHold')}</Pill>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const ids = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function AdminNewLegalPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const create = useCreateLegal();
  const { act, error, busy } = useAction();
  const [f, setF] = useState({
    agency: '',
    agencyReference: '',
    legalBasis: '',
    receivedAt: '',
    dueAt: '',
    userIds: '',
    deletedAccountIds: '',
    groupIds: '',
    from: '',
    to: '',
    includeContent: false,
    notes: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const iso = (v: string) => (v ? new Date(v).toISOString() : null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setErrors({});
    void act(() =>
      create.mutateAsync({
        agency: f.agency,
        agencyReference: f.agencyReference,
        legalBasis: f.legalBasis,
        receivedAt: iso(f.receivedAt) ?? new Date().toISOString(),
        dueAt: iso(f.dueAt),
        scope: {
          userIds: ids(f.userIds),
          deletedAccountIds: ids(f.deletedAccountIds),
          groupIds: ids(f.groupIds),
          from: iso(f.from),
          to: iso(f.to),
          includeContent: f.includeContent,
        },
        notes: f.notes || undefined,
      }),
    ).then((r) => {
      if (r.ok) void navigate({ to: '/admin/legal/$id', params: { id: r.value.id } });
      else setErrors(fieldErrors(r.error, t));
    });
  };

  return (
    <form className="stack-lg" onSubmit={submit} style={{ maxInlineSize: 640 }} noValidate>
      <BackLink to="/admin/legal">{t('admin.nav.legal')}</BackLink>
      <h2 className="section-title">{t('admin.legal.newTitle')}</h2>
      <p className="muted">{t('admin.legal.newIntro')}</p>
      <TextField
        label={t('admin.legal.agency')}
        value={f.agency}
        onChange={set('agency')}
        error={errors.agency}
        required
      />
      <TextField
        label={t('admin.legal.reference')}
        value={f.agencyReference}
        onChange={set('agencyReference')}
        error={errors.agencyReference}
        required
      />
      <TextField
        label={t('admin.legal.basis')}
        hint={t('admin.legal.basisHint')}
        value={f.legalBasis}
        onChange={set('legalBasis')}
        error={errors.legalBasis}
        required
      />
      <TextField
        label={t('admin.legal.received')}
        type="datetime-local"
        value={f.receivedAt}
        onChange={set('receivedAt')}
        error={errors.receivedAt}
        required
      />
      <TextField
        label={t('admin.legal.due')}
        type="datetime-local"
        value={f.dueAt}
        onChange={set('dueAt')}
        error={errors.dueAt}
      />
      <fieldset className="stack">
        <legend className="field__label">{t('admin.legal.scope')}</legend>
        <p className="meta">{t('admin.legal.scopeHint')}</p>
        <TextArea
          label={t('admin.legal.userIds')}
          rows={2}
          value={f.userIds}
          onChange={set('userIds')}
          error={errors['scope.userIds'] ?? errors.scope}
          spellCheck={false}
        />
        <TextArea
          label={t('admin.legal.deletedIds')}
          rows={2}
          value={f.deletedAccountIds}
          onChange={set('deletedAccountIds')}
          spellCheck={false}
        />
        <TextArea
          label={t('admin.legal.groupIds')}
          rows={2}
          value={f.groupIds}
          onChange={set('groupIds')}
          spellCheck={false}
        />
        <TextField
          label={t('admin.legal.from')}
          type="datetime-local"
          value={f.from}
          onChange={set('from')}
        />
        <TextField
          label={t('admin.legal.to')}
          type="datetime-local"
          value={f.to}
          onChange={set('to')}
        />
        <label className="check">
          <input
            type="checkbox"
            checked={f.includeContent}
            onChange={(e) => setF({ ...f, includeContent: e.target.checked })}
          />
          <span>{t('admin.legal.includeContent')}</span>
        </label>
      </fieldset>
      <TextArea
        label={t('admin.legal.notes')}
        hint={t('admin.legal.notesHint')}
        rows={3}
        value={f.notes}
        onChange={set('notes')}
      />
      <FormError message={error} />
      <button type="submit" className="btn btn--primary" disabled={busy}>
        {busy && <Spinner />}
        {t('admin.legal.create')}
      </button>
    </form>
  );
}

export function AdminLegalDetailPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const toast = useToast();
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useLegalRequest(id);
  const action = useLegalAction(id);
  const reveal = useLegalReveal(id);
  const { act, error, busy } = useAction();
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [holdType, setHoldType] = useState<(typeof HOLD_TARGETS)[number]>('user');
  const [holdId, setHoldId] = useState('');

  if (q.isPending) return <LoadingList rows={4} />;
  if (q.isError) return <ErrorState message={errorMessage(q.error, t)} />;
  const r = q.data;
  const open = r.status === 'open';
  const activeHolds = r.holds.filter((h) => !h.releasedAt);

  return (
    <div className="stack-lg" style={{ maxInlineSize: 900 }}>
      <BackLink to="/admin/legal">{t('admin.nav.legal')}</BackLink>
      <header className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <h2 className="section-title">
          {r.ref} · {r.agency}
        </h2>
        <Pill tone={open ? 'alert' : 'ok'}>
          {t(`admin.legal.status.${r.status === 'open' ? 'active' : r.status}`)}
        </Pill>
        {open && r.dueAt && <Due at={r.dueAt} />}
      </header>
      <Facts
        items={[
          [t('admin.legal.reference'), r.agencyReference],
          [t('admin.legal.basis'), r.legalBasis],
          [t('admin.legal.received'), fmt(r.receivedAt)],
          [t('admin.legal.recordedBy'), `${r.createdBy?.name ?? '—'} · ${fmt(r.createdAt)}`],
          [
            t('admin.legal.scope'),
            t('admin.legal.scopeValue', {
              users: r.scope.userIds.length,
              deleted: r.scope.deletedAccountIds.length,
              groups: r.scope.groupIds.length,
            }) + (r.scope.includeContent ? ` · ${t('admin.legal.withContent')}` : ''),
          ],
          [
            t('admin.legal.period'),
            r.scope.from || r.scope.to
              ? `${fmt(r.scope.from)} – ${fmt(r.scope.to)}`
              : t('admin.legal.allTime'),
          ],
        ]}
      />
      {r.notes && <p className="evidence">{r.notes}</p>}

      <section className="stack card" aria-labelledby="legal-data">
        <h3 id="legal-data" className="field__label">
          {t('admin.legal.records')}
        </h3>
        <p className="meta">{t('admin.legal.recordsHint')}</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            disabled={busy}
            onClick={() =>
              void act(() => reveal.mutateAsync()).then((x) => x.ok && setData(x.value))
            }
          >
            {t('admin.legal.reveal')}
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            disabled={busy}
            onClick={() =>
              void act(() =>
                downloadFile(`/api/v1/admin/legal-requests/${id}/export`, {}, `${r.ref}.json`),
              )
            }
          >
            {t('admin.legal.export')}
          </button>
          {data && (
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => setData(null)}
            >
              {t('admin.legal.hide')}
            </button>
          )}
        </div>
        {data && (
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrolling block must be reachable by keyboard
          <pre className="evidence legal-data" tabIndex={0}>
            {JSON.stringify(data, null, 2)}
          </pre>
        )}
      </section>

      <section className="stack card" aria-labelledby="legal-holds">
        <h3 id="legal-holds" className="field__label">
          {t('admin.legal.holds')}
        </h3>
        <p className="meta">{t('admin.legal.holdsHint')}</p>
        {r.holds.length === 0 ? (
          <p className="muted">{t('admin.legal.noHolds')}</p>
        ) : (
          <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {r.holds.map((h) => (
              <li
                key={h.id}
                className="list-card__row row"
                style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}
              >
                <span>
                  {t(`admin.holdTargets.${h.targetType}`)} <code>{h.targetId}</code>
                  <span className="meta">
                    {' '}
                    ·{' '}
                    {h.releasedAt
                      ? t('admin.legal.releasedOn', { date: fmt(h.releasedAt) })
                      : t('admin.legal.since', { date: fmt(h.createdAt) })}
                  </span>
                </span>
                {!h.releasedAt && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    disabled={busy}
                    onClick={() =>
                      void act(() => action.mutateAsync({ kind: 'release', holdId: h.id })).then(
                        (x) => x.ok && toast(t('admin.legal.released')),
                      )
                    }
                  >
                    {t('admin.legal.release')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {open && (
          <form
            className="row admin-inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              void act(() =>
                action.mutateAsync({
                  kind: 'hold',
                  body: { targetType: holdType, targetId: holdId.trim() },
                }),
              ).then((x) => {
                if (x.ok) {
                  setHoldId('');
                  toast(t('admin.legal.held'));
                }
              });
            }}
          >
            <Select
              label={t('admin.legal.holdType')}
              value={holdType}
              onChange={setHoldType}
              options={HOLD_TARGETS.map((x) => ({ value: x, label: t(`admin.holdTargets.${x}`) }))}
            />
            <TextField
              label={t('admin.legal.holdId')}
              value={holdId}
              onChange={(e) => setHoldId(e.target.value)}
              spellCheck={false}
            />
            <button
              type="submit"
              className="btn btn--secondary btn--small"
              disabled={busy || holdId.trim().length < 30}
            >
              {t('admin.legal.addHold')}
            </button>
          </form>
        )}
      </section>

      <section className="stack card" aria-labelledby="legal-status">
        <h3 id="legal-status" className="field__label">
          {t('admin.legal.statusTitle')}
        </h3>
        {open && activeHolds.length > 0 && <p className="meta">{t('admin.legal.holdsStay')}</p>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {open ? (
            (['fulfilled', 'rejected', 'closed'] as const).map((s) => (
              <button
                key={s}
                type="button"
                className="btn btn--secondary btn--small"
                disabled={busy}
                onClick={() =>
                  void act(() => action.mutateAsync({ kind: 'update', body: { status: s } }))
                }
              >
                {t(`admin.legal.mark.${s}`)}
              </button>
            ))
          ) : (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              disabled={busy}
              onClick={() =>
                void act(() => action.mutateAsync({ kind: 'update', body: { status: 'open' } }))
              }
            >
              {t('admin.legal.reopen')}
            </button>
          )}
        </div>
      </section>
      <FormError message={error} />
    </div>
  );
}
