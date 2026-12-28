# Vouch Night-Shift Handover Service

Generates a grounded, action-first **07:00 morning handover** for hotel front-desk managers by reconciling structured JSON front-desk events (`data/events.json`) and free-text, potentially multilingual relief-staff logs (`data/night-logs.md`).

Includes a React + Vite + TypeScript browser view backed by the same Express API.

## Quick Start (Local)

```bash
npm install
cp .env.example .env
# Add your OPENROUTER_API_KEY in .env
npm run dev
```

- Frontend (Vite dev server): `http://localhost:5173`
- Backend API: `http://localhost:3001`

Or run the production build locally as a single server:

```bash
npm run build
npm start
```

## Verification

```bash
npm run typecheck
npm test
npm run build
```

## Live Deployment

- **Browser View:** `https://front-desk-dusky.vercel.app`
- **API Endpoint:** `POST https://front-desk-dusky.vercel.app/handover`
- **Health Check:** `GET https://front-desk-dusky.vercel.app/api/health`

## Sample `curl` Commands

Generate a handover for **30 May 2026** using the provided dataset against the deployed API:

```bash
node -e "
const fs = require('fs');
const ev = JSON.parse(fs.readFileSync('data/events.json', 'utf8'));
const proseText = fs.readFileSync('data/night-logs.md', 'utf8');
console.log(JSON.stringify({
  hotel: ev.hotel,
  events: ev.events,
  proseText,
  morningDate: '2026-05-30'
}));
" | curl -sS -X POST "https://front-desk-dusky.vercel.app/handover" \
  -H "Content-Type: application/json" \
  --data-binary @- | jq .
```

Empty feed check (returns warning rather than claiming all clear):

```bash
curl -sS -X POST "https://front-desk-dusky.vercel.app/handover" \
  -H "Content-Type: application/json" \
  -d '{
    "hotel": { "id": "lumen-sg", "name": "Lumen Boutique Hotel", "timezone": "+08:00" },
    "events": [],
    "proseText": "",
    "morningDate": "2026-05-30"
  }' | jq .
```

## Deploying to Vercel

This project includes [vercel.json](vercel.json) and [api/index.ts](api/index.ts) configured to serve both the Vite React build (`dist/`) and the Express API (`/handover`, `/api/*`):

```bash
npx vercel login
npx vercel env add OPENROUTER_API_KEY production
npx vercel --prod
```

## Key Docs
- [BRIEF.md](BRIEF.md) — Assessment requirements
- [AGENTS.md](AGENTS.md) — Architecture, invariants, and debugging guide
- [DECISIONS.md](DECISIONS.md) — Design tradeoffs, grounding defense, and verified fixes
