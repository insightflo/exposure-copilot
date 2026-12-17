# Exposure Copilot

An OpenUI Application-track build for the **OpenUI Burn The Chat** buildathon.

Exposure Copilot turns the **Exposure stage-4** fleet-exposure backend into live,
interactive operational screens. Ask what is exposed today, who carries the risk,
which advisories matter, or what today's patch plan should be, and OpenUI renders
a composed answer (KPIs, charts, tables, next actions) instead of a wall of text.

> Built with [OpenUI](https://openui.com). The answer components come from
> `@openuidev/intelligent-ui-library`; the model composes them in OpenUI Lang.

A 1:52 walkthrough is included at [demo/Exposure_Copilot_demo.mp4](demo/Exposure_Copilot_demo.mp4).

## What it does

- **Exposure posture** — open exposures, overdue count, exploited count,
  accepted-risk count and weighted risk at the latest backend day.
- **Risk by team and advisory** — bar charts and top-risky exposure tables.
- **Patch plans** — a slot-budgeted plan for a day, with the upgrades, the
  exposures they close and the risk removed if the teams carry them out.
- **Advisory detail** — effective ranges, severity, amendments, withdrawals and
  the deployments exposed to that advisory now.
- **Risk acceptance** — accept the risk of one deployment/advisory pair until a
  day.
- **Deployment policy** — inspect or change criticality and maintenance windows.

All facts and numbers in an answer come from tool calls against the live backend.
The model is instructed never to invent values, and plans are always labelled as
proposals because Exposure plans do not change what a deployment runs until the
team carries them out.

## Architecture

```
Browser
  └─ ExposureChat (AgentInterface, intelligent-ui-library)
       └─ POST /api/chat  (Next.js route, AI SDK v7 UIMessage stream)
            ├─ OpenScale OpenAI-compatible chat completions
            │    (DeepSeek V4.1 Flash, server-side key)
            └─ tools → Exposure stage-4 HTTP API (server-side ops token)
                 ├─ POST /api/chat route executes tool calls
                 └─ final tool-free step is OpenUI Lang, streamed to the renderer
```

- `src/lib/exposure.ts` — typed server-side adapter and tool implementations for
  the Exposure stage-4 API (summary, exposures, advisories, deployments, plans,
  acceptances and deployment changes).
- `src/lib/tools.ts` — the seven model tools with Zod input schemas.
- `src/lib/prompt.ts` — the Exposure Copilot preamble, UI rules, examples and
  guardrails passed to OpenUI's `generateSystemPrompt`.
- `src/lib/ui-stream.ts` — drops narration from tool-call steps so only the final
  OpenUI Lang program reaches the renderer, and collects tool results for the
  integrity check.
- `src/lib/openui-repair.ts` — validates the final program against the built-in
  library schema, checks that every deployment/team/advisory/package/version came
  from the actual tool results, and asks the model for one quiet repair pass when
  a table row is invented or a component prop is malformed.
- `src/lib/models.tsx` — the OpenScale model menu and allowlist.
- `src/components/exposure-chat.tsx` — the chat shell (brand lockup, welcome,
  starters, theme and model switcher).
- `scripts/seed-demo.py` — replays a realistic 18-day fleet quarter through the
  Exposure public API so the demo has live data. Not part of the product path.

## Run it locally

Requirements: Node 20+ (tested on Node 24), Python 3.11+, Docker optional.

### 1. Start the Exposure stage-4 backend

The backend used here is the frozen stage-4 service from the Exposure result
repository. From `.../darkfactory/band-work/result-df5/stage-4`:

```sh
docker build -t exposure-stage4 .
docker run --rm -e PORT=8091 -p 8091:8091 exposure-stage4
```

Or without Docker:

```sh
PORT=8091 DATA_PATH=/tmp/exposure-demo-state.log python3 app.py
```

### 2. Seed the demo fleet

```sh
EXPOSURE_URL=http://127.0.0.1:8091 python3 scripts/seed-demo.py
```

The script resets the backend and replays 18 days of releases, advisories,
amendments, a withdrawal, late-exploited flags, scans, two accepted risks and a
deployment upgrade. Expected result:

```json
{"day": 18, "open_exposures": 14, "overdue": 1, "exploited_open": 3, "risk": 30095}
```

### 3. Configure and run the OpenUI app

```sh
npm install
npm run dev
```

`.env` in this project holds non-secret local demo values:

```dotenv
EXPOSURE_URL=http://127.0.0.1:8091
EXPOSURE_OPS_TOKEN=exposure-ops-demo-token
OPENSCALE_BASE_URL=https://api.openscale.so/v1
OPENSCALE_API_KEY=
```

Set `OPENSCALE_API_KEY` on the server in the environment (never commit it, never
expose it to the browser):

```sh
OPENSCALE_API_KEY="$(cat '/path/to/vault/OPENSCALE_API_KEY')" npm run dev
```

Optional knobs:

- `OPENUI_MODEL_REASONING=low` (default `low`; use `none` to skip reasoning)
- `OPENUI_MAX_OUTPUT_TOKENS=3600`
- `OPENSCALE_BASE_URL` (default `https://api.openscale.so/v1`)

Open `http://localhost:3000`.

## Try these prompts

- "What's exposed today?" → posture screen with KPIs, risk by team/advisory,
  top exposures and next actions.
- "Plan today's patches with 6 slots." → plan proposal with the six upgrades,
  exposures closed and conditional risk removed.
- "Show me our most severe active advisory and who is exposed to it."
- "Accept the risk on prod-etl for ADV-2026-004 until day 30."
- "Show prod-checkout."
- "Change prod-checkout criticality to 4."

## Verify

```sh
npm run typecheck
npm run build
```

The app has also been exercised end-to-end against the seeded backend: posture,
plan, risk acceptance and the rendered browser screens were checked through the
real `/api/chat` route and the OpenUI renderer.

## Scope notes

- Threads are kept in browser memory for the session; there is no account system
  or cloud conversation store.
- The app uses the ops token server-side. Team-facing deployments would use a
  scoped team token instead.
- OpenScale is called directly through its OpenAI-compatible endpoint rather than
  OpenUI Gateway, because this project uses the existing OpenScale plan key. The
  prompt still teaches OpenUI Lang with the full `generateSystemPrompt`.
- Only `plain` ecosystem version ordering is implemented in the app for plan
  impact estimates; other ecosystems fall back to marked probable closures in the
  tool result.
