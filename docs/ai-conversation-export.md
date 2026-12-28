# AI Conversation Export — Vouch Night-Shift Handover Assessment

**Session Date:** 2026-12-28 (12:23 – 13:18 UTC+7)  
**Scope:** End-to-end analysis, architecture, implementation, live OpenRouter debugging, requirement audit, safe rollback, dedicated Vercel deployment, and visual QA.  
*(Note: API key redacted for security.)*

---

### Turn 1 — Engineer (12:23)
> analyze this assessment project and Please start with BRIEF.md. The task is intentionally scoped for a focused two-hour session. We're looking for clear thinking and practical tradeoffs rather than a fully polished solution.

### Turn 1 — AI Assistant (12:24)
Read `BRIEF.md`, `README.md`, `data/events.json`, and `data/night-logs.md`. Mapped all 8 operational traps (out-of-order `evt_0014` & `evt_0024`, Simplified Chinese prose `prose_006`/`prose_010`, ambiguous relative dates for Rooms 208 & 309, Room 205 empty-room contradiction, incomplete `evt_0015`/`evt_0023`, waived-deposit trap `evt_0025`, and prompt injection `evt_0026`). Proposed a hybrid deterministic + constrained LLM architecture and asked for stack choices.

---

### Turn 2 — Engineer (12:29)
> 1. Use openrouter with this api key `sk-or-v1-••••••••`
> 2. deployment vercel
> 3. React + Vite + TypeScript

### Turn 2 — AI Assistant (12:33 – 12:39)
Built Express + Zod + React/Vite + Vercel serverless API and ran live OpenRouter synthesis for `2026-05-29` and `2026-05-30`:
- **Bug #1:** OpenRouter returned `HTTP 402` (default 65,536 `max_tokens` exceeded credit budget) → fixed with `max_tokens: 4096`.
- **Bug #2:** Live output mislabeled earlier prose (`prose_009`, `prose_010`) as `new_tonight` on May 29 and tonight-only events (`evt_0022`, `evt_0025`) as `newly_resolved` on May 30 → added deterministic shift-bucket state invariants in `server/grounding.ts` (`9cdac7e`) + 19 Vitest unit/API/XSS tests (`d0ed75c`). Re-run logged `stateCorrectionsCount: 4` and passed 19/19 tests.

---

### Turn 3 — Engineer (12:48)
> Error: No Next.js version detected. Make sure your package.json has "next" in either "dependencies" or "devDependencies". Also check your Root Directory setting matches the directory of your package.json file.

### Turn 3 — AI Assistant (12:49)
Diagnosed that the linked Vercel project had its Framework Preset set to Next.js. Added `"framework": "vite"` in `vercel.json` (`b41d343`), redeployed cleanly, and verified SPA root, `/api/health`, empty-feed warning, malformed JSON `400`, and live `POST /handover`.

---

### Turn 4 — Engineer (12:57)
> check BRIEF.md already expectation or not?

### Turn 4 — AI Assistant (12:58)
Ran a live requirement-by-requirement audit on both `2026-05-29` and `2026-05-30`. Confirmed core invariants passed (`missingSources: 0`, `evt_0014` excluded on May 29, `evt_0026` neutralized on May 30), and flagged one minor gap: Room 309's item text still resolved `"tomorrow morning"` to `2026-05-30 morning` even though `warnings` flagged it as ambiguous.

---

### Turn 5 — Engineer (13:00)
> revert website erwinhermanto.com please

### Turn 5 — AI Assistant (13:01)
Immediately rolled back `www.erwinhermanto.com` via `vercel rollback` to the previous portfolio deployment (verified `HTTP 200` and `<title>Erwin Hermanto | Software Engineer Portfolio</title>`) and removed local `.vercel/` to prevent accidental overwrites.

---

### Turn 6 — Engineer (13:02)
> check new project in my github with name front-desk

### Turn 6 — AI Assistant (13:03)
Checked GitHub (`erwinhermantodev`) and Vercel (`erwinhermantodevs-projects`): found the new Vercel project `front-desk` (created 1m ago, Node 26.x, no production deployment yet) and noted that the GitHub repo was not created yet. Offered to link `front-desk`, set `OPENROUTER_API_KEY`, apply the relative-date polish, deploy, and update `README.md`.

---

### Turn 7 — Engineer (13:04)
> yes please
> 1. Link this workspace to Vercel project front-desk, configure OPENROUTER_API_KEY on it, apply the quick relative-date prompt polish (Rooms 208 & 309), deploy it to production, and update README.md with the live front-desk URL.
> 2. If you create a GitHub repo for submission (e.g., erwinhermantodev/front-desk), share its URL and I can push the full un-squashed commit history to it as well.

### Turn 7 — AI Assistant (13:05 – 13:06)
Linked `front-desk`, set `OPENROUTER_API_KEY` as a Production secret, anchored ambiguous relative departure dates directly in item text (`6b448cf`), deployed to `https://front-desk-dusky.vercel.app`, updated `README.md` (`1d71164`), and verified both `2026-05-29` and `2026-05-30` live.

---

### Turn 8 — Engineer (13:13 – 13:15)
> this is the result *[uploaded full-page screenshot of live UI on front-desk-dusky.vercel.app for Sat 30 May]*
>
> jadi udah sesuai BRIEF.md atau belum?
>
> iya *(confirmed applying the 3 UI & FYI polish tweaks)*

### Turn 8 — AI Assistant (13:16 – 13:17)
Reviewed the live UI screenshot, confirmed all `BRIEF.md` criteria were satisfied, and shipped the final polish (`5323cc4`: stop merging unrelated rooms/nights in FYI, eliminate synthetic `Txx:xx:xx` timestamps, tidy header Cutoff label).

---

### Turn 9 — Engineer (13:42 – 13:45)
> *(Chose Option 2 — run a live stress-test & QA check)*  
> nomor 2 *(Repeat Consistency Check: 2 identical live runs for `2026-05-30`)*  
> iya boleh *(approved general prose-recall fix & re-verification)*

### Turn 9 — AI Assistant (13:43 – 13:46)
Ran 2 sequential live requests against `https://front-desk-dusky.vercel.app/handover`:
- Both runs matched 100% on `sources` (`25/25`, `stateDrifts=0`, `presenceDrifts=0`), **but caught a real regression**: `prose_010` (Room 208 Simplified Chinese locked safe) was dropped in both runs because free-text prose lacks a JSON `status` field.
- Shipped a general fix (`11c4cf9`): require unresolved prose incidents in any language to stay open until explicitly resolved + log `citedProseChunkCount` in `server/grounding.ts`.

---

### Turn 10 — Engineer (13:51)
> use this key `sk-or-v1-••••••••`  
> and use free model please

### Turn 10 — AI Assistant (13:52 – 14:00)
When re-running the repeat check, caught that the initial OpenRouter key had hit its `$0.08` free starter ceiling (`HTTP 402`). Benchmarked all `:free` OpenRouter models: reasoning models initially timed out (>45s) until passing `reasoning: { enabled: false }`, unlocking **`nvidia/nemotron-3.5-super-vl:free`** at `$0` cost with `stateDrifts=0`, `has208=true`, and `has214=true` (`9a1006e`). Also spotted a room-badge misattribution on Run 1 (`evt_0022` Room 117 tagged as `214`) and locked it down deterministically in `server/grounding.ts` + unit test (**20/20 Vitest tests passing**).
