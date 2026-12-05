import { Link, useParams, useSearch } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CLOSED_CASE_STATUSES, type MyGrievanceDto } from '@todo/shared';
import { useMe, useMyRequest, useMyRequests, useRequestMessage } from '../api/queries';
import { FormError, TextArea } from '../components/Field';
import { GrievanceForm, parseAbout } from '../components/GrievanceForm';
import { Icon } from '../components/Icon';
import { EmptyState, ErrorState, LoadingList, Spinner } from '../components/States';
import { errorMessage } from '../lib/errors';
import { formatDateTime } from '../lib/format';
import { intlLocale } from '../lib/i18n';
import { useSafeBack } from '../lib/nav';

const closed = (r: MyGrievanceDto) => CLOSED_CASE_STATUSES.includes(r.status);

function Header({ title }: { title: string }) {
  const { t } = useTranslation();
  const back = useSafeBack();
  return (
    <div className="stack" style={{ gap: 4 }}>
      <button
        type="button"
        className="btn btn--ghost btn--small"
        style={{ paddingInline: 4, alignSelf: 'flex-start' }}
        onClick={back}
      >
        <Icon name="chevronLeft" size={20} />
        {t('common.back')}
      </button>
      <h1 className="screen-title">{title}</h1>
    </div>
  );
}

/** Settings → Your requests: complaints and data requests this person raised. */
export function RequestsPage() {
  const { t } = useTranslation();
  const tz = useMe().data?.timeZone ?? 'Asia/Kolkata';
  const list = useMyRequests();
  return (
    <main id="main" className="page page--narrow stack-lg">
      <Header title={t('requests.title')} />
      <p className="muted">{t('requests.intro')}</p>
      <Link to="/requests/new" className="btn btn--primary" style={{ alignSelf: 'flex-start' }}>
        {t('requests.raise')}
      </Link>
      {list.isPending ? (
        <LoadingList rows={2} />
      ) : list.isError ? (
        <ErrorState message={errorMessage(list.error, t)} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState icon="message" title={t('requests.empty')} />
      ) : (
        <ul className="list-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {list.data.map((r) => (
            <li key={r.ref}>
              <Link to="/requests/$ref" params={{ ref: r.ref }} className="report-row">
                <span style={{ fontWeight: 600 }}>
                  {t(`requests.types.${r.type}`)} · {r.ref}
                </span>
                <span className="meta">
                  {t(`cases.status.${r.status}`)} · {formatDateTime(r.createdAt, tz, intlLocale())}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

export function NewRequestPage() {
  const { t } = useTranslation();
  const search = useSearch({ strict: false }) as { about?: string };
  return (
    <main id="main" className="page page--narrow stack-lg">
      <Header title={t('requests.raise')} />
      <p className="muted">{t('requests.newIntro')}</p>
      <GrievanceForm signedIn link={parseAbout(search.about)} />
    </main>
  );
}

export function RequestPage() {
  const { t } = useTranslation();
  const tz = useMe().data?.timeZone ?? 'Asia/Kolkata';
  const { ref } = useParams({ strict: false }) as { ref: string };
  const q = useMyRequest(ref);
  const send = useRequestMessage(ref);
  const [body, setBody] = useState('');

  if (q.isPending)
    return (
      <main id="main" className="page page--narrow">
        <LoadingList rows={3} />
      </main>
    );
  if (q.isError)
    return (
      <main id="main" className="page page--narrow">
        <ErrorState message={errorMessage(q.error, t)} onRetry={() => void q.refetch()} />
      </main>
    );
  const r = q.data;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate(body, { onSuccess: () => setBody('') });
  };

  return (
    <main id="main" className="page page--narrow stack-lg">
      <Header title={`${t(`requests.types.${r.type}`)} · ${r.ref}`} />
      <dl className="detail-meta card">
        <div>
          <dt>{t('requests.status')}</dt>
          <dd>{t(`cases.status.${r.status}`)}</dd>
        </div>
        <div>
          <dt>{t('requests.raised')}</dt>
          <dd>{formatDateTime(r.createdAt, tz, intlLocale())}</dd>
        </div>
        <div>
          <dt>{closed(r) ? t('requests.closedOn') : t('requests.replyBy')}</dt>
          <dd>
            {formatDateTime(
              closed(r) ? (r.resolvedAt ?? r.resolveDueAt) : r.resolveDueAt,
              tz,
              intlLocale(),
            )}
          </dd>
        </div>
      </dl>
      <section className="stack">
        <h2 className="section-title">{t('requests.whatYouWrote')}</h2>
        <p className="evidence">{r.details}</p>
      </section>
      {r.resolution && (
        <section className="stack">
          <h2 className="section-title">{t('requests.outcome')}</h2>
          <p className="evidence">{r.resolution}</p>
        </section>
      )}
      <section className="stack" aria-labelledby="req-messages">
        <h2 id="req-messages" className="section-title">
          {t('requests.messages')}
        </h2>
        {r.messages.length === 0 ? (
          <p className="muted">{t('requests.noMessages')}</p>
        ) : (
          <ol className="activity">
            {r.messages.map((m, i) => (
              <li key={i}>
                <span>
                  <strong>{m.from === 'you' ? t('requests.you') : t('requests.team')}:</strong>{' '}
                  <span style={{ whiteSpace: 'pre-wrap' }}>{m.body}</span>
                </span>
                <time className="meta" dateTime={m.at}>
                  {formatDateTime(m.at, tz, intlLocale())}
                </time>
              </li>
            ))}
          </ol>
        )}
        {!closed(r) && (
          <form className="stack" onSubmit={submit}>
            <TextArea
              label={t('requests.addMessage')}
              rows={3}
              maxLength={2000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <FormError message={send.isError ? errorMessage(send.error, t) : null} />
            <button
              type="submit"
              className="btn btn--secondary"
              disabled={send.isPending || !body.trim()}
              style={{ alignSelf: 'flex-start' }}
            >
              {send.isPending && <Spinner />}
              {t('requests.send')}
            </button>
          </form>
        )}
      </section>
    </main>
  );
}
