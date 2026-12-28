import { z } from 'zod';
import { isValidDateOnly, isValidTimezone, parseEventTimestamp } from './time.js';
import type { HandoverRequest } from './types.js';

const hotelSchema = z
  .object({
    id: z.string().trim().min(1, 'hotel.id must be a non-empty string'),
    name: z.string().trim().min(1, 'hotel.name must be a non-empty string'),
    timezone: z
      .string()
      .trim()
      .refine(isValidTimezone, 'hotel.timezone must be a valid UTC offset (e.g. +08:00) or IANA timezone'),
    rooms: z.number().int().positive().optional(),
  })
  .passthrough();

const eventSchema = z
  .object({
    id: z.string().trim().min(1, 'event.id must be a non-empty string'),
    timestamp: z.string().trim().min(1, 'event.timestamp must be a non-empty ISO-8601 string'),
    type: z.string().trim().min(1, 'event.type must be a non-empty string'),
    room: z.string().nullable().optional(),
    guest: z.string().nullable().optional(),
    description: z.string(),
    status: z.string().trim().min(1, 'event.status must be a non-empty string'),
  })
  .passthrough();

const handoverRequestSchema = z
  .object({
    hotel: hotelSchema,
    events: z.array(eventSchema),
    proseText: z.string(),
    morningDate: z
      .string()
      .trim()
      .refine(isValidDateOnly, 'morningDate must be a valid YYYY-MM-DD calendar date'),
  })
  .superRefine((data, ctx) => {
    const seenIds = new Set<string>();
    data.events.forEach((evt, idx) => {
      const parsed = parseEventTimestamp(evt.timestamp, data.hotel.timezone);
      if (parsed === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['events', idx, 'timestamp'],
          message: `Invalid ISO-8601 timestamp: "${evt.timestamp}"`,
        });
      }
      if (seenIds.has(evt.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['events', idx, 'id'],
          message: `Duplicate event id: "${evt.id}"`,
        });
      }
      seenIds.add(evt.id);
    });
  });

export interface ValidationFailure {
  ok: false;
  error: string;
  details: Array<{ path: string; message: string }>;
}

export interface ValidationSuccess {
  ok: true;
  data: HandoverRequest;
}

export function validateHandoverRequest(
  body: unknown
): ValidationSuccess | ValidationFailure {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      ok: false,
      error: 'Request body must be a JSON object',
      details: [{ path: '', message: 'Expected JSON object with hotel, events, proseText, morningDate' }],
    };
  }

  const parsed = handoverRequestSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'Invalid handover request payload',
      details: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
  }

  return { ok: true, data: parsed.data };
}
