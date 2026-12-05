import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CASE_TYPES, type CaseType, type GrievanceCreatedDto } from '@todo/shared';
import { useRaiseRequest, useRequestEmailCode, type RaiseRequestInput } from '../api/queries';
import { errorMessage, fieldErrors } from '../lib/errors';
import { formatDateTime } from '../lib/format';
import { currentLocale, intlLocale } from '../lib/i18n';
import { browserTimeZone } from '../lib/auth-api';
import { FormError, TextArea, TextField } from './Field';
import { Select } from './Select';
import { Spinner } from './States';

export type RequestLink = NonNullable<RaiseRequestInput['link']>;

/** Turns "?about=comment:<id>" into a link, or nothing. */
export function parseAbout(about: string | undefined): RequestLink | undefined {
  const m = /^(task|comment|group|user):([0-9a-f-]{36})$/i.exec(about ?? '');
  return m
    ? {
        targetType: m[1]!.toLowerCase() as RequestLink['targetType'],
        targetId: m[2]!.toLowerCase(),
      }
    : undefined;
}

function Done({ result, signedIn }: { result: GrievanceCreatedDto; signedIn: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="card stack" role="status">
      <h2 className="section-title">{t('requests.sentTitle')}</h2>
      <p>
        {t('requests.sentBody', {
          ref: result.ref,
          date: formatDateTime(result.resolveDueAt, browserTimeZone(), intlLocale()),
        })}
      </p>
      <p className="muted">
        {signedIn ? t('requests.sentFollowApp') : t('requests.sentFollowEmail')}
      </p>
      {signedIn && (
        <Link to="/requests/$ref" params={{ ref: result.ref }} className="btn btn--secondary">
          {t('requests.open')}
        </Link>
      )}
    </div>
  );
}

/**
 * Raise a complaint or a data request. Signed in: straight away (optionally about a task,
 * comment, group or person). Signed out: confirm the email with a code first.
 */
export function GrievanceForm({ signedIn, link }: { signedIn: boolean; link?: RequestLink }) {
  const { t } = useTranslation();
  const raise = useRaiseRequest();
  const sendCode = useRequestEmailCode();
  const [type, setType] = useState<CaseType>(link ? 'content_complaint' : 'other');
  const [details, setDetails] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GrievanceCreatedDto | null>(null);
  const locale = currentLocale() === 'hi' ? 'hi' : 'en';

  if (result) return <Done result={result} signedIn={signedIn} />;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setErrors({});
    setError(null);
    if (!signedIn && !codeSent) {
      sendCode.mutate(
        { email, locale },
        {
          onSuccess: () => setCodeSent(true),
          onError: (err) => {
            setErrors(fieldErrors(err, t));
            setError(errorMessage(err, t));
          },
        },
      );
      return;
    }
    raise.mutate(
      signedIn
        ? { type, details, link }
        : { type, details, email, code, name: name || undefined, locale },
      {
        onSuccess: setResult,
        onError: (err) => {
          setErrors(fieldErrors(err, t));
          setError(errorMessage(err, t));
        },
      },
    );
  };

  const busy = raise.isPending || sendCode.isPending;
  return (
    <form className="stack-lg" onSubmit={submit} noValidate>
      <Select
        label={t('requests.type')}
        value={type}
        onChange={setType}
        options={CASE_TYPES.map((x) => ({ value: x, label: t(`requests.types.${x}`) }))}
      />
      {type === 'csam' && <p className="note note--alert">{t('requests.csamNote')}</p>}
      {(type === 'data_access' || type === 'data_erasure') && signedIn && (
        <p className="note">
          {type === 'data_access' ? t('requests.selfExport') : t('requests.selfDelete')}
        </p>
      )}
      {link && <p className="meta">{t(`requests.about.${link.targetType}`)}</p>}
      <TextArea
        label={t('requests.details')}
        hint={t('requests.detailsHint')}
        rows={6}
        maxLength={2000}
        value={details}
        onChange={(e) => setDetails(e.target.value)}
        error={errors.details}
        required
      />
      {!signedIn && (
        <fieldset className="stack">
          <legend className="field__label">{t('requests.contact')}</legend>
          <TextField
            label={t('requests.name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            error={errors.name}
          />
          <TextField
            label={t('requests.email')}
            hint={t('requests.emailHint')}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setCodeSent(false);
            }}
            error={errors.email}
            required
          />
          {codeSent && (
            <TextField
              label={t('requests.code')}
              hint={t('requests.codeHint', { email })}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              error={errors.code}
              className="input input--otp"
              autoFocus
            />
          )}
        </fieldset>
      )}
      <p className="meta">{t('requests.noSecrets')}</p>
      <FormError message={error} />
      <button
        type="submit"
        className="btn btn--primary"
        disabled={
          busy ||
          details.trim().length < 10 ||
          (!signedIn && (!email.includes('@') || (codeSent && code.length !== 6)))
        }
      >
        {busy && <Spinner />}
        {!signedIn && !codeSent ? t('requests.sendCode') : t('requests.submit')}
      </button>
    </form>
  );
}
