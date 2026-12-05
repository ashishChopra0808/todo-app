import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import qrcode from 'qrcode-generator';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminMeDto } from '@todo/shared';
import { onAdminError, useStepUp } from '../api/admin';
import { ApiError } from '../api/client';
import { Dialog } from '../components/Dialog';
import { FormError, TextField } from '../components/Field';
import { Spinner } from '../components/States';
import { errorMessage } from '../lib/errors';
import { formatDateTime } from '../lib/format';
import { intlLocale } from '../lib/i18n';

/* ── Admin context: who is signed in, their time zone ── */

export const AdminCtx = createContext<{ me: AdminMeDto; tz: string } | null>(null);
export function useAdmin() {
  const ctx = useContext(AdminCtx);
  if (!ctx) throw new Error('useAdmin outside the admin area');
  return ctx;
}

export function useFmt() {
  const { tz } = useAdmin();
  return useCallback(
    (iso: string | null | undefined) => (iso ? formatDateTime(iso, tz, intlLocale()) : '—'),
    [tz],
  );
}

/** Admin session ended mid-way (another tab locked it, idle, 8 hours): go back to the code prompt. */
export function useAdminSessionWatch() {
  const qc = useQueryClient();
  useEffect(() => {
    const q = qc.getQueryCache().subscribe((e) => {
      if (e.type === 'updated' && e.action.type === 'error' && e.query.queryKey[0] === 'admin')
        onAdminError(qc, e.action.error);
    });
    const m = qc.getMutationCache().subscribe((e) => {
      if (e.type === 'updated' && e.action.type === 'error') onAdminError(qc, e.action.error);
    });
    return () => {
      q();
      m();
    };
  }, [qc]);
}

/* ── A 6-digit (or backup) code field ── */

export function CodeForm({
  label,
  submitLabel,
  onSubmit,
  pending,
  error,
  allowBackup = true,
}: {
  label: string;
  submitLabel: string;
  onSubmit: (code: string) => void;
  pending: boolean;
  error: string | null;
  allowBackup?: boolean;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (code.trim()) onSubmit(code.trim());
  };
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <TextField
        label={label}
        hint={allowBackup ? t('admin.code.backupHint') : undefined}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        inputMode={allowBackup ? 'text' : 'numeric'}
        autoComplete="one-time-code"
        autoFocus
        maxLength={10}
        className="input input--otp"
        error={error ?? undefined}
      />
      <button type="submit" className="btn btn--primary" disabled={pending || !code.trim()}>
        {pending && <Spinner />}
        {submitLabel}
      </button>
    </form>
  );
}

/* ── Step-up: sensitive actions ask for a fresh code, then carry on ── */

type Runner = <T>(fn: () => Promise<T>) => Promise<T>;
const StepUpCtx = createContext<Runner | null>(null);

export function StepUpProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const stepUp = useStepUp();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<{ retry: () => void; cancel: () => void } | null>(null);

  const run: Runner = useCallback(async <T,>(fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof ApiError) || err.code !== 'step_up_required') throw err;
      return new Promise<T>((resolve, reject) => {
        pending.current = {
          retry: () => fn().then(resolve, reject),
          cancel: () => reject(err),
        };
        setError(null);
        setOpen(true);
      });
    }
  }, []);

  const close = () => {
    setOpen(false);
    pending.current?.cancel();
    pending.current = null;
  };

  return (
    <StepUpCtx.Provider value={run}>
      {children}
      <Dialog open={open} onClose={close} title={t('admin.stepUp.title')}>
        <p className="muted">{t('admin.stepUp.body')}</p>
        <CodeForm
          label={t('admin.code.label')}
          submitLabel={t('admin.stepUp.submit')}
          pending={stepUp.isPending}
          error={error}
          onSubmit={(code) =>
            stepUp.mutate(code, {
              onSuccess: () => {
                setOpen(false);
                const p = pending.current;
                pending.current = null;
                p?.retry();
              },
              onError: (err) => setError(errorMessage(err, t)),
            })
          }
        />
        <button type="button" className="btn btn--ghost" onClick={close}>
          {t('common.cancel')}
        </button>
      </Dialog>
    </StepUpCtx.Provider>
  );
}

/** Wraps an action so a step_up_required answer asks for a code and tries again. */
export function useGuarded() {
  const run = useContext(StepUpCtx);
  if (!run) throw new Error('useGuarded outside StepUpProvider');
  return run;
}

/** Runs an action with step-up, shows errors inline, and reports success. */
export function useAction() {
  const { t } = useTranslation();
  const run = useGuarded();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = useCallback(
    async <T,>(
      fn: () => Promise<T>,
    ): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> => {
      setError(null);
      setBusy(true);
      try {
        return { ok: true, value: await run(fn) };
      } catch (err) {
        if (!(err instanceof ApiError && err.code === 'step_up_required'))
          setError(errorMessage(err, t));
        return { ok: false, error: err };
      } finally {
        setBusy(false);
      }
    },
    [run, t],
  );
  return { act, error, busy, setError };
}

/* ── QR code for the authenticator app (drawn as SVG; no HTML injection) ── */

export function QrCode({ text, label }: { text: string; label: string }) {
  const modules = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const cells: Array<[number, number]> = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) cells.push([c, r]);
    return { n, cells };
  }, [text]);
  const size = modules.n + 8;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`-4 -4 ${size} ${size}`}
      width={220}
      height={220}
      className="qr"
      shapeRendering="crispEdges"
    >
      <rect x={-4} y={-4} width={size} height={size} fill="#fff" />
      <path d={modules.cells.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join('')} fill="#000" />
    </svg>
  );
}

/* ── Small display pieces ── */

/** The current time, refreshed every minute (so due badges count down). */
export function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** "Due in 3 h" / "Overdue by 2 d", coloured. */
export function Due({
  at,
  closed = false,
  label,
}: {
  at: string | null;
  closed?: boolean;
  label?: string;
}) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const now = useNow();
  if (!at) return null;
  const ms = new Date(at).getTime() - now;
  const abs = Math.abs(ms);
  const span =
    abs >= 864e5
      ? t('admin.due.days', { count: Math.round(abs / 864e5) })
      : t('admin.due.hours', { count: Math.max(1, Math.round(abs / 36e5)) });
  const tone = closed ? 'muted' : ms < 0 ? 'overdue' : ms < 864e5 ? 'soon' : 'ok';
  return (
    <span className={`due-badge due-badge--${tone}`} title={fmt(at)}>
      {label ? `${label}: ` : ''}
      {closed ? fmt(at) : ms < 0 ? t('admin.due.overdue', { span }) : t('admin.due.in', { span })}
    </span>
  );
}

export function Pill({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'alert' | 'ok' | 'accent';
  children: ReactNode;
}) {
  return <span className={`pill pill--${tone}`}>{children}</span>;
}

export function Facts({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="admin-facts">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="btn btn--ghost btn--small"
      style={{ paddingInline: 4, alignSelf: 'flex-start' }}
    >
      ‹ {children}
    </Link>
  );
}

export function BackupCodes({ codes }: { codes: string[] }) {
  const { t } = useTranslation();
  return (
    <div className="stack">
      <p>{t('admin.twoFactor.backupIntro')}</p>
      <ul className="backup-codes" aria-label={t('admin.twoFactor.backupTitle')}>
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="btn btn--secondary btn--small"
        onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}
      >
        {t('admin.twoFactor.copyCodes')}
      </button>
    </div>
  );
}

export { FormError };
