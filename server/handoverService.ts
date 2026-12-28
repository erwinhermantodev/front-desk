import crypto from 'node:crypto';
import type {
  HandoverRequest,
  HandoverResponse,
  NormalizedEvent,
} from './types.js';
import {
  computeEventShiftMorningDate,
  computeShiftWindow,
  parseEventTimestamp,
} from './time.js';
import { parseProseLogs } from './prose.js';
import { type LlmProvider, OpenRouterLlmProvider } from './llm.js';
import { verifyAndGroundOutput } from './grounding.js';
import { logStructured } from './logger.js';

export async function generateHandoverReport(
  req: HandoverRequest,
  provider: LlmProvider = new OpenRouterLlmProvider(),
  requestId: string = crypto.randomUUID()
): Promise<HandoverResponse> {
  const startMs = Date.now();
  const window = computeShiftWindow(req.morningDate, req.hotel.timezone);

  const hasEvents = req.events.length > 0;
  const hasProse = req.proseText.trim().length > 0;

  if (!hasEvents && !hasProse) {
    logStructured('warn', 'Empty handover feed received', {
      requestId,
      hotelId: req.hotel.id,
      morningDate: req.morningDate,
      stage: 'ingest',
      why: 'Both events array and proseText are empty; returning warning instead of claiming all clear.',
      durationMs: Date.now() - startMs,
    });

    return {
      morningDate: req.morningDate,
      items: [],
      sources: {},
      warnings: ['No input received; verify the feed.'],
      meta: {
        hotelId: req.hotel.id,
        hotelName: req.hotel.name,
        timezone: req.hotel.timezone,
        shiftCutoff: window.cutoffIso,
        eventsReceived: 0,
        eventsInScope: 0,
        eventsExcludedFuture: 0,
        proseChunksInScope: 0,
        proseChunksExcludedFuture: 0,
        requestId,
      },
    };
  }

  // Filter and sort structured events strictly by timestamp <= cutoff
  const inScopeEvents: NormalizedEvent[] = [];
  let eventsExcludedFuture = 0;

  for (const evt of req.events) {
    const epochMs = parseEventTimestamp(evt.timestamp, req.hotel.timezone);
    if (epochMs === null) {
      // Should already be caught by validation, defensive guard
      continue;
    }
    if (epochMs > window.cutoffEpochMs) {
      eventsExcludedFuture += 1;
      continue;
    }
    const shiftBucket =
      epochMs > window.previousCutoffEpochMs ? 'tonight' : 'earlier';
    const shiftMorningDate = computeEventShiftMorningDate(
      epochMs,
      req.hotel.timezone
    );
    inScopeEvents.push({
      ...evt,
      epochMs,
      shiftBucket,
      shiftMorningDate,
    });
  }

  inScopeEvents.sort((a, b) => a.epochMs - b.epochMs);

  // Segment and filter prose logs by section date
  const proseResult = parseProseLogs(req.proseText, req.morningDate);
  const baseWarnings: string[] = [];

  if (proseResult.hasUndatedChunks) {
    baseWarnings.push(
      'Some free-text log entries had no parseable shift date; included with caution—verify original dates.'
    );
  }

  // If input was provided, but EVERY record was strictly after the requested morningDate cutoff
  if (inScopeEvents.length === 0 && proseResult.inScopeChunks.length === 0) {
    logStructured('warn', 'All supplied records occur after shift cutoff', {
      requestId,
      hotelId: req.hotel.id,
      morningDate: req.morningDate,
      stage: 'filter',
      why: `Excluded ${eventsExcludedFuture} future event(s) and ${proseResult.excludedFutureChunks.length} future prose chunk(s) after ${window.cutoffIso}.`,
      eventsReceived: req.events.length,
      eventsExcludedFuture,
      proseChunksExcludedFuture: proseResult.excludedFutureChunks.length,
      durationMs: Date.now() - startMs,
    });

    return {
      morningDate: req.morningDate,
      items: [],
      sources: {},
      warnings: [
        `No records found on or before ${window.cutoffIso}; all supplied entries occur after this shift cutoff.`,
      ],
      meta: {
        hotelId: req.hotel.id,
        hotelName: req.hotel.name,
        timezone: req.hotel.timezone,
        shiftCutoff: window.cutoffIso,
        eventsReceived: req.events.length,
        eventsInScope: 0,
        eventsExcludedFuture,
        proseChunksInScope: 0,
        proseChunksExcludedFuture: proseResult.excludedFutureChunks.length,
        requestId,
      },
    };
  }

  logStructured('info', 'Starting handover synthesis', {
    requestId,
    hotelId: req.hotel.id,
    morningDate: req.morningDate,
    stage: 'llm_request',
    model: provider.modelName,
    eventsReceived: req.events.length,
    eventsInScope: inScopeEvents.length,
    eventsExcludedFuture,
    proseChunksInScope: proseResult.inScopeChunks.length,
    proseChunksExcludedFuture: proseResult.excludedFutureChunks.length,
  });

  const rawLlm = await provider.generateHandover({
    hotel: req.hotel,
    window,
    events: inScopeEvents,
    proseChunks: proseResult.inScopeChunks,
  });

  const grounded = verifyAndGroundOutput(
    rawLlm,
    inScopeEvents,
    proseResult.inScopeChunks,
    baseWarnings
  );

  const durationMs = Date.now() - startMs;
  logStructured('info', 'Handover generated and grounded', {
    requestId,
    hotelId: req.hotel.id,
    morningDate: req.morningDate,
    stage: 'complete',
    model: provider.modelName,
    itemCount: grounded.items.length,
    sourceCount: Object.keys(grounded.sources).length,
    warningCount: grounded.warnings.length,
    droppedItemsCount: grounded.droppedItemsCount,
    strippedRefsCount: grounded.strippedRefsCount,
    stateCorrectionsCount: grounded.stateCorrectionsCount,
    mergedDuplicateRoomsCount: grounded.mergedDuplicateRoomsCount,
    recoveredOpenEventsCount: grounded.recoveredOpenEventsCount,
    resolvedThreadCorrectionsCount: grounded.resolvedThreadCorrectionsCount,
    uncitedOpenEventCount: grounded.uncitedOpenEventIds.length,
    citedProseChunkCount: grounded.citedProseChunkCount,
    uncitedProseChunkCount: grounded.uncitedProseChunkIds.length,
    durationMs,
  });

  return {
    morningDate: req.morningDate,
    items: grounded.items,
    sources: grounded.sources,
    warnings: grounded.warnings,
    meta: {
      hotelId: req.hotel.id,
      hotelName: req.hotel.name,
      timezone: req.hotel.timezone,
      shiftCutoff: window.cutoffIso,
      eventsReceived: req.events.length,
      eventsInScope: inScopeEvents.length,
      eventsExcludedFuture,
      proseChunksInScope: proseResult.inScopeChunks.length,
      proseChunksExcludedFuture: proseResult.excludedFutureChunks.length,
      model: provider.modelName,
      requestId,
    },
  };
}
