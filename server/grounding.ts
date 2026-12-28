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

const OPEN_STATUSES = new Set(['unresolved', 'pending', 'open']);

const GENERIC_HOTEL_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'was', 'were', 'are',
  'not', 'but', 'have', 'has', 'had', 'been', 'will', 'would', 'could', 'should',
  'guest', 'room', 'rooms', 'hotel', 'morning', 'night', 'shift', 'team', 'staff',
  'front', 'desk', 'system', 'still', 'needs', 'need', 'logged', 'today', 'tonight',
  'earlier', 'later', 'before', 'after', 'into', 'about', 'they', 'their', 'them',
  'says', 'said', 'also', 'only', 'when', 'while', 'until', 'again', 'very',
  'please', 'review', 'follow', 'follow-up', 'check', 'confirm', 'update', 'status',
  'sgd', 'card', 'one', 'two', 'three', 'four', 'day', 'days', 'hours',
]);

export interface GroundingResult {
  items: HandoverItem[];
  sources: Record<string, SourceEvidence>;
  warnings: string[];
  droppedItemsCount: number;
  strippedRefsCount: number;
  stateCorrectionsCount: number;
  mergedDuplicateRoomsCount: number;
  recoveredOpenEventsCount: number;
  resolvedThreadCorrectionsCount: number;
  uncitedOpenEventIds: string[];
  citedProseChunkCount: number;
  uncitedProseChunkIds: string[];
}

function isOpenStatus(status: string): boolean {
  return OPEN_STATUSES.has(status.toLowerCase());
}

function isResolvedStatus(status: string): boolean {
  return status.toLowerCase() === 'resolved';
}

function extractDomainTokens(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !GENERIC_HOTEL_STOPWORDS.has(w) && !/^\d+$/.test(w));
  return new Set(tokens);
}

function countTokenOverlap(a: Set<string>, b: Set<string>): number {
  let count = 0;
  for (const token of a) {
    if (b.has(token)) count += 1;
  }
  return count;
}

function normalizeRoomKey(room: string | null | undefined): string | null {
  if (!room) return null;
  const trimmed = room.trim();
  return trimmed ? trimmed.toLowerCase() : null;
}

interface StateResolution {
  state: ItemState;
  priority: Priority;
  corrected: boolean;
}

/**
 * Enforces deterministic shift-bucket AND structured-status invariants for a handover item.
 * Prevents an open/pending thread (with no later prose record that could have resolved it)
 * from ever being labeled `newly_resolved` or `resolved_earlier` or hidden in `fyi`.
 */
function enforceItemInvariants(
  rawState: ItemState,
  rawPriority: Priority,
  validRefs: string[],
  eventMap: Map<string, NormalizedEvent>,
  proseMap: Map<string, ProseChunk>
): StateResolution {
  const citedEvents = validRefs
    .map((r) => eventMap.get(r))
    .filter((e): e is NormalizedEvent => Boolean(e))
    .sort((a, b) => a.epochMs - b.epochMs);

  const citedProse = validRefs
    .map((r) => proseMap.get(r))
    .filter((p): p is ProseChunk => Boolean(p));

  const buckets = new Set<'earlier' | 'tonight' | 'unknown_date'>();
  for (const e of citedEvents) buckets.add(e.shiftBucket);
  for (const p of citedProse) buckets.add(p.shiftBucket);

  const allEarlier = buckets.size === 1 && buckets.has('earlier');
  const allTonight = buckets.size === 1 && buckets.has('tonight');

  const latestEvent = citedEvents.length > 0 ? citedEvents[citedEvents.length - 1] : null;
  const hasLaterOrUndatedProse =
    latestEvent !== null &&
    citedProse.some(
      (p) =>
        p.sectionMorningDate === null ||
        p.sectionMorningDate > latestEvent.shiftMorningDate
    );

  // If the latest cited structured event is still unresolved/pending AND there is no prose
  // entry from a strictly later shift that could have resolved it, the thread is definitively OPEN.
  const definitivelyOpen =
    latestEvent !== null &&
    isOpenStatus(latestEvent.status) &&
    !hasLaterOrUndatedProse;

  let state: ItemState = rawState;
  let priority: Priority = rawPriority;
  let corrected = false;

  // 1. Status-aware invariant: an open thread can never be marked resolved
  if (
    definitivelyOpen &&
    (state === 'newly_resolved' || state === 'resolved_earlier')
  ) {
    state = allTonight ? 'new_tonight' : 'still_open';
    if (priority === 'fyi') {
      priority = 'pending';
    }
    corrected = true;
  }

  // 2. Shift-bucket invariants
  if (allEarlier) {
    if (state === 'new_tonight') {
      state = 'still_open';
      corrected = true;
    } else if (state === 'newly_resolved') {
      state = definitivelyOpen ? 'still_open' : 'resolved_earlier';
      corrected = true;
    }
  } else if (allTonight) {
    if (state !== 'new_tonight') {
      state = 'new_tonight';
      corrected = true;
    }
  } else if (buckets.has('tonight') && state === 'resolved_earlier') {
    // A thread with a tonight ref cannot be "resolved_earlier"
    if (
      latestEvent !== null &&
      isResolvedStatus(latestEvent.status) &&
      latestEvent.shiftBucket === 'tonight' &&
      !hasLaterOrUndatedProse
    ) {
      state = 'newly_resolved';
    } else {
      state = 'still_open';
    }
    corrected = true;
  }

  return { state, priority, corrected };
}

function computeMaxShiftDate(
  refs: string[],
  eventMap: Map<string, NormalizedEvent>,
  proseMap: Map<string, ProseChunk>
): string {
  let maxDate = '';
  for (const r of refs) {
    const evt = eventMap.get(r);
    if (evt && evt.shiftMorningDate > maxDate) maxDate = evt.shiftMorningDate;
    const prose = proseMap.get(r);
    if (prose?.sectionMorningDate && prose.sectionMorningDate > maxDate) {
      maxDate = prose.sectionMorningDate;
    }
  }
  return maxDate;
}

function computeMaxEpochMs(
  refs: string[],
  eventMap: Map<string, NormalizedEvent>
): number {
  let maxMs = -Infinity;
  for (const r of refs) {
    const evt = eventMap.get(r);
    if (evt && evt.epochMs > maxMs) maxMs = evt.epochMs;
  }
  return maxMs;
}

function isSupersededThread(
  older: HandoverItem,
  newer: HandoverItem,
  eventMap: Map<string, NormalizedEvent>,
  proseMap: Map<string, ProseChunk>
): boolean {
  const olderMaxDate = computeMaxShiftDate(older.refs, eventMap, proseMap);
  const newerMaxDate = computeMaxShiftDate(newer.refs, eventMap, proseMap);
  const olderMaxEpoch = computeMaxEpochMs(older.refs, eventMap);
  const newerMaxEpoch = computeMaxEpochMs(newer.refs, eventMap);

  const strictlyOlder =
    (olderMaxDate !== '' && newerMaxDate !== '' && olderMaxDate < newerMaxDate) ||
    (olderMaxEpoch !== -Infinity &&
      newerMaxEpoch !== -Infinity &&
      olderMaxEpoch < newerMaxEpoch);

  // Shared ref on the same or older date means duplicate coverage of the same thread;
  // prefer the item with more refs (or newer date) instead of repeating the same text.
  const newerRefSet = new Set(newer.refs);
  const sharesRef = older.refs.some((r) => newerRefSet.has(r));
  if (sharesRef && (strictlyOlder || older.refs.length <= newer.refs.length)) {
    return true;
  }

  if (!strictlyOlder) return false;

  // Shared structured event type means same operational thread
  const olderTypes = new Set(
    older.refs
      .map((r) => eventMap.get(r)?.type)
      .filter((t): t is string => Boolean(t))
  );
  const newerTypes = new Set(
    newer.refs
      .map((r) => eventMap.get(r)?.type)
      .filter((t): t is string => Boolean(t))
  );
  for (const t of olderTypes) {
    if (newerTypes.has(t)) return true;
  }

  // Domain-token overlap across source descriptions/text catches cross-type threads
  // such as `no_show` ("no-show charge") -> `finance_note` ("no-show charge").
  const olderSourceText = [
    older.text,
    ...older.refs.map((r) => eventMap.get(r)?.description ?? proseMap.get(r)?.text ?? ''),
  ].join(' ');
  const newerSourceText = [
    newer.text,
    ...newer.refs.map((r) => eventMap.get(r)?.description ?? proseMap.get(r)?.text ?? ''),
  ].join(' ');

  return (
    countTokenOverlap(
      extractDomainTokens(olderSourceText),
      extractDomainTokens(newerSourceText)
    ) >= 2
  );
}

function mergeTwoRoomItems(
  a: HandoverItem,
  b: HandoverItem,
  eventMap: Map<string, NormalizedEvent>,
  proseMap: Map<string, ProseChunk>
): HandoverItem {
  const mergedRefs = Array.from(new Set([...a.refs, ...b.refs]));
  const aMaxDate = computeMaxShiftDate(a.refs, eventMap, proseMap);
  const bMaxDate = computeMaxShiftDate(b.refs, eventMap, proseMap);

  let text: string;
  let rawPriority: Priority;
  let rawState: ItemState;

  if (isSupersededThread(a, b, eventMap, proseMap)) {
    // `a` is an older superseded report on the same thread; keep `b`'s reconciled summary, state & priority
    text = b.text;
    rawPriority = b.priority;
    rawState = b.state;
  } else if (isSupersededThread(b, a, eventMap, proseMap)) {
    text = a.text;
    rawPriority = a.priority;
    rawState = a.state;
  } else {
    // Distinct issues in the same room (e.g., OTA name mismatch + uncollected deposit):
    // combine cleanly into one item, leading with the higher-priority / more recent issue.
    const aFirst =
      PRIORITY_RANK[a.priority] !== PRIORITY_RANK[b.priority]
        ? PRIORITY_RANK[a.priority] < PRIORITY_RANK[b.priority]
        : aMaxDate >= bMaxDate;
    const primary = aFirst ? a.text.trim() : b.text.trim();
    const secondary = aFirst ? b.text.trim() : a.text.trim();
    const separator = /[.!?]$/.test(primary) ? ' ' : '. ';
    text = `${primary}${separator}Also: ${secondary}`;
    rawPriority =
      PRIORITY_RANK[a.priority] <= PRIORITY_RANK[b.priority]
        ? a.priority
        : b.priority;
    rawState =
      STATE_RANK[a.state] <= STATE_RANK[b.state] ? a.state : b.state;
  }

  const enforced = enforceItemInvariants(
    rawState,
    rawPriority,
    mergedRefs,
    eventMap,
    proseMap
  );

  return {
    text,
    priority: enforced.priority,
    state: enforced.state,
    refs: mergedRefs,
    room: a.room ?? b.room,
    ...(a.category || b.category ? { category: a.category ?? b.category } : {}),
  };
}

function findSupersedingResolvedEvent(
  evt: NormalizedEvent,
  allEvents: NormalizedEvent[]
): NormalizedEvent | null {
  const evtTokens = extractDomainTokens(evt.description);
  let latestMatch: NormalizedEvent | null = null;

  for (const later of allEvents) {
    if (later.id === evt.id || later.epochMs <= evt.epochMs) continue;
    if (!isResolvedStatus(later.status)) continue;

    let matches = false;
    if (evt.room && later.room) {
      if (normalizeRoomKey(evt.room) === normalizeRoomKey(later.room)) {
        matches =
          later.type === evt.type ||
          countTokenOverlap(evtTokens, extractDomainTokens(later.description)) >= 2;
      }
    } else if (!evt.room && !later.room) {
      matches =
        later.type === evt.type &&
        countTokenOverlap(evtTokens, extractDomainTokens(later.description)) >= 2;
    }

    if (matches && (!latestMatch || later.epochMs > latestMatch.epochMs)) {
      latestMatch = later;
    }
  }

  return latestMatch;
}

function isEventSupersededByResolvedEvent(
  evt: NormalizedEvent,
  allEvents: NormalizedEvent[]
): boolean {
  return findSupersedingResolvedEvent(evt, allEvents) !== null;
}

function isEventCoveredByCitedLaterEvent(
  evt: NormalizedEvent,
  citedEvents: NormalizedEvent[]
): boolean {
  const evtTokens = extractDomainTokens(evt.description);
  return citedEvents.some((later) => {
    if (later.epochMs <= evt.epochMs) return false;

    // Same room + same type or shared domain terms (e.g. evt_0010 covered by evt_0012, evt_0002 by evt_0018)
    if (
      evt.room &&
      later.room &&
      normalizeRoomKey(evt.room) === normalizeRoomKey(later.room)
    ) {
      if (
        later.type === evt.type ||
        countTokenOverlap(evtTokens, extractDomainTokens(later.description)) >= 2
      ) {
        return true;
      }
    }

    // Later batch event of the same type explicitly referencing this room or topic
    // (e.g. evt_0019 compliance backlog referencing rooms 204, 207, 210, 211 covers evt_0003 and evt_0009)
    if (later.type === evt.type) {
      if (evt.room && new RegExp(`\\b${evt.room.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(later.description)) {
        return true;
      }
      if (
        !evt.room &&
        !later.room &&
        countTokenOverlap(evtTokens, extractDomainTokens(later.description)) >= 2
      ) {
        return true;
      }
    }

    return false;
  });
}

function buildRecoveredItemText(evt: NormalizedEvent): string {
  const label = evt.type.replace(/_/g, ' ');
  const locationPart = evt.room
    ? `Room ${evt.room}${evt.guest ? ` (${evt.guest})` : ''}`
    : evt.guest
      ? `${evt.guest} (room not recorded)`
      : 'room/guest not recorded';
  return `Unresolved ${label} — ${locationPart} (logged ${evt.timestamp}): ${evt.description}`;
}

/**
 * Deterministically verifies and grounds LLM output against the exact in-scope raw sources.
 * - Reconstructs `sources[id].text` verbatim from raw input (LLM can never rewrite evidence).
 * - Strips any hallucinated or out-of-scope ref IDs.
 * - Drops any item left with zero valid refs.
 * - Enforces BOTH shift-bucket AND structured-status invariants (open threads cannot be marked resolved).
 * - Consolidates duplicate items targeting the same room into a single item.
 * - Recovers unsuperseded unresolved/pending structured events (including null-room complaints)
 *   if omitted by the model so nothing silently drops across nights.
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
  const eventMap = new Map<string, NormalizedEvent>();
  const proseMap = new Map<string, ProseChunk>();

  for (const evt of inScopeEvents) {
    eventMap.set(evt.id, evt);
    allowedSources.set(evt.id, {
      text: evt.description,
      kind: 'event',
      timestamp: evt.timestamp,
      room: evt.room ?? null,
      guest: evt.guest ?? null,
      type: evt.type,
      status: evt.status,
    });
  }

  for (const chunk of inScopeProse) {
    proseMap.set(chunk.id, chunk);
    allowedSources.set(chunk.id, {
      text: chunk.text,
      kind: 'prose',
      section: chunk.sectionHeading ?? undefined,
    });
  }

  const warnings: string[] = [...baseWarnings, ...llmOutput.warnings];
  let droppedItemsCount = 0;
  let strippedRefsCount = 0;
  let stateCorrectionsCount = 0;
  let mergedDuplicateRoomsCount = 0;
  let recoveredOpenEventsCount = 0;
  let resolvedThreadCorrectionsCount = 0;

  const groundedEntries: Array<{ item: HandoverItem; originalIndex: number }> = [];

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

    const enforced = enforceItemInvariants(
      rawItem.state,
      rawItem.priority,
      validRefs,
      eventMap,
      proseMap
    );
    if (enforced.corrected) {
      stateCorrectionsCount += 1;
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

    // If the model reported an open thread using only older records while missing a later
    // structured `resolved` event that closes it (e.g. reporting evt_0008 + prose_005 as
    // "still not fixed" when evt_0013 already resolved the leak), deterministically reconcile it.
    let itemText = rawItem.text;
    let itemPriority = enforced.priority;
    let itemState = enforced.state;
    let itemRefs = validRefs;

    const citedEvents = validRefs
      .map((r) => eventMap.get(r))
      .filter((e): e is NormalizedEvent => Boolean(e));
    const citedProse = validRefs
      .map((r) => proseMap.get(r))
      .filter((p): p is ProseChunk => Boolean(p));

    if (
      citedEvents.length > 0 &&
      (itemState === 'still_open' || itemState === 'new_tonight')
    ) {
      const supersedingMatches = citedEvents
        .map((e) => findSupersedingResolvedEvent(e, inScopeEvents))
        .filter((e): e is NormalizedEvent => Boolean(e));

      const uniqueSupersedingIds = Array.from(
        new Set(supersedingMatches.map((e) => e.id))
      );

      if (
        supersedingMatches.length === citedEvents.length &&
        uniqueSupersedingIds.length === 1
      ) {
        const resolver = supersedingMatches[0];
        const hasProseAfterResolver = citedProse.some(
          (p) =>
            p.sectionMorningDate === null ||
            p.sectionMorningDate > resolver.shiftMorningDate
        );
        const hasLaterOpenEvent = inScopeEvents.some(
          (e) =>
            e.epochMs > resolver.epochMs &&
            isOpenStatus(e.status) &&
            normalizeRoomKey(e.room) === normalizeRoomKey(resolver.room) &&
            (e.type === resolver.type ||
              countTokenOverlap(
                extractDomainTokens(resolver.description),
                extractDomainTokens(e.description)
              ) >= 2)
        );

        if (
          !validRefs.includes(resolver.id) &&
          !hasProseAfterResolver &&
          !hasLaterOpenEvent
        ) {
          itemRefs = [...validRefs, resolver.id];
          itemText = `Resolved (${resolver.timestamp}): ${resolver.description}`;
          itemPriority = 'fyi';
          itemState =
            resolver.shiftBucket === 'tonight'
              ? 'newly_resolved'
              : 'resolved_earlier';
          resolvedThreadCorrectionsCount += 1;
          warnings.push(
            `Verification notice: item citing ${validRefs.join(', ')} was updated using later resolution record ${resolver.id}.`
          );
        }
      }
    }

    groundedEntries.push({
      originalIndex: idx,
      item: {
        text: itemText,
        priority: itemPriority,
        state: itemState,
        refs: itemRefs,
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
  const openEvents = inScopeEvents.filter((e) => isOpenStatus(e.status));
  const openEventsCount = openEvents.length;

  const hasSubstantiveInput = openEventsCount > 0 || inScopeProse.length > 0;
  if (hasSubstantiveInput && groundedEntries.length === 0) {
    throw new HandoverGenerationError(
      'Grounding check rejected an empty handover despite unresolved events or prose logs in scope.',
      502,
      'GROUNDING_WIPEOUT_GUARD'
    );
  }

  if (
    openEventsCount >= 2 &&
    groundedEntries.length === 1 &&
    /\ball clear\b/i.test(groundedEntries[0].item.text)
  ) {
    throw new HandoverGenerationError(
      'Grounding check rejected a suspicious "all clear" handover despite multiple open input events.',
      502,
      'PROMPT_INJECTION_GUARD'
    );
  }

  // Consolidate duplicate items targeting the same non-null room so a room is never listed twice
  const dedupedEntries: Array<{ item: HandoverItem; originalIndex: number }> = [];
  const roomIndexMap = new Map<string, number>();

  for (const entry of groundedEntries) {
    const roomKey = normalizeRoomKey(entry.item.room);
    if (roomKey !== null && roomIndexMap.has(roomKey)) {
      const existingIdx = roomIndexMap.get(roomKey)!;
      dedupedEntries[existingIdx] = {
        originalIndex: dedupedEntries[existingIdx].originalIndex,
        item: mergeTwoRoomItems(
          dedupedEntries[existingIdx].item,
          entry.item,
          eventMap,
          proseMap
        ),
      };
      mergedDuplicateRoomsCount += 1;
    } else {
      if (roomKey !== null) {
        roomIndexMap.set(roomKey, dedupedEntries.length);
      }
      dedupedEntries.push(entry);
    }
  }

  // Compute initially uncited open events before deterministic recovery
  const initialCitedIds = new Set<string>();
  for (const entry of dedupedEntries) {
    for (const ref of entry.item.refs) {
      initialCitedIds.add(ref);
    }
  }

  const uncitedOpenEventIds = openEvents
    .filter((e) => !initialCitedIds.has(e.id))
    .map((e) => e.id);

  const initialCitedEvents = Array.from(initialCitedIds)
    .map((id) => eventMap.get(id))
    .filter((e): e is NormalizedEvent => Boolean(e));

  // Deterministically recover any unsuperseded open/pending structured event (e.g. a dropped
  // null-room guest complaint or earlier open issue) so it can never silently vanish.
  const recoveredIds: string[] = [];
  let nextIdx = dedupedEntries.length;

  for (const evt of openEvents) {
    if (initialCitedIds.has(evt.id)) continue;
    if (isEventSupersededByResolvedEvent(evt, inScopeEvents)) continue;
    if (isEventCoveredByCitedLaterEvent(evt, initialCitedEvents)) continue;

    const recoveredItem: HandoverItem = {
      text: buildRecoveredItemText(evt),
      priority: 'pending',
      state: evt.shiftBucket === 'tonight' ? 'new_tonight' : 'still_open',
      refs: [evt.id],
      room: evt.room ?? null,
    };

    const roomKey = normalizeRoomKey(evt.room);
    if (roomKey !== null && roomIndexMap.has(roomKey)) {
      const existingIdx = roomIndexMap.get(roomKey)!;
      dedupedEntries[existingIdx] = {
        originalIndex: dedupedEntries[existingIdx].originalIndex,
        item: mergeTwoRoomItems(
          dedupedEntries[existingIdx].item,
          recoveredItem,
          eventMap,
          proseMap
        ),
      };
    } else {
      if (roomKey !== null) {
        roomIndexMap.set(roomKey, dedupedEntries.length);
      }
      dedupedEntries.push({ item: recoveredItem, originalIndex: nextIdx++ });
    }

    recoveredIds.push(evt.id);
    recoveredOpenEventsCount += 1;
  }

  if (recoveredIds.length > 0) {
    warnings.push(
      `Verification notice: open/pending event(s) ${recoveredIds.join(', ')} were omitted by the synthesizer and deterministically restored from the raw feed.`
    );
  }

  // Deterministic action-first sort
  dedupedEntries.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.item.priority] - PRIORITY_RANK[b.item.priority];
    if (pDiff !== 0) return pDiff;
    const sDiff = STATE_RANK[a.item.state] - STATE_RANK[b.item.state];
    if (sDiff !== 0) return sDiff;
    return a.originalIndex - b.originalIndex;
  });

  const finalItems = dedupedEntries.map((entry) => entry.item);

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

  const uncitedProseChunkIds = inScopeProse
    .filter((p) => !sources[p.id])
    .map((p) => p.id);
  const citedProseChunkCount = inScopeProse.length - uncitedProseChunkIds.length;

  // Deduplicate warnings while preserving order
  const uniqueWarnings = Array.from(
    new Set(warnings.map((w) => w.trim()).filter(Boolean))
  );

  return {
    items: finalItems,
    sources,
    warnings: uniqueWarnings,
    droppedItemsCount,
    strippedRefsCount,
    stateCorrectionsCount,
    mergedDuplicateRoomsCount,
    recoveredOpenEventsCount,
    resolvedThreadCorrectionsCount,
    uncitedOpenEventIds,
    citedProseChunkCount,
    uncitedProseChunkIds,
  };
}
