import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { AUDIO } from '@todo/shared';
import type { Recording } from '../api/queries';
import { Icon } from './Icon';

type State =
  | { kind: 'idle' }
  | { kind: 'asking' }
  | { kind: 'denied' }
  | { kind: 'unsupported' }
  | { kind: 'error' }
  | { kind: 'recording'; startedAt: number }
  | { kind: 'recorded'; rec: Recording; url: string };

/** Best format this browser can record: WebM/Opus (Chrome, Android, Firefox) or MP4 (Safari). */
function pickMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'])
    if (MediaRecorder.isTypeSupported(m)) return m;
  return undefined;
}

export const formatDuration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Record → listen → re-record or use it. Stops by itself at 2 minutes.
 * `big` is the Simple mode look: one huge button at a time.
 */
export function Recorder({
  onUse,
  useLabel,
  busyLabel,
  busy = false,
  big = false,
  autoStart = false,
}: {
  onUse: (rec: Recording) => void;
  useLabel: string;
  /** Shown on the button while sending, e.g. "Sending…". */
  busyLabel?: string;
  busy?: boolean;
  big?: boolean;
  autoStart?: boolean;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [now, setNow] = useState(0);
  const media = useRef<{ rec: MediaRecorder; stream: MediaStream } | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const stopRef = useRef<() => void>(() => undefined);
  const live = useRef<HTMLParagraphElement>(null);

  function cleanup() {
    window.clearInterval(timer.current);
    media.current?.stream.getTracks().forEach((tr) => tr.stop());
    media.current = null;
  }

  useEffect(
    () => () => {
      cleanup();
      if (state.kind === 'recorded') URL.revokeObjectURL(state.url);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  async function start() {
    const mime = pickMime();
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setState({ kind: 'unsupported' });
      return;
    }
    setState({ kind: 'asking' });
    let stream: MediaStream;
    try {
      // Mono speech. These are preferences, not requirements, so no microphone is refused.
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      const name = (err as DOMException).name;
      setState({
        kind: name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'error',
      });
      return;
    }
    // A voice bitrate: the browser's default (~128 kbps) makes files four times bigger than needed.
    const rec = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}),
      audioBitsPerSecond: AUDIO.recordBitsPerSecond,
    });
    chunks.current = [];
    const startedAt = Date.now();
    rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
    rec.onstop = () => {
      const durationMs = Math.min(Date.now() - startedAt, AUDIO.maxMs);
      const type = (rec.mimeType || mime || 'audio/webm').split(';')[0]!;
      const blob = new Blob(chunks.current, { type });
      cleanup();
      setState({
        kind: 'recorded',
        rec: { blob, mimeType: type, durationMs },
        url: URL.createObjectURL(blob),
      });
    };
    media.current = { rec, stream };
    rec.start(1000);
    setState({ kind: 'recording', startedAt });
    stopRef.current = () => rec.state !== 'inactive' && rec.stop();
    timer.current = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() - startedAt >= AUDIO.maxMs) stopRef.current();
    }, 250);
  }

  useEffect(() => {
    if (!autoStart) return;
    const id = window.setTimeout(() => void start(), 0);
    return () => window.clearTimeout(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function again() {
    if (state.kind === 'recorded') URL.revokeObjectURL(state.url);
    void start();
  }

  const btn = big ? 'btn btn--primary btn--huge' : 'btn btn--primary';
  const btn2 = big ? 'btn btn--secondary btn--big' : 'btn btn--secondary';

  if (state.kind === 'recording') {
    const elapsed = now - state.startedAt;
    const left = AUDIO.maxMs - elapsed;
    return (
      <div className={`recorder recorder--live${big ? ' recorder--big' : ''}`}>
        <p className="recorder__time" aria-hidden="true">
          <span className="recorder__dot" /> {formatDuration(elapsed)}
        </p>
        <p className="meta" ref={live} role="status">
          {left <= 15_000
            ? t('voice.endsSoon', { seconds: Math.ceil(left / 1000) })
            : t('voice.recording')}
        </p>
        <button type="button" className={btn} onClick={() => stopRef.current()} autoFocus>
          <Icon name="stop" size={big ? 32 : 20} />
          {t('voice.stop')}
        </button>
      </div>
    );
  }

  if (state.kind === 'recorded') {
    return (
      <div className={`recorder${big ? ' recorder--big' : ''}`}>
        <AudioPlayer
          src={state.url}
          label={t('voice.yourRecording', { duration: formatDuration(state.rec.durationMs) })}
          big={big}
        />
        <div className={big ? 'stack' : 'row'}>
          <button
            type="button"
            className={btn}
            disabled={busy}
            aria-busy={busy}
            onClick={() => onUse(state.rec)}
            autoFocus
          >
            {busy ? (
              <span className="spinner" aria-hidden="true" />
            ) : (
              <Icon name="send" size={big ? 28 : 18} />
            )}
            {busy && busyLabel ? busyLabel : useLabel}
          </button>
          <button type="button" className={btn2} disabled={busy} onClick={again}>
            <Icon name="mic" size={big ? 28 : 18} />
            {t('voice.again')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`recorder${big ? ' recorder--big' : ''}`}>
      {state.kind === 'denied' && (
        <div className="form-error" role="alert">
          <strong>{t('voice.denied.title')}</strong>
          <span>{t('voice.denied.body')}</span>
        </div>
      )}
      {state.kind === 'unsupported' && (
        <p className="form-error" role="alert">
          {t('voice.unsupported')}
        </p>
      )}
      {state.kind === 'error' && (
        <p className="form-error" role="alert">
          {t('voice.noMic')}
        </p>
      )}
      <button
        type="button"
        className={btn}
        onClick={() => void start()}
        disabled={state.kind === 'asking' || state.kind === 'unsupported'}
      >
        <Icon name="mic" size={big ? 32 : 20} />
        {state.kind === 'asking' ? t('voice.asking') : t('voice.start')}
      </button>
      {!big && <p className="field__hint">{t('voice.hint')}</p>}
    </div>
  );
}

// One link per recording (a recording is a few hundred KB, and a handful per visit at most).
const blobUrls = new WeakMap<Blob, string>();
function blobUrl(blob: Blob) {
  let u = blobUrls.get(blob);
  if (!u) blobUrls.set(blob, (u = URL.createObjectURL(blob)));
  return u;
}

/** Plays a recording that is still on this device, with the same link on every render. */
export function RecordingPlayer({
  rec,
  label,
  big,
}: {
  rec: Recording;
  label: string;
  big?: boolean;
}) {
  return <AudioPlayer src={blobUrl(rec.blob)} label={label} big={big} />;
}

/** Native player: keyboard and screen-reader friendly, with a clear label. */
export function AudioPlayer({
  src,
  fileId,
  label,
  big = false,
}: {
  src: string;
  /** The recording's id, so a new link to the same recording isn't taken for a new one. */
  fileId?: string;
  label: string;
  big?: boolean;
}) {
  const qc = useQueryClient();
  const el = useRef<HTMLAudioElement>(null);
  // Playback links are private and expire (15 minutes), and reloading a screen can bring a new
  // link for the same recording. Swapping the link reloads the player and stops whatever is
  // playing, so the player keeps its link while it works, and takes the newest one only when
  // that one fails (expired, or from the offline copy). It then plays on if it was playing.
  const identity = fileId ?? src.split('?')[0];
  const [current, setCurrent] = useState({ identity, src });
  // The link that failed and made us ask for fresh data (once per link).
  const [failed, setFailed] = useState<string | null>(null);
  const wanted = useRef(false);
  // A different recording, or a fresh link after a failure, is used at once.
  if (identity !== current.identity || (failed === current.src && src !== current.src))
    setCurrent({ identity, src });

  const onError = () => {
    if (src !== current.src) {
      setCurrent({ identity, src });
      return;
    }
    if (failed === current.src || !navigator.onLine) return;
    setFailed(current.src);
    void qc.invalidateQueries({ refetchType: 'active' });
  };
  useEffect(() => {
    if (wanted.current && el.current) void el.current.play().catch(() => undefined);
  }, [current.src]);

  return (
    <figure className={`audio${big ? ' audio--big' : ''}`}>
      <figcaption className="meta">{label}</figcaption>
      {/* No captions: speech-to-text is not part of the MVP (owner's decision, 25 Nov). The
          transcript column is ready; when it's filled, it goes here as a <track>/text. */}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio
        ref={el}
        controls
        preload="metadata"
        src={current.src}
        aria-label={label}
        onError={onError}
        onPlay={() => (wanted.current = true)}
        onPause={() => (wanted.current = false)}
        onEnded={() => (wanted.current = false)}
      />
    </figure>
  );
}
