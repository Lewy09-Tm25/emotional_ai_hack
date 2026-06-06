# Maya Crisis Pre-Triage Voice Agent

Maya is a browser-based crisis-line pre-triage voice agent. It uses ElevenLabs Conversational AI for live microphone conversations, OpenAI for periodic transcript analysis, Redis for shared call state, and a counselor workspace that updates in real time.

This is a prototype system, not a clinical product. Do not deploy it as a real crisis service without clinical review, privacy review, security hardening, human escalation infrastructure, and jurisdiction-specific compliance work.

## What It Does

1. Starts a private ElevenLabs Conversational AI browser-mic session over WebRTC.
2. Captures finalized caller and Maya transcript events from the ElevenLabs client SDK.
3. Stores transcript entries in Redis under `call:{session_id}:transcript`.
4. Runs OpenAI analysis every configured number of finalized caller turns.
5. Stores the latest urgency, prank, and safety state in Redis under `call:{session_id}:state`.
6. Records urgency level changes over time in `call:{session_id}:urgency_history`.
7. Publishes counselor alerts through Redis Pub/Sub and Server-Sent Events.
8. Sends contextual guidance back into the active ElevenLabs conversation when urgency changes.
9. Maintains a Redis-backed counselor case queue ranked by computed priority score.
10. Generates a counselor handoff report when the call ends (re-running analysis first for the latest state).
11. Shows a slide-up report panel with urgency styling, safety overrides, and full transcript.
12. Logs every important system step with structured Pino logs.

## Architecture

```mermaid
flowchart LR
  Browser["React Browser App<br/>ElevenLabs Web SDK"] -->|conversation token| API["Express API"]
  API -->|create/sync agent + token| ElevenLabs["ElevenLabs Conversational AI"]
  Browser <-->|WebRTC voice session| ElevenLabs
  Browser -->|final transcript events| API
  API -->|RPUSH transcript| Redis["Redis"]
  API -->|scheduled analysis| OpenAI["OpenAI Analysis"]
  OpenAI -->|JSON assessment| API
  API -->|HSET state + urgency history| Redis
  API -->|ZADD counselor queue| Redis
  API -->|PUBLISH counselor_alerts| Redis
  Redis -->|SSE alerts| Browser
  Browser -->|sendContextualUpdate| ElevenLabs
  API -->|end call report| OpenAI
  Browser -->|GET counselor sessions| API
```

## UI Layout

The app is a two-column layout:

- **Caller panel (left):** Start/end call controls, live transcript, call duration, and a manual **Run analysis now** button.
- **Counselor workspace (right):** Case assessment, tone guidance, handoff summary, and a collapsible **Prior cases** section at the bottom.

On page load, the counselor workspace starts empty (L0 / “No assessment yet”). It does not auto-select the highest-priority case from Redis. Assessment populates when you start a live call or manually select a prior case from the queue.

### Urgency display levels

Urgency is shown on an L0–L4 scale (see `shared/urgency-levels.ts`):

| Level | Meaning |
|-------|---------|
| L0 | Baseline — no assessment yet |
| L1 | Low urgency |
| L2 | Medium urgency |
| L3 | High urgency |
| L4 | Immediate escalation (`recommended_action: escalate_now`) |

The counselor panel can expand an **urgency timeline** chart per selected case, plotting level changes across call duration.

## Components

### `src/App.tsx`

The main React application. It controls the full call lifecycle:

- Creates a local `sessionId` through `POST /api/session`.
- Requests an ElevenLabs conversation token through `GET /api/elevenlabs/conversation-token`.
- Starts a browser microphone WebRTC conversation with `Conversation.startSession({ conversationToken })`.
- Receives ElevenLabs SDK messages through `onMessage` and normalizes them into `TranscriptEntry` objects.
- Posts final transcript lines to `POST /api/transcript`.
- Subscribes to counselor alerts through `EventSource` on `/api/events/stream`.
- Sends urgency guidance back to the ElevenLabs session with `sendContextualUpdate` when the active call’s analysis changes.
- Loads and refreshes the counselor case queue from `GET /api/counselor/sessions`.
- Ends the call with `conversation.endSession()` and `POST /api/calls/:sessionId/end`.
- Opens the slide-up counselor report panel.

### `src/urgency-timeline.tsx`

Renders the per-case urgency timeline chart from `UrgencySnapshot` data.

### `src/api.ts`

Typed fetch helpers for all browser-to-API calls.

### `src/report.ts`

Renders the handoff report into fixed HTML IDs/classes used by the report panel.

It escapes user/model-provided text before inserting HTML so transcript and report content cannot inject markup into the report panel.

### `src/styles.css`

Contains the full app UI, counselor workspace, case queue, collapsible prior-cases section, urgency timeline, and report panel CSS.

Report panel behaviors:

- Full-screen fixed panel with slide-up animation via `#reportPanel.visible`.
- Sticky report header.
- Urgency color classes for `low`, `medium`, and `high`.
- Hidden Safety Flags and Key Moments sections when arrays are empty.
- Amber prank/safety override banner when `prank_flag && safety_override`.

### `server/index.ts`

Creates the Express API server:

- Enables CORS.
- Parses JSON request bodies.
- Attaches structured HTTP logging with `pino-http`.
- Mounts all API routes under `/api`.
- Converts thrown route errors into JSON responses.

### `server/routes.ts`

Defines the public backend API:

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/health` | Server health check |
| `POST` | `/api/session` | Create a new call session (`sessionId` and `session_id`) |
| `GET` | `/api/elevenlabs/conversation-token` | Create/reuse Maya agent and return WebRTC conversation token |
| `POST` | `/api/transcript` | Store a transcript entry and schedule analysis |
| `POST` | `/api/analysis/:sessionId/run` | Force analysis immediately |
| `GET` | `/api/analysis/:sessionId` | Return latest stored analysis |
| `POST` | `/api/calls/:sessionId/end` | Mark call ended and generate report |
| `GET` | `/api/report/:sessionId` | Fetch or build the final report |
| `GET` | `/api/counselor/sessions` | List all sessions ranked by priority |
| `GET` | `/api/counselor/sessions/:sessionId/urgency-timeline` | Urgency snapshots for a session |
| `GET` | `/api/events/stream` | Counselor SSE stream from Redis Pub/Sub |
| `POST` | `/api/chat` | Text-only turn for simulation/testing (no voice) |

### `server/elevenlabs.ts`

Owns ElevenLabs API calls:

- Uses `ELEVENLABS_API_KEY` only on the server — never exposed to the browser.
- Default voice ID: `QeKcckTBICc3UuWL7ETc`.
- If `ELEVENLABS_AGENT_ID` is set, uses that agent; otherwise creates one via API and caches the ID in Redis (`app:maya:elevenlabs_agent_id`).
- On startup, PATCHes the agent with the current Maya conversation config (`AGENT_CONFIG_VERSION`).
- Requests a conversation token from `/v1/convai/conversation/token` for WebRTC sessions.

Agent configuration highlights:

- **Barge-in enabled:** `interruption` client event, `disable_first_message_interruptions: false`, `turn_eagerness: patient`.
- **Multilingual:** `language_detection` built-in tool plus `language_presets` for Spanish and French first messages.
- **TTS:** Uses `ELEVENLABS_TTS_MODEL` (default `eleven_turbo_v2` — required for English-primary agents).

### `server/analysis.ts`

Implements the background analysis loop:

- Appends transcript entries to Redis Lists.
- Counts finalized caller turns.
- Runs analysis every `ANALYSIS_TURN_INTERVAL` caller turns (debounced by `ANALYSIS_DEBOUNCE_MS`).
- Sends the accumulated transcript to OpenAI using `ANALYSIS_PROMPT`.
- Normalizes model output into a strict `AnalysisResult`.
- Stores current call state in Redis Hashes.
- Records urgency snapshots when the display level changes.
- Updates counselor queue priority and publishes alerts to `counselor_alerts`.

### `server/counselor.ts` and `server/priority.ts`

Counselor case queue:

- Sessions are indexed in Redis sorted set `counselor:sessions`.
- `listCounselorSessions()` loads metadata, state, reports, and urgency timelines.
- Priority score weights urgency, `escalate_now`, safety flags, escalating trajectory, and active-call status.
- Sessions are returned sorted highest-priority first.

### `server/urgency-history.ts`

Tracks urgency level changes during a call:

- Seeds an L0 baseline snapshot when a session is created.
- Appends a new snapshot only when the computed display level (L0–L4) changes.

### `server/report.ts`

Builds the end-of-call counselor report:

- Re-runs `analyzeSession` before report generation so the handoff reflects the latest transcript.
- Reads the full transcript and latest analysis.
- Calls OpenAI with `REPORT_PROMPT`.
- Extracts caller identity only if present in the transcript.
- Maps internal action `escalate_now` to UI action `immediate_counselor`.
- Computes `safety_override` when prank likelihood is high and safety content exists.
- Attaches `urgency_timeline` to the report.
- Stores the completed report in Redis.

### `server/redis.ts`

Centralizes Redis clients, key names, and TTLs (8-hour expiry on call keys).

Key patterns:

- `call:{session_id}:transcript` — Redis List of serialized `TranscriptEntry` objects.
- `call:{session_id}:state` — Redis Hash containing latest analysis state.
- `call:{session_id}:report` — Redis String containing final `CallerReport`.
- `call:{session_id}:meta` — Redis Hash for call lifecycle metadata.
- `call:{session_id}:urgency_history` — Redis List of `UrgencySnapshot` objects.
- `counselor:sessions` — Redis Sorted Set of session IDs ranked by priority score.
- `counselor_alerts` — Redis Pub/Sub channel.
- `app:maya:elevenlabs_agent_id` — Cached auto-created ElevenLabs agent ID.

### `server/logger.ts`

Structured Pino logging.

The logger redacts API keys and auth-like headers. Transcript logging is controlled by `LOG_TRANSCRIPTS`.

Verbose local setting:

```env
LOG_LEVEL=debug
LOG_TRANSCRIPTS=true
```

Privacy-conscious setting:

```env
LOG_LEVEL=info
LOG_TRANSCRIPTS=false
```

### `shared/prompts.ts`

Contains the Maya system prompt, the realtime analysis prompt, and the report-generation prompt.

### `shared/types.ts` and `shared/urgency-levels.ts`

Shared TypeScript contracts and urgency level mapping used by both the browser app and the server.

## Environment Variables

Copy `.env.example` to `.env`:

```powershell
Copy-Item .env.example .env
```

Then edit `.env`:

```env
PORT=8787
VITE_API_BASE_URL=http://localhost:8787

ELEVENLABS_API_KEY=your_elevenlabs_key
ELEVENLABS_AGENT_ID=
ELEVENLABS_VOICE_ID=QeKcckTBICc3UuWL7ETc
ELEVENLABS_AGENT_NAME=Maya Crisis Pre-Triage
ELEVENLABS_LLM=gpt-4o-mini
ELEVENLABS_TTS_MODEL=eleven_turbo_v2

OPENAI_API_KEY=your_openai_key
OPENAI_ANALYSIS_MODEL=gpt-4o-mini

REDIS_URL=redis://localhost:6379

LOG_LEVEL=debug
LOG_TRANSCRIPTS=true
LOG_PRETTY=false

ANALYSIS_TURN_INTERVAL=1
ANALYSIS_DEBOUNCE_MS=1200
```

`ANALYSIS_TURN_INTERVAL` defaults to `1` in code (analysis after every finalized caller turn). Increase it to reduce OpenAI cost during testing.

## Running Locally

Install dependencies:

```powershell
npm install
```

Start Redis:

```powershell
npm run redis
# or: docker compose up -d redis
```

Start the app (API + Vite dev server):

```powershell
npm run dev
```

Other scripts:

| Script | Purpose |
|--------|---------|
| `npm run dev:server` | API only (useful for reading server logs) |
| `npm run dev:client` | Vite frontend only |
| `npm run build` | Typecheck and build for production |
| `npm run start` | Run built server (`dist-server/index.js`) |

Open:

- Browser app: `http://localhost:5173`
- API health: `http://localhost:8787/api/health`

## Typical Flow

1. Add real `ELEVENLABS_API_KEY` and `OPENAI_API_KEY` to `.env`.
2. Start Redis.
3. Run `npm run dev`.
4. Open `http://localhost:5173`.
5. Click **Start browser call** and allow microphone access.
6. Speak as a caller — transcript lines appear in the left panel.
7. Watch the counselor assessment update as analysis runs (every finalized caller turn by default).
8. Expand **Prior cases** to browse past sessions from Redis.
9. Select a case to review its assessment, urgency timeline, and handoff report.
10. Click **End and report** to generate the slide-up counselor report.

## Text Simulation (`POST /api/chat`)

For automated testing without voice, send text turns to the API:

```json
POST /api/chat
{
  "session_id": "<from POST /api/session>",
  "message": "I've had a really hard day."
}
```

The endpoint appends the caller message, runs analysis immediately, and returns a templated Maya-style response with the current urgency level. This powers the Veris simulation scaffold in `.veris/`.

**Note:** Production voice intake uses browser WebRTC. Full server-side voice simulation would require an additional WebSocket voice bridge.

## Veris Integration

The `.veris/` directory contains a sandbox scaffold for running Maya in a Veris environment:

- `veris.yaml` — HTTP actor init via `POST /api/session`, chat channel via `POST /api/chat`.
- `start.sh` — Starts bundled Redis and the built Node API inside the sandbox.
- `Dockerfile.sandbox` — Container image for Veris deployment.

To use Veris locally, install the Veris CLI, authenticate, create an environment, push secrets (`ELEVENLABS_API_KEY`, `OPENAI_API_KEY`), and deploy. See [Veris documentation](https://veris.ai) for current CLI commands.

## Example Scenarios

### Low Urgency

Caller says they had a hard day, are stressed about school, but are coherent and deny immediate danger.

Expected behavior:

- `urgency: low` (L1)
- `trajectory: flat` or `de-escalating`
- no safety flags
- report recommends `continue`

### Medium Urgency

Caller starts coherent, then slows down, trails off, and says they do not know how to talk about what happened.

Expected behavior:

- `urgency: medium` (L2)
- `trajectory: escalating`
- possible `narrative_coherence: fragmented`
- counselor UI suggests slowing down and leaving more silence

### High Urgency

Caller mentions not wanting to be here, pills, a plan, or immediate danger.

Expected behavior:

- `urgency: high` (L3)
- non-empty `safety_flags`
- `recommended_action: escalate_now` (L4)
- final report recommends `immediate_counselor`

### Suspected Prank With Safety Override

Caller giggles and tests the system, but also says safety-related content.

Expected behavior:

- `prank_likelihood: high`
- non-empty `safety_flags`
- `safety_override: true`
- report shows the amber override banner

## Logs

Logs are written to stdout by the server (`npm run dev:server` shows them directly).

Important events:

- `session created`
- `creating elevenlabs conversational agent` / `using configured elevenlabs agent`
- `synced elevenlabs agent voice settings`
- `issued elevenlabs conversation token`
- `transcript appended`
- `analysis scheduled` / `analysis skipped until turn interval`
- `analysis started`
- `analysis completed and published`
- `listed counselor sessions`
- `counselor sse client connected`
- `report generation started`
- `report generation completed`

When `LOG_TRANSCRIPTS=true`, transcript text appears in `transcript appended`, `analysis started`, and `report generation started` logs.

## ElevenLabs Notes

The browser never receives your ElevenLabs API key. The server obtains a short-lived conversation token, and the browser uses that token to start the WebRTC session.

The client uses `sendContextualUpdate` when the analysis worker publishes a new urgency state for the active call. This is a non-interrupting background update to guide Maya’s tone during the session.

User interruption (barge-in) is enabled so callers can speak over Maya’s opening message or responses.

If agent creation fails because your ElevenLabs account requires a different agent schema, create an agent in the ElevenLabs dashboard with the prompt from `shared/prompts.ts`, set its voice to your configured `ELEVENLABS_VOICE_ID`, then set `ELEVENLABS_AGENT_ID` in `.env`.

For English Conversational AI agents, use an accepted TTS model such as `eleven_turbo_v2`. Turbo/flash v2.5 models may not be valid for English-primary agents.

## Troubleshooting

### Microphone permission denied

Grant microphone access in the browser and reload the page.

### Redis connection errors

```powershell
npm run redis
docker compose ps
```

### WebRTC / conversation token fails

Check:

- `ELEVENLABS_API_KEY` is present.
- `ELEVENLABS_AGENT_ID` is valid, or your account supports API agent creation.
- The voice ID exists in your account.
- `ELEVENLABS_TTS_MODEL` is valid for your agent language (use `eleven_turbo_v2` for English).

Error `Either conversationToken or agentId is required for WebRTC connection` means the frontend must pass `conversationToken` to `Conversation.startSession` — not a signed URL.

### No transcript events appear

In the ElevenLabs dashboard, ensure relevant client events are enabled for the agent. The SDK callback is wired through `onMessage`, and the server agent config requests `user_transcript`, `agent_response`, and related events.

### Analysis does not run

Check:

- `OPENAI_API_KEY` is present.
- Redis is running.
- At least one finalized caller turn has been captured (or lower `ANALYSIS_TURN_INTERVAL`).
- Use **Run analysis now** to force a pass.

### Counselor panel shows a prior case on refresh

The panel should start empty. If it does not, hard-refresh the browser. Live SSE alerts only auto-select the session for the call you are currently on.

### Report generation fails

The report endpoint calls OpenAI. Confirm `OPENAI_API_KEY` and `OPENAI_ANALYSIS_MODEL` are valid.

## Production Gaps

This prototype intentionally omits:

- counselor authentication and role-based access
- PHI/PII retention policy and data minimization controls
- encrypted transcript storage at rest
- audit log retention controls
- rate limiting and abuse monitoring
- real telephony routing (PSTN/SIP)
- verified human counselor availability and queue management
- clinical validation and outcome measurement
- emergency-services escalation policy

Those are required before any real-world use.
