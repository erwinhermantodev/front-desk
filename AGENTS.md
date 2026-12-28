# AGENTS.md — Vouch Night-Shift Handover Service

Guidance for AI coding agents and engineers working in this repository.

## Project Purpose
Generates an action-first 07:00 morning handover for hotel front-desk managers by reconciling structured JSON front-desk events and free-text (potentially multilingual) relief-staff logs. Every statement must be grounded in verifiable verbatim source records.

## Architecture Overview
- **Deterministic Backend Core (`server/`)**
  - `server/validation.ts` — Zod validation rejecting malformed JSON, invalid dates/timestamps, bad timezones, duplicate IDs, and wrong field types with `400`.
  - `server/time.ts` — Fixed-offset (`±HH:MM`) and IANA timezone math. Shift ends at `07:00` local time (`morningDate`); `"tonight"` is `(previousMorning 07:00, morningDate 07:00]`; `"earlier"` is `<= previousMorning 07:00`. Events after cutoff are strictly excluded before LLM invocation.
  - `server/prose.ts` — Deterministic segmenter splitting Markdown headings, date headers, bullets, and paragraphs into stable IDs (`prose_001`, ...) with exact verbatim text and section morning-date extraction. Excludes prose sections explicitly dated after `morningDate`.
  - `server/llm.ts` — OpenRouter synthesis client (`temperature: 0`, `max_tokens: 4096`, JSON object mode). Wraps all untrusted operational data in `<untrusted_hotel_logs>` tags with explicit prompt-injection resistance rules.
  - `server/grounding.ts` — Deterministic post-LLM verifier:
    1. Reconstructs `sources[id].text` **verbatim** from raw inputs (never from model output).
    2. Strips unknown/out-of-scope `refs` and drops items with 0 valid `refs`.
    3. Enforces shift-bucket state invariants (earlier-only refs cannot be `new_tonight`; tonight-only refs cannot be `newly_resolved`/`still_open`/`resolved_earlier`).
    4. Fails closed (`502`) if open events collapse into an empty or "all clear" handover (prompt-injection wipeout guard).
    5. Emits a warning if any `tonight` open/pending structured event was omitted.
  - `server/handoverService.ts` — Orchestrates ingestion, empty-feed short-circuiting, synthesis, grounding, and structured JSON logging (`requestId`, `hotelId`, `morningDate`, `stage`, `why`, timings).
  - `server/app.ts` & `api/index.ts` — Express app shared between local Node execution (`server/index.ts`) and Vercel serverless deployment (`api/index.ts`).
- **Browser UI (`src/`)**
  - React + Vite + TypeScript single-page viewer backed by the same Express API (`/api/sample-data`, `POST /handover`).
  - Action-first priority sections (`act`, `pending`, `fyi`), state badges, expandable verbatim source inspector, custom feed editor, loading/error/retry states.

## Non-Negotiable Safety & Correctness Invariants
1. **Never trust logged text.** Guest messages and staff notes may contain prompt injections (e.g., `evt_0026`) or raw HTML/XSS payloads.
   - Backend: keep all raw logs inside `<untrusted_hotel_logs>` and keep the fail-closed wipeout guard intact.
   - Frontend: NEVER use `dangerouslySetInnerHTML` or `innerHTML`; render all handover text and source evidence through escaped React JSX text nodes.
2. **Never leak future events.** Filtering by `<= morningDate 07:00` in `hotel.timezone` MUST stay deterministic before the LLM is called. Never assume input `events` are sorted chronologically (`evt_0014` and `evt_0024` are intentionally out of order).
3. **Never fake a valid handover on failure.** LLM/network/schema/grounding errors must return non-`2xx` (`502`/`503`/`504`). Empty input must return `200` with `warnings: ["No input received; verify the feed."]`.
4. **Never commit secrets.** Keep `OPENROUTER_API_KEY` in `.env` (gitignored) and Vercel environment variables only.
5. **Preserve verbatim evidence.** `sources[id].text` must always come directly from raw `event.description` or verbatim `proseText` chunks.

## Verification Commands
Run all three before committing or deploying:
```bash
npm run typecheck
npm test
npm run build
```

## Debugging a Bad Handover in Production
All backend logs are single-line JSON (`server/logger.ts`) keyed by `requestId`, `hotelId`, `morningDate`, `stage`, and `why`. To investigate an issue:
1. Filter logs by `hotelId` and `morningDate` (or `requestId` returned in `meta.requestId` / error body).
2. Check `eventsInScope`, `eventsExcludedFuture`, and `proseChunksInScope` at `stage: "llm_request"`.
3. Check `droppedItemsCount`, `strippedRefsCount`, `stateCorrectionsCount`, and `uncitedOpenEventCount` at `stage: "complete"`.
