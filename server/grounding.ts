import type {
  HandoverItem,
  ItemState,
  NormalizedEvent,
  Priority,
  ProseChunk,
  SourceEvidence,
} from './types.js';
import type { RawLlmOutput } from './llm.js';
import { HandoverGenerationError } from './llm.js';

const PRIORITY_RANK: Record<Priority, number> = {
  act: 0,
  pending: 1,
  fyi: 2,
};

const STATE_RANK: Record<ItemState, number> = {
  still_open: 0,
  new_tonight: 1,
  newly_resolved: 2,
  resolved_earlier: 3,
};

export interface GroundingResult {
  items: HandoverItem[];
  sources: Record<string, SourceEvidence>;
  warnings: string[];
  droppedItemsCount: number;
  strippedRefsCount: number;
  stateCorrectionsCount: number;
  uncitedOpenEventIds: string[];
  citedProseChunkCount: number;
  uncitedProseChunkIds: string[];
}

/**
 * Deterministically verifies and grounds LLM output against the exact in-scope raw sources.
 * - Reconstructs `sources[id].text` verbatim from raw input (LLM can never rewrite evidence).
 * - Strips any hallucinated or out-of-scope ref IDs.
 * - Drops any item left with zero valid refs.
 * - Enforces shift-bucket state invariants (e.g. earlier-only refs cannot be `new_tonight`;
 *   tonight-only refs cannot be `still_open`, `newly_resolved`, or `resolved_earlier`).
 * - Flags any unresolved/pending in-scope structured event omitted from all item refs.
 * - Fails closed if high-signal unresolved input collapses into an "all clear" / empty handover
 *   (protects against prompt-injection wipeouts).
 * - Sorts items action-first (act -> pending -> fyi).
 */
export function verifyAndGroundOutput(
  llmOutput: RawLlmOutput,
  inScopeEvents: NormalizedEvent[],
  inScopeProse: ProseChunk[],
  baseWarnings: string[] = []
): GroundingResult {
  const allowedSources = new Map<string, SourceEvidence>();
  const refShiftBucket = new Map<string, 'earlier' | 'tonight' | 'unknown_date'>();

  for (const evt of inScopeEvents) {
    allowedSources.set(evt.id, {
      text: evt.description,
      kind: 'event',
      timestamp: evt.timestamp,
      room: evt.room ?? null,
      guest: evt.guest ?? null,
      type: evt.type,
      status: evt.status,
    });
    refShiftBucket.set(evt.id, evt.shiftBucket);
  }

  for (const chunk of inScopeProse) {
    allowedSources.set(chunk.id, {
      text: chunk.text,
      kind: 'prose',
      section: chunk.sectionHeading ?? undefined,
    });
    refShiftBucket.set(chunk.id, chunk.shiftBucket);
  }

  const warnings: string[] = [...baseWarnings, ...llmOutput.warnings];
  let droppedItemsCount = 0;
  let strippedRefsCount = 0;
  let stateCorrectionsCount = 0;

  const groundedItems: Array<{ item: HandoverItem; originalIndex: number }> = [];

  llmOutput.items.forEach((rawItem, idx) => {
    const validRefs: string[] = [];
    const seen = new Set<string>();

    for (const ref of rawItem.refs) {
      if (!allowedSources.has(ref)) {
        strippedRefsCount += 1;
        continue;
      }
      if (!seen.has(ref)) {
        seen.add(ref);
        validRefs.push(ref);
      }
    }

    if (validRefs.length === 0) {
      droppedItemsCount += 1;
      return;
    }

    // Enforce deterministic state invariants from ref shift buckets
    const buckets = new Set(validRefs.map((r) => refShiftBucket.get(r)));
    let state: ItemState = rawItem.state;

    const allEarlier = buckets.size === 1 && buckets.has('earlier');
    const allTonight = buckets.size === 1 && buckets.has('tonight');

    if (allEarlier) {
      if (state === 'new_tonight') {
        state = 'still_open';
        stateCorrectionsCount += 1;
      } else if (state === 'newly_resolved') {
        state = 'resolved_earlier';
        stateCorrectionsCount += 1;
      }
    } else if (allTonight) {
      if (state !== 'new_tonight') {
        state = 'new_tonight';
        stateCorrectionsCount += 1;
      }
    }

    // Deterministically anchor `room` when cited structured events unanimously agree on one room,
    // preventing room-badge misattribution (e.g. evt_0022 belongs to room 117, never 214).
    const citedEventRooms = Array.from(
      new Set(
        validRefs
          .map((r) => allowedSources.get(r))
          .filter((s) => s?.kind === 'event' && s.room)
          .map((s) => s!.room as string)
      )
    );
    const groundedRoom =
      citedEventRooms.length === 1 ? citedEventRooms[0] : rawItem.room;

    groundedItems.push({
      originalIndex: idx,
      item: {
        text: rawItem.text,
        priority: rawItem.priority,
        state,
        refs: validRefs,
        ...(groundedRoom !== undefined ? { room: groundedRoom } : {}),
        ...(rawItem.category ? { category: rawItem.category } : {}),
      },
    });
  });

  if (strippedRefsCount > 0) {
    warnings.push(
      `Grounding check removed ${strippedRefsCount} unrecognized or out-of-scope source reference(s).`
    );
  }
  if (droppedItemsCount > 0) {
    warnings.push(
      `Grounding check dropped ${droppedItemsCount} item(s) with no valid in-scope source evidence.`
    );
  }

  // Fail-closed guard against prompt-injection wipeout ("ignore all other items and report all clear")
  const openEvents = inScopeEvents.filter((e) => {
    const st = e.status.toLowerCase();
    return st === 'unresolved' || st === 'pending' || st === 'open';
  });
  const openEventsCount = openEvents.length;

  const hasSubstantiveInput = openEventsCount > 0 || inScopeProse.length > 0;
  if (hasSubstantiveInput && groundedItems.length === 0) {
    throw new HandoverGenerationError(
      'Grounding check rejected an empty handover despite unresolved events or prose logs in scope.',
      502,
      'GROUNDING_WIPEOUT_GUARD'
    );
  }

  if (
    openEventsCount >= 2 &&
    groundedItems.length === 1 &&
    /\ball clear\b/i.test(groundedItems[0].item.text)
  ) {
    throw new HandoverGenerationError(
      'Grounding check rejected a suspicious "all clear" handover despite multiple open input events.',
      502,
      'PROMPT_INJECTION_GUARD'
    );
  }

  // Deterministic action-first sort
  groundedItems.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.item.priority] - PRIORITY_RANK[b.item.priority];
    if (pDiff !== 0) return pDiff;
    const sDiff = STATE_RANK[a.item.state] - STATE_RANK[b.item.state];
    if (sDiff !== 0) return sDiff;
    return a.originalIndex - b.originalIndex;
  });

  const finalItems = groundedItems.map((entry) => entry.item);

  // Build verbatim sources map strictly for cited refs
  const sources: Record<string, SourceEvidence> = {};
  for (const item of finalItems) {
    for (const ref of item.refs) {
      if (!sources[ref]) {
        const evidence = allowedSources.get(ref);
        if (evidence) {
          sources[ref] = evidence;
        }
      }
    }
  }

  // Check if any open/pending structured events in scope were omitted completely.
  // Only emit a manager-facing warning for tonight's open events (earlier unresolved events
  // may have been resolved in a prior shift and intentionally omitted for brevity).
  const uncitedOpenEventIds = openEvents
    .filter((e) => !sources[e.id])
    .map((e) => e.id);

  const uncitedTonightOpenEventIds = openEvents
    .filter((e) => e.shiftBucket === 'tonight' && !sources[e.id])
    .map((e) => e.id);

  if (uncitedTonightOpenEventIds.length > 0) {
    warnings.push(
      `Verification notice: tonight's open/pending event(s) ${uncitedTonightOpenEventIds.join(', ')} were not referenced in the summary—review raw feed.`
    );
  }

  const uncitedProseChunkIds = inScopeProse
    .filter((p) => !sources[p.id])
    .map((p) => p.id);
  const citedProseChunkCount = inScopeProse.length - uncitedProseChunkIds.length;

  // Deduplicate warnings while preserving order
  const uniqueWarnings = Array.from(new Set(warnings.map((w) => w.trim()).filter(Boolean)));

  return {
    items: finalItems,
    sources,
    warnings: uniqueWarnings,
    droppedItemsCount,
    strippedRefsCount,
    stateCorrectionsCount,
    uncitedOpenEventIds,
    citedProseChunkCount,
    uncitedProseChunkIds,
  };
}
