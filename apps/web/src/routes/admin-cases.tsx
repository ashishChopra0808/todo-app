import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CASE_LINK_TARGETS,
  CASE_STATUSES,
  CLOSED_CASE_STATUSES,
  caseTypesFor,
  staffCan,
  staffSeesCaseType,
  type CaseDetailDto,
  type CaseStatus,
  type CaseSummaryDto,
  type CaseType,
} from '@todo/shared';
import i18n from 'i18next';
import {
  useAdminCase,
  useAdminCases,
  useCaseAction,
  useCreateCase,
  useStaff,
  type CaseFilters,
} from '../api/admin';
import { useMe } from '../api/queries';
import { Select } from '../components/Select';
import { TextArea, TextField } from '../components/Field';
import { EmptyState, ErrorState, LoadingList, Spinner } from '../components/States';
import { useToast } from '../components/Toasts';
import { errorMessage, fieldErrors } from '../lib/errors';
import { BackLink, Due, Facts, FormError, Pill, useAction, useAdmin, useFmt } from './admin-bits';

export interface CasesSearch {
  view?: string;
  type?: string;
}
const VIEWS = ['open', 'overdue', 'mine', 'unassigned', 'closed'] as const;
type View = (typeof VIEWS)[number];

const filtersFor = (view: View, type?: CaseType): CaseFilters => ({
  status: view === 'closed' ? 'closed' : 'open',
  overdue: view === 'overdue' || undefined,
  assignee: view === 'mine' ? 'me' : view === 'unassigned' ? 'none' : undefined,
  type,
});

const isClosed = (s: CaseStatus) => CLOSED_CASE_STATUSES.includes(s);
const statusTone = (s: CaseStatus) => (isClosed(s) ? 'ok' : s === 'new' ? 'alert' : 'neutral');

function CaseRow({ c }: { c: CaseSummaryDto }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (
    <Link to="/admin/cases/$id" params={{ id: c.id }} className="report-row">
      <span className="row" style={{ gap: 6, flexWrap: 'wrap', fontWeight: 600 }}>
        <span>{c.ref}</span>
        <span>· {t(`cases.types.${c.type}`)}</span>
        {c.priority === 'urgent' && <Pill tone="alert">{t('admin.urgent')}</Pill>}
        <Pill tone={statusTone(c.status)}>{t(`cases.status.${c.status}`)}</Pill>
      </span>
      <span className="meta clamp-2">{c.summary}</span>
      <span className="row meta" style={{ gap: 8, flexWrap: 'wrap' }}>
        <span>
          {c.requester.name ?? c.requester.contactMasked ?? t('admin.cases.unknownRequester')} ·{' '}
          {fmt(c.createdAt)}
        </span>
        {c.assignedTo && <span>→ {c.assignedTo.name}</span>}
        {!c.acknowledgedAt && !isClosed(c.status) && (
          <Due at={c.ackDueAt} label={t('admin.cases.ackDue')} />
        )}
        <Due at={isClosed(c.status) ? c.resolvedAt : c.resolveDueAt} closed={isClosed(c.status)} />
      </span>
    </Link>
  );
}

export function AdminCasesPage() {
  const { t } = useTranslation();
  const { me } = useAdmin();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as CasesSearch;
  const view: View = (VIEWS as readonly string[]).includes(search.view ?? '')
    ? (search.view as View)
    : 'open';
  const types = caseTypesFor(me.role);
  const type = types.includes(search.type as CaseType) ? (search.type as CaseType) : undefined;
  const list = useAdminCases(filtersFor(view, type));
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="stack-lg">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <nav aria-label={t('admin.cases.views')} className="chips chips--scroll">
          {VIEWS.map((v) => (
            <Link
              key={v}
              to="/admin/cases"
              search={{ view: v === 'open' ? undefined : v, type }}
              className="chip-link"
              aria-current={view === v ? 'page' : undefined}
            >
              {t(`admin.cases.view.${v}`)}
            </Link>
          ))}
        </nav>
        <div className="row" style={{ gap: 8 }}>
          <Select
            label={t('admin.cases.type')}
            hideLabel
            variant="pill"
            value={type ?? 'all'}
            onChange={(v) =>
              void navigate({
                to: '/admin/cases',
                search: { view: search.view, type: v === 'all' ? undefined : v },
              })
            }
            options={[
              { value: 'all', label: t('admin.cases.allTypes') },
              ...types.map((x) => ({ value: x, label: t(`cases.types.${x}`) })),
            ]}
          />
          <Link to="/admin/cases/new" className="btn btn--primary btn--small">
            {t('admin.cases.new')}
          </Link>
        </div>
      </div>
      {list.isPending ? (
        <LoadingList rows={4} />
      ) : list.isError ? (
        <ErrorState message={errorMessage(list.error, t)} onRetry={() => void list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon="message" title={t('admin.cases.empty')} />
      ) : (
        <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {items.map((c) => (
            <li key={c.id}>
              <CaseRow c={c} />
            </li>
          ))}
        </ul>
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

/* ── Detail ── */

const TEMPLATES = [
  'received',
  'needInfo',
  'removed',
  'noAction',
  'dataExport',
  'dataErasure',
  'done',
] as const;

function ReplyBox({ c }: { c: CaseDetailDto }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const action = useCaseAction(c.id);
  const toast = useToast();
  const { act, error, busy } = useAction();
  const [body, setBody] = useState('');
  const [then, setThen] = useState<'keep' | CaseStatus>('keep');
  const lang = c.requesterLocale === 'hi' ? 'hi' : 'en';
  const fixed = i18n.getFixedT(lang);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act(() =>
      action.mutateAsync({
        kind: 'reply',
        body: { body, status: then === 'keep' ? undefined : then },
      }),
    ).then((r) => {
      if (r.ok) {
        setBody('');
        setThen('keep');
        toast(t('admin.cases.replied'));
      }
    });
  };
  return (
    <form className="stack card" onSubmit={submit} aria-labelledby="reply-title">
      <h3 id="reply-title" className="field__label">
        {t('admin.cases.replyTitle', {
          channel: t(`admin.cases.channel.${c.replyChannel}`),
          lang: lang === 'hi' ? 'हिन्दी' : 'English',
        })}
      </h3>
      <Select
        label={t('admin.cases.template')}
        value="none"
        onChange={(k) => {
          if (k !== 'none')
            setBody(fixed(`grievanceTemplates.${k}`, { ref: c.ref, date: fmt(c.resolveDueAt) }));
        }}
        options={[
          { value: 'none', label: t('admin.cases.pickTemplate') },
          ...TEMPLATES.map((k) => ({ value: k, label: t(`admin.cases.templates.${k}`) })),
        ]}
      />
      <TextArea
        label={t('admin.cases.message')}
        rows={6}
        maxLength={4000}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        lang={lang}
      />
      <Select
        label={t('admin.cases.afterReply')}
        value={then}
        onChange={(v) => setThen(v)}
        options={[
          { value: 'keep', label: t('admin.cases.keepStatus') },
          { value: 'waiting_on_requester', label: t('cases.status.waiting_on_requester') },
          { value: 'resolved', label: t('cases.status.resolved') },
          { value: 'rejected', label: t('cases.status.rejected') },
        ]}
      />
      <FormError message={error} />
      <button type="submit" className="btn btn--primary" disabled={busy || !body.trim()}>
        {busy && <Spinner />}
        {t('admin.cases.send')}
      </button>
    </form>
  );
}

function StatusBox({ c }: { c: CaseDetailDto }) {
  const { t } = useTranslation();
  const { me } = useAdmin();
  const action = useCaseAction(c.id);
  const staff = useStaff(staffCan(me.role, 'staff'));
  const toast = useToast();
  const { act, error, busy } = useAction();
  const [status, setStatus] = useState<CaseStatus>(c.status);
  const [resolution, setResolution] = useState(c.resolution ?? '');
  const closing = isClosed(status);
  const myId = useMe().data?.id;

  const save = (body: Parameters<typeof action.mutateAsync>[0]) =>
    void act(() => action.mutateAsync(body)).then((r) => r.ok && toast(t('admin.saved')));

  return (
    <section className="stack card" aria-labelledby="status-title">
      <h3 id="status-title" className="field__label">
        {t('admin.cases.handle')}
      </h3>
      {staff.data ? (
        <Select
          label={t('admin.cases.assignee')}
          value={c.assignedTo?.id ?? 'none'}
          onChange={(v) => save({ kind: 'update', body: { assignedTo: v === 'none' ? null : v } })}
          options={[
            { value: 'none', label: t('admin.cases.nobody') },
            ...staff.data
              .filter((s) => staffSeesCaseType(s.role, c.type))
              .map((s) => ({
                value: s.userId,
                label: `${s.name} (${t(`admin.roles.${s.role}`)})`,
              })),
          ]}
        />
      ) : (
        <p className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span>
            {t('admin.cases.assignee')}: {c.assignedTo?.name ?? t('admin.cases.nobody')}
          </span>
          {myId && c.assignedTo?.id !== myId && (
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={busy}
              onClick={() => save({ kind: 'update', body: { assignedTo: myId } })}
            >
              {t('admin.cases.assignMe')}
            </button>
          )}
          {myId && c.assignedTo?.id === myId && (
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={busy}
              onClick={() => save({ kind: 'update', body: { assignedTo: null } })}
            >
              {t('admin.cases.unassign')}
            </button>
          )}
        </p>
      )}
      <Select
        label={t('admin.cases.status')}
        value={status}
        onChange={(v) => setStatus(v)}
        options={CASE_STATUSES.map((s) => ({ value: s, label: t(`cases.status.${s}`) }))}
      />
      {(closing || c.resolution) && (
        <TextArea
          label={t('admin.cases.resolution')}
          hint={t('admin.cases.resolutionHint')}
          rows={3}
          maxLength={2000}
          value={resolution}
          onChange={(e) => setResolution(e.target.value)}
        />
      )}
      <FormError message={error} />
      <button
        type="button"
        className="btn btn--secondary"
        disabled={busy || (status === c.status && resolution === (c.resolution ?? ''))}
        onClick={() => save({ kind: 'update', body: { status, resolution: resolution || null } })}
      >
        {t('admin.save')}
      </button>
    </section>
  );
}

function NoteBox({ id }: { id: string }) {
  const { t } = useTranslation();
  const action = useCaseAction(id);
  const { act, error, busy } = useAction();
  const [body, setBody] = useState('');
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => action.mutateAsync({ kind: 'note', body: { body } })).then(
          (r) => r.ok && setBody(''),
        );
      }}
    >
      <TextArea
        label={t('admin.cases.note')}
        hint={t('admin.cases.noteHint')}
        rows={2}
        maxLength={4000}
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <FormError message={error} />
      <button
        type="submit"
        className="btn btn--secondary btn--small"
        disabled={busy || !body.trim()}
      >
        {t('admin.cases.addNote')}
      </button>
    </form>
  );
}

function LinkBox({ id }: { id: string }) {
  const { t } = useTranslation();
  const action = useCaseAction(id);
  const { act, error, busy } = useAction();
  const [type, setType] = useState<(typeof CASE_LINK_TARGETS)[number]>('report');
  const [target, setTarget] = useState('');
  return (
    <form
      className="row admin-inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() =>
          action.mutateAsync({ kind: 'link', body: { targetType: type, targetId: target.trim() } }),
        ).then((r) => r.ok && setTarget(''));
      }}
    >
      <Select
        label={t('admin.cases.linkType')}
        value={type}
        onChange={setType}
        options={CASE_LINK_TARGETS.map((x) => ({ value: x, label: t(`admin.linkTargets.${x}`) }))}
      />
      <TextField
        label={t('admin.cases.linkId')}
        value={target}
        onChange={(e) => setTarget(e.target.value)}
        spellCheck={false}
      />
      <button
        type="submit"
        className="btn btn--secondary btn--small"
        disabled={busy || target.trim().length < 30}
      >
        {t('admin.cases.addLink')}
      </button>
      <FormError message={error} />
    </form>
  );
}

export function AdminCasePage() {
  const { t } = useTranslation();
  const { me } = useAdmin();
  const fmt = useFmt();
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useAdminCase(id);
  if (q.isPending) return <LoadingList rows={5} />;
  if (q.isError)
    return <ErrorState message={errorMessage(q.error, t)} onRetry={() => void q.refetch()} />;
  const c = q.data;
  const closed = isClosed(c.status);

  return (
    <div className="stack-lg">
      <BackLink to="/admin/cases">{t('admin.nav.cases')}</BackLink>
      <header className="stack" style={{ gap: 6 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <h2 className="section-title">
            {c.ref} · {t(`cases.types.${c.type}`)}
          </h2>
          {c.priority === 'urgent' && <Pill tone="alert">{t('admin.urgent')}</Pill>}
          <Pill tone={statusTone(c.status)}>{t(`cases.status.${c.status}`)}</Pill>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {!c.acknowledgedAt && !closed && <Due at={c.ackDueAt} label={t('admin.cases.ackDue')} />}
          <Due
            at={closed ? c.resolvedAt : c.resolveDueAt}
            closed={closed}
            label={closed ? t('admin.cases.resolvedAt') : t('admin.cases.resolveDue')}
          />
        </div>
      </header>
      <div className="admin-grid admin-grid--wide">
        <div className="stack-lg">
          <Facts
            items={[
              [
                t('admin.cases.requester'),
                c.requester.userId && staffCan(me.role, 'users') ? (
                  <Link to="/admin/users/$id" params={{ id: c.requester.userId }}>
                    {c.requester.name ?? c.requester.userId}
                  </Link>
                ) : (
                  [c.requester.name, c.requester.contactMasked].filter(Boolean).join(' · ') ||
                  t('admin.cases.unknownRequester')
                ),
              ],
              [t('admin.cases.source'), t(`admin.cases.sources.${c.source}`)],
              [t('admin.cases.received'), fmt(c.createdAt)],
              [
                t('admin.cases.acknowledged'),
                c.acknowledgedAt ? fmt(c.acknowledgedAt) : t('admin.cases.notYet'),
              ],
              [t('admin.cases.replyBy'), t(`admin.cases.channel.${c.replyChannel}`)],
            ]}
          />
          <section className="stack">
            <h3 className="field__label">{t('admin.cases.summary')}</h3>
            <p className="evidence">{c.summary}</p>
          </section>
          <section className="stack">
            <h3 className="field__label">{t('admin.cases.links')}</h3>
            {c.links.length === 0 ? (
              <p className="muted">{t('admin.cases.noLinks')}</p>
            ) : (
              <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {c.links.map((l) => (
                  <li key={l.id} className="list-card__row stack" style={{ gap: 2 }}>
                    {l.reportId && staffCan(me.role, 'reports') ? (
                      <Link to="/admin/reports" search={{ report: l.reportId }}>
                        {l.label}
                      </Link>
                    ) : l.targetType === 'user' && staffCan(me.role, 'users') ? (
                      <Link to="/admin/users/$id" params={{ id: l.targetId }}>
                        {l.label}
                      </Link>
                    ) : l.targetType === 'group' ? (
                      <Link to="/admin/groups/$id" params={{ id: l.targetId }}>
                        {l.label}
                      </Link>
                    ) : (
                      <span>{l.label}</span>
                    )}
                    {l.detail && <span className="meta">{l.detail}</span>}
                  </li>
                ))}
              </ul>
            )}
            <LinkBox id={c.id} />
          </section>
          <section className="stack" aria-labelledby="timeline">
            <h3 id="timeline" className="field__label">
              {t('admin.cases.timeline')}
            </h3>
            <ol className="activity">
              {c.events.length === 0 && <li className="muted">{t('admin.cases.noEvents')}</li>}
              {c.events.map((e) => (
                <li key={e.id} className={`case-event case-event--${e.type}`}>
                  <span>
                    <strong>
                      {e.type === 'requester_message'
                        ? t('admin.cases.requester')
                        : (e.actor?.name ?? '—')}
                      {' · '}
                      {t(`admin.cases.events.${e.type}`)}
                    </strong>
                    {e.type === 'status_changed' && ` ${t(`cases.status.${String(e.data.to)}`)}`}
                    {e.body && (
                      <span className="evidence" style={{ display: 'block', marginBlockStart: 4 }}>
                        {e.body}
                      </span>
                    )}
                  </span>
                  <time className="meta" dateTime={e.createdAt}>
                    {fmt(e.createdAt)}
                  </time>
                </li>
              ))}
            </ol>
            <NoteBox id={c.id} />
          </section>
        </div>
        <div className="stack-lg">
          {!closed && <ReplyBox c={c} />}
          <StatusBox key={`${c.status}:${c.resolution}:${c.assignedTo?.id}`} c={c} />
        </div>
      </div>
    </div>
  );
}

/* ── New case (e.g. from the grievance email) ── */

export function AdminNewCasePage() {
  const { t } = useTranslation();
  const { me } = useAdmin();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { report?: string };
  const create = useCreateCase();
  const types = caseTypesFor(me.role);
  const [type, setType] = useState<CaseType>(
    search.report && types.includes('content_complaint') ? 'content_complaint' : types[0]!,
  );
  const [summary, setSummary] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [userId, setUserId] = useState('');
  const [locale, setLocale] = useState<'en' | 'hi'>('en');
  const [received, setReceived] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { act, error, busy } = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setErrors({});
    void act(() =>
      create.mutateAsync({
        type,
        source: search.report ? 'other' : 'email',
        summary,
        requesterName: name || undefined,
        requesterEmail: email || undefined,
        requesterPhone: phone || undefined,
        requesterUserId: userId.trim() || undefined,
        requesterLocale: locale,
        receivedAt: received ? new Date(received).toISOString() : undefined,
        links: search.report ? [{ targetType: 'report', targetId: search.report }] : [],
      }),
    ).then((r) => {
      if (r.ok) void navigate({ to: '/admin/cases/$id', params: { id: r.value.id } });
      else setErrors(fieldErrors(r.error, t));
    });
  };

  return (
    <form className="stack-lg" onSubmit={submit} style={{ maxInlineSize: 640 }} noValidate>
      <BackLink to="/admin/cases">{t('admin.nav.cases')}</BackLink>
      <h2 className="section-title">{t('admin.cases.newTitle')}</h2>
      <p className="muted">{t('admin.cases.newIntro')}</p>
      <Select
        label={t('admin.cases.type')}
        value={type}
        onChange={setType}
        options={types.map((x) => ({ value: x, label: t(`cases.types.${x}`) }))}
      />
      <TextArea
        label={t('admin.cases.summary')}
        rows={5}
        maxLength={2000}
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
        error={errors.summary}
        required
      />
      <TextField
        label={t('admin.cases.receivedAt')}
        hint={t('admin.cases.receivedHint')}
        type="datetime-local"
        value={received}
        onChange={(e) => setReceived(e.target.value)}
        error={errors.receivedAt}
      />
      <fieldset className="stack">
        <legend className="field__label">{t('admin.cases.requester')}</legend>
        <TextField
          label={t('admin.cases.requesterName')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
        />
        <TextField
          label={t('admin.cases.requesterEmail')}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.requesterEmail}
          autoComplete="off"
        />
        <TextField
          label={t('admin.cases.requesterPhone')}
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          error={errors.requesterPhone}
          autoComplete="off"
        />
        <TextField
          label={t('admin.cases.requesterUserId')}
          hint={t('admin.cases.requesterUserIdHint')}
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
          error={errors.requesterUserId}
          spellCheck={false}
        />
        <Select
          label={t('admin.cases.replyLanguage')}
          value={locale}
          onChange={setLocale}
          options={[
            { value: 'en', label: 'English' },
            { value: 'hi', label: 'हिन्दी', lang: 'hi' },
          ]}
        />
      </fieldset>
      <FormError message={error} />
      <button
        type="submit"
        className="btn btn--primary"
        disabled={busy || summary.trim().length < 1}
      >
        {busy && <Spinner />}
        {t('admin.cases.create')}
      </button>
    </form>
  );
}
