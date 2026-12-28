import { useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Database } from 'lucide-react';
import type { HandoverItem, ItemState, SourceEvidence } from '../types';

const STATE_LABELS: Record<ItemState, string> = {
  still_open: 'Still open',
  new_tonight: 'New tonight',
  newly_resolved: 'Newly resolved',
  resolved_earlier: 'Resolved earlier',
};

interface HandoverItemCardProps {
  item: HandoverItem;
  sources: Record<string, SourceEvidence>;
}

export function HandoverItemCard({ item, sources }: HandoverItemCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [focusedRef, setFocusedRef] = useState<string | null>(null);

  const toggleSource = (refId?: string) => {
    if (refId) {
      if (expanded && focusedRef === refId) {
        setFocusedRef(null);
      } else {
        setExpanded(true);
        setFocusedRef(refId);
      }
    } else {
      setExpanded((prev) => !prev);
      if (expanded) setFocusedRef(null);
    }
  };

  return (
    <article
      className={`item-card item-card--${item.priority}`}
      data-priority={item.priority}
      data-state={item.state}
    >
      <div className="item-card__header">
        <div className="item-card__badges">
          <span className={`state-badge state-badge--${item.state}`}>
            {STATE_LABELS[item.state]}
          </span>
          {item.room && <span className="meta-pill">Room {item.room}</span>}
          {item.category && (
            <span className="meta-pill meta-pill--subtle">{item.category}</span>
          )}
        </div>

        <button
          type="button"
          className="evidence-toggle"
          onClick={() => toggleSource()}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <span>
            {expanded ? 'Hide evidence' : `Inspect evidence (${item.refs.length})`}
          </span>
        </button>
      </div>

      {/* Rendered via JSX text node — always HTML-escaped (XSS-safe) */}
      <p className="item-card__text">{item.text}</p>

      <div className="item-card__refs">
        <span className="refs-label">Sources:</span>
        {item.refs.map((refId) => (
          <button
            key={refId}
            type="button"
            className={`ref-chip ${
              expanded && focusedRef === refId ? 'ref-chip--active' : ''
            }`}
            onClick={() => toggleSource(refId)}
          >
            {refId}
          </button>
        ))}
      </div>

      {expanded && (
        <div className="evidence-panel" role="region" aria-label="Source evidence">
          {item.refs.map((refId) => {
            const src = sources[refId];
            const isHighlighted = focusedRef === refId;
            return (
              <div
                key={refId}
                className={`evidence-entry ${
                  isHighlighted ? 'evidence-entry--focused' : ''
                }`}
              >
                <div className="evidence-entry__meta">
                  <span className="evidence-id">
                    {src?.kind === 'prose' ? (
                      <FileText size={13} />
                    ) : (
                      <Database size={13} />
                    )}
                    <strong>{refId}</strong>
                  </span>
                  {src?.timestamp && (
                    <span className="evidence-tag">{src.timestamp}</span>
                  )}
                  {src?.section && (
                    <span className="evidence-tag">{src.section}</span>
                  )}
                  {src?.room && (
                    <span className="evidence-tag">Room {src.room}</span>
                  )}
                  {src?.guest && (
                    <span className="evidence-tag">{src.guest}</span>
                  )}
                  {src?.type && (
                    <span className="evidence-tag">{src.type}</span>
                  )}
                  {src?.status && (
                    <span className="evidence-tag">status: {src.status}</span>
                  )}
                </div>
                {/* Verbatim untrusted source text rendered safely as plain text */}
                <pre className="evidence-entry__text">
                  {src ? src.text : '(Source text unavailable)'}
                </pre>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}
