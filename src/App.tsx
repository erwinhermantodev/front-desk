import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Flame,
  Info,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import { ApiError, fetchHandover, fetchSampleData } from './api';
import { HandoverItemCard } from './components/HandoverItemCard';
import type {
  HandoverItem,
  HandoverResponse,
  HotelInfo,
  Priority,
  RawEvent,
} from './types';

const DEFAULT_DATE = '2026-05-30';
const QUICK_DATES = [
  { date: '2026-05-29', label: 'Fri 29 May' },
  { date: '2026-05-30', label: 'Sat 30 May' },
  { date: '2026-05-28', label: 'Thu 28 May' },
  { date: '2026-05-27', label: 'Wed 27 May' },
];

const PRIORITY_SECTIONS: Array<{
  key: Priority;
  title: string;
  subtitle: string;
}> = [
  {
    key: 'act',
    title: 'Act First',
    subtitle: 'Urgent actions, overdue compliance, billing conflicts, and imminent checkouts',
  },
  {
    key: 'pending',
    title: 'Pending / Needs Decision',
    subtitle: 'Follow-ups, missing approvals or details, and items requiring verification',
  },
  {
    key: 'fyi',
    title: 'FYI & Resolved',
    subtitle: 'Resolved threads, rate-plan notes, and awareness items',
  },
];

export function App() {
  const [hotel, setHotel] = useState<HotelInfo | null>(null);
  const [events, setEvents] = useState<RawEvent[]>([]);
  const [proseText, setProseText] = useState<string>('');
  const [morningDate, setMorningDate] = useState<string>(DEFAULT_DATE);

  const [showCustomInput, setShowCustomInput] = useState(false);
  const [customEventsText, setCustomEventsText] = useState('');
  const [customProseText, setCustomProseText] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const [handover, setHandover] = useState<HandoverResponse | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const dateCacheRef = useRef<Map<string, HandoverResponse>>(new Map());

  const runHandover = useCallback(
    async (
      params: {
        hotel: HotelInfo;
        events: RawEvent[];
        proseText: string;
        morningDate: string;
      },
      options?: { bypassCache?: boolean }
    ) => {
      if (!options?.bypassCache) {
        const cached = dateCacheRef.current.get(params.morningDate);
        if (cached) {
          abortRef.current?.abort();
          setError(null);
          setLoading(false);
          setHandover(cached);
          return;
        }
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);

      try {
        const result = await fetchHandover(params, controller.signal);
        dateCacheRef.current.set(params.morningDate, result);
        setHandover(result);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err : new Error(String(err)));
        setHandover(null);
      } finally {
        if (abortRef.current === controller) {
          setLoading(false);
        }
      }
    },
    []
  );

  // Initial load: fetch sample dataset then immediately generate handover for DEFAULT_DATE
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    async function init() {
      setLoading(true);
      setError(null);
      try {
        const sample = await fetchSampleData(controller.signal);
        if (cancelled) return;
        setHotel(sample.hotel);
        setEvents(sample.events);
        setProseText(sample.proseText);
        setCustomEventsText(JSON.stringify(sample.events, null, 2));
        setCustomProseText(sample.proseText);

        await runHandover({
          hotel: sample.hotel,
          events: sample.events,
          proseText: sample.proseText,
          morningDate: DEFAULT_DATE,
        });
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        setError(err instanceof Error ? err : new Error(String(err)));
        setLoading(false);
      }
    }

    init();
    return () => {
      cancelled = true;
      controller.abort();
      abortRef.current?.abort();
    };
  }, [runHandover]);

  const handleSelectDate = (nextDate: string) => {
    setMorningDate(nextDate);
    if (!hotel) return;
    runHandover({ hotel, events, proseText, morningDate: nextDate });
  };

  const handleRetry = () => {
    if (!hotel) {
      window.location.reload();
      return;
    }
    runHandover(
      { hotel, events, proseText, morningDate },
      { bypassCache: true }
    );
  };

  const handleApplyCustomInput = () => {
    setCustomError(null);
    let parsedEvents: RawEvent[];
    try {
      const parsed = JSON.parse(customEventsText);
      if (!Array.isArray(parsed)) {
        setCustomError('Events JSON must be an array.');
        return;
      }
      parsedEvents = parsed as RawEvent[];
    } catch (err) {
      setCustomError(
        `Invalid Events JSON: ${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }

    dateCacheRef.current.clear();
    setEvents(parsedEvents);
    setProseText(customProseText);
    if (hotel) {
      runHandover(
        {
          hotel,
          events: parsedEvents,
          proseText: customProseText,
          morningDate,
        },
        { bypassCache: true }
      );
    }
  };

  const groupedItems = useMemo(() => {
    const groups: Record<Priority, HandoverItem[]> = {
      act: [],
      pending: [],
      fyi: [],
    };
    if (!handover) return groups;
    for (const item of handover.items) {
      groups[item.priority].push(item);
    }
    return groups;
  }, [handover]);

  return (
    <div className="page">
      <header className="topbar">
        <div>
          <p className="eyebrow">Vouch Front-Desk Operations</p>
          <h1 className="title">Night-Shift Handover</h1>
          {hotel && (
            <p className="subtitle">
              {hotel.name} ({hotel.id}) · Shift ends 07:00 ({hotel.timezone})
            </p>
          )}
        </div>

        <div className="controls">
          <div className="quick-dates" role="group" aria-label="Sample handover mornings">
            {QUICK_DATES.map((d) => (
              <button
                key={d.date}
                type="button"
                className={`date-pill ${morningDate === d.date ? 'date-pill--active' : ''}`}
                onClick={() => handleSelectDate(d.date)}
                disabled={loading && morningDate === d.date}
              >
                {d.label}
              </button>
            ))}
          </div>

          <div className="date-row">
            <label className="date-input-label" htmlFor="morning-date-input">
              Morning:
            </label>
            <input
              id="morning-date-input"
              type="date"
              className="date-input"
              value={morningDate}
              onChange={(e) => {
                if (e.target.value) handleSelectDate(e.target.value);
              }}
            />
            <button
              type="button"
              className="secondary-btn"
              onClick={handleRetry}
              disabled={loading}
              title="Regenerate handover"
            >
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setShowCustomInput((v) => !v)}
            >
              <SlidersHorizontal size={15} />
              <span>{showCustomInput ? 'Hide feed' : 'Edit feed'}</span>
            </button>
          </div>
        </div>
      </header>

      {showCustomInput && (
        <section className="custom-panel" aria-label="Custom input feed">
          <div className="custom-panel__grid">
            <div>
              <label htmlFor="custom-events">Structured Events (JSON array)</label>
              <textarea
                id="custom-events"
                rows={8}
                value={customEventsText}
                onChange={(e) => setCustomEventsText(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="custom-prose">Free-text Night Log (proseText)</label>
              <textarea
                id="custom-prose"
                rows={8}
                value={customProseText}
                onChange={(e) => setCustomProseText(e.target.value)}
              />
            </div>
          </div>
          {customError && <p className="inline-error">{customError}</p>}
          <div className="custom-panel__actions">
            <button
              type="button"
              className="primary-btn"
              onClick={handleApplyCustomInput}
              disabled={loading}
            >
              Generate with Custom Input
            </button>
          </div>
        </section>
      )}

      <main className="main">
        {loading && (
          <div className="status-box status-box--loading" role="status" aria-live="polite">
            <RefreshCw size={20} className="spin" />
            <div>
              <strong>Generating 07:00 handover for {morningDate}…</strong>
              <p>Reconciling structured events and free-text shift logs and verifying source grounding.</p>
            </div>
          </div>
        )}

        {!loading && error && (
          <div className="status-box status-box--error" role="alert">
            <AlertTriangle size={22} />
            <div className="status-box__body">
              <strong>Unable to generate handover</strong>
              <p>{error.message}</p>
              {error instanceof ApiError && error.requestId && (
                <p className="error-meta">
                  HTTP {error.status} · Request ID: <code>{error.requestId}</code>
                </p>
              )}
              {error instanceof ApiError && error.details && error.details.length > 0 && (
                <ul className="error-details">
                  {error.details.map((d, i) => (
                    <li key={i}>
                      <code>{d.path || 'request'}</code>: {d.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <button type="button" className="retry-btn" onClick={handleRetry}>
              Retry
            </button>
          </div>
        )}

        {!loading && !error && handover && (
          <>
            {/* Summary bar */}
            <section className="summary-strip" aria-label="Handover summary">
              <div className="stat-card stat-card--act">
                <Flame size={18} />
                <div>
                  <span className="stat-value">{groupedItems.act.length}</span>
                  <span className="stat-label">Act First</span>
                </div>
              </div>
              <div className="stat-card stat-card--pending">
                <Clock size={18} />
                <div>
                  <span className="stat-value">{groupedItems.pending.length}</span>
                  <span className="stat-label">Pending</span>
                </div>
              </div>
              <div className="stat-card stat-card--fyi">
                <Info size={18} />
                <div>
                  <span className="stat-value">{groupedItems.fyi.length}</span>
                  <span className="stat-label">FYI / Resolved</span>
                </div>
              </div>
              {handover.meta && (
                <div className="stat-card stat-card--meta">
                  <CheckCircle2 size={18} />
                  <div>
                    <span className="stat-value">
                      {handover.meta.eventsInScope} events · {handover.meta.proseChunksInScope} log notes
                    </span>
                    <span className="stat-label">
                      Cutoff {handover.meta.shiftCutoff.replace('T', ' ').replace(/:00([+-]\d{2}:\d{2}|Z)$/, ' ($1)')}
                      {handover.meta.eventsExcludedFuture > 0
                        ? ` · ${handover.meta.eventsExcludedFuture} later excluded`
                        : ''}
                    </span>
                  </div>
                </div>
              )}
            </section>

            {/* Operational warnings */}
            {handover.warnings.length > 0 && (
              <section className="warnings-box" aria-label="Handover warnings">
                <div className="warnings-box__title">
                  <AlertTriangle size={17} />
                  <h2>Flags &amp; Data Warnings ({handover.warnings.length})</h2>
                </div>
                <ul>
                  {handover.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </section>
            )}

            {/* Empty items state */}
            {handover.items.length === 0 ? (
              <div className="empty-state">
                <p>No handover items for {handover.morningDate}.</p>
                <p className="empty-state__sub">
                  Check the warnings above to verify whether the feed was empty or all records occurred after the 07:00 cutoff.
                </p>
              </div>
            ) : (
              <div className="sections">
                {PRIORITY_SECTIONS.map((sec) => {
                  const list = groupedItems[sec.key];
                  if (list.length === 0) return null;
                  return (
                    <section key={sec.key} className="priority-section">
                      <div className="priority-section__header">
                        <h2>
                          {sec.title} <span className="count-pill">{list.length}</span>
                        </h2>
                        <p>{sec.subtitle}</p>
                      </div>
                      <div className="items-list">
                        {list.map((item, idx) => (
                          <HandoverItemCard
                            key={`${sec.key}-${idx}-${item.refs.join('-')}`}
                            item={item}
                            sources={handover.sources}
                          />
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}

export default App;
