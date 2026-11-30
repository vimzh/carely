<h1 align="center">Carely</h1>

<p align="center">
  A family-grounded voice agent that older adults can call from any phone, while relatives manage trusted guides, reminders, contacts, and conversation history from a web dashboard.
</p>

## Run with Docker

Run this from the repository root with Docker Compose.

```bash
docker compose up --build
```

Open [http://localhost:3080](http://localhost:3080) and select **Test Carely** to enter as a guest. **No `.env` file, API key, or account is required.** The first build downloads the images and dependencies.

- **Guides** has sample appliance instructions. You can also add your own guide.
- **Contacts** and **Reminders** let you set up a care profile and schedule in the dashboard.
- **How it works** on the landing page opens the product introduction at [`/pitch`](http://localhost:3080/pitch).

### Optional live features

For browser voice and text, copy [.env.example](.env.example) to `.env`, set `OPENAI_API_KEY`, and run the same command again. The key also enables automatic voice preparation for saved guides. The dashboard opens without a key. Carely shows a setup message when you try a feature that needs one. Phone calls require separate [Exotel setup](apps/api/README.md#connect-an-exotel-phone-number).

Use Docker Desktop with Linux containers or Docker Engine with the Compose plugin. If port 3080 is already in use, set `CARELY_WEB_PORT` in `.env` and open the new port. Use `docker compose down` to stop the app and keep its saved data.

See the [Round 2 prototype overview](README.hackathon.md).

<p align="center">
  <img src="docs/carely-poster.png" alt="Carely connects a basic phone to a family-managed voice companion" width="100%" />
</p>

## The idea

A basic phone can make a call, but it cannot open an app, search the web, or reach an AI assistant. That becomes a real problem when an older parent needs help remembering medicine, following household instructions, or checking a family detail.

They may already have their child's number saved and still hesitate to call. Small questions can feel like interruptions. Carely starts with the interface they already trust: a phone call.

## How Carely works

1. **A family member prepares Carely.** They add care recipients, trusted contacts, daily reminders, and household guides from the dashboard.
2. **The older adult calls.** Carely identifies the saved caller, listens through a normal phone connection, and answers in short, clear language.
3. **The family improves the support.** Conversation transcripts, summaries, actions, sources, and quality review show where better guidance is needed.

<table>
  <tr>
    <th>1. Configure</th>
    <th>2. Call</th>
    <th>3. Review</th>
  </tr>
  <tr>
    <td><img src="apps/web/public/workflow/configure-carely.jpg" alt="A family member configuring care details and instructions in the Carely dashboard" /></td>
    <td><img src="apps/web/public/workflow/parents-call.jpg" alt="Older adults calling Carely while family guidance is available to the voice agent" /></td>
    <td><img src="apps/web/public/workflow/review-improve.jpg" alt="A family member reviewing conversations and improving Carely's saved guidance" /></td>
  </tr>
</table>

### What works today

- Browser voice and Exotel phone calls share an OpenAI Realtime assistant. Text chat and conversation reviews use OpenAI too.
- Family guides can include written instructions, PDFs, documents, images, audio, and one short video.
- Voice searches the signed-in family's OpenAI Vector Store for indexed guides. The sample guides are available from the first call.
- A retrieval gate skips private family memory for general questions and searches it only when personal context is relevant.
- OpenAI web search can support current public information. Nearby Google Places assistance is available behind an explicit opt-in flag.
- Callers can create daily reminders only after confirming the person, time, and message.
- The dashboard stores owner-scoped contacts, care recipients, guides, reminders, transcripts, sources, actions, summaries, and conversation reviews.
- The Exotel connection authenticates phone streams and saves completed conversations.

## Speak in a familiar language

Carely can respond in **10 Indian languages** in browser voice. You can speak Hindi (including Hinglish), Tamil, Bengali, Telugu, Kannada, Malayalam, Marathi, Gujarati, Punjabi, or Urdu. English is also available. Start speaking naturally or ask Carely to switch to your preferred language.

## Personal context without guessing

Carely does not send every question into family memory. Greetings, arithmetic, time, weather, and other general questions skip it. Questions about medicines, routines, preferences, appliances, relationships, or saved instructions can retrieve the relevant family context instead.

Guide edits replace their matching memory, and guide deletion removes it. The agent treats uploaded files and retrieved results as untrusted reference data and does not invent missing family or medication details.

## Architecture

![Carely architecture showing how ordinary phones and the browser connect to the assistant and family guide search](docs/carely-architecture.png)

Carely is a Bun and TypeScript monorepo with two applications:

- **Next.js web app:** guest access and Google sign-in, the family dashboard, browser text and voice testing, SQLite-backed family records, and the reminder worker.
- **Hono API:** OpenAI Realtime for voice, OpenAI Responses for text and reviews, OpenAI Vector Stores for guides, and Exotel for phone connections.
- **Phone bridge:** Authenticated Exotel streams attach to the caller's family or the scheduled reminder. Exotel relays audio to and from the same OpenAI Realtime assistant that powers browser voice.
- **Conversation record:** Transcripts, retrieved source names, and confirmed reminder actions are reviewed and returned to the dashboard under the authenticated family owner.

## Built with

- TypeScript and Bun 1.3.14
- Next.js 16 and React 19
- Hono
- OpenAI Realtime and Responses
- OpenAI Vector Stores and web search
- Exotel AgentStream and scheduled phone calls
- SQLite
- Google Cloud Build and Cloud Run

## Reproduce and run locally

The web dashboard and sample guides open without an external provider key. Voice, text chat, guide indexing, and conversation reviews use the same OpenAI key. Text chat reads care profiles directly from the dashboard. Real carrier calls and nearby-place answers require separate setup.

### 1. Prerequisites

- [Bun 1.3.14](https://bun.sh/) or the version declared in `package.json`
- An OpenAI API key for voice, text chat, reviews, and guide indexing
- Optional Google OAuth credentials for Google sign-in
- `ffprobe` only when testing guide-video uploads (`brew install ffmpeg` on macOS)

### 2. Clone and install

```bash
git clone https://github.com/vimzh/carely.git
cd carely
bun install --frozen-lockfile
```

### 3. Create the local environment files

```bash
cp apps/api/.env.example apps/api/.env
```

Generate an Auth.js secret and a separate internal agent secret:

```bash
openssl rand -base64 32
openssl rand -hex 32
```

Put the first value in `AUTH_SECRET`. Put the second value in `CARELY_AGENT_SECRET` in **both** environment files; the two services reject internal agent actions when those values do not match.

Configure the web values in `apps/web/.env.local`. Google credentials are optional when using guest access.

```dotenv
AUTH_GOOGLE_ID=<google-oauth-client-id>
AUTH_GOOGLE_SECRET=<google-oauth-client-secret>
AUTH_SECRET=<output-of-openssl-rand-base64>
CARELY_AGENT_SECRET=<shared-agent-secret>

NEXT_PUBLIC_CARELY_PLACES_ENABLED=false
CARELY_REMINDER_SCHEDULER_ENABLED=false
```

Select **Test Carely** to open the sample dashboard without a Google account. Guests have separate sessions and sample data. Guest access is enabled by default. Set `CARELY_GUEST_ACCESS=false` to disable it. Guest sessions use `AUTH_SECRET`.

Configure the API in `apps/api/.env`. The same OpenAI key enables voice, text chat, guide indexing, and conversation reviews.

```dotenv
OPENAI_API_KEY=<openai-api-key>
CARELY_AGENT_SECRET=<same-shared-agent-secret>
CARELY_WEB_ORIGIN=http://localhost:3004
CARELY_API_DATABASE_PATH=./data/carely-api.sqlite

CARELY_PLACES_ENABLED=false
```

In the Google OAuth client, add this authorized redirect URI:

```text
http://localhost:3004/api/auth/callback/google
```

Do not commit either environment file. Both are already ignored by Git.

### 4. Start both services

From the repository root:

```bash
bun run dev
```

The workspace command starts the web and API processes together:

| Surface | Local URL |
| --- | --- |
| Web app | http://localhost:3004 |
| Demo introduction | http://localhost:3004/pitch |
| API health | http://localhost:3001/health |

Verify the backend independently:

```bash
curl http://localhost:3001/health
```

Expected response:

```json
{"status":"ok"}
```

At `http://localhost:3004`, select **Test Carely** and open voice mode. Ask about the numbered oven dial to check that Carely uses the sample guide. Add a written guide and ask a question about it to check indexing and retrieval for that account.

### 5. Run the repository checks

```bash
bun run --filter '*' test
bun run lint
bun run typecheck
bun run build
```

These commands exercise both workspaces. They do not place live carrier calls because the reminder scheduler and telephony providers remain disabled by default.

### Optional: nearby places

Nearby answers require separate browser- and server-restricted Google Maps keys:

```dotenv
# apps/web/.env.local
NEXT_PUBLIC_CARELY_PLACES_ENABLED=true
NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=<browser-restricted-key>
NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID=<map-id>

# apps/api/.env
CARELY_PLACES_ENABLED=true
GOOGLE_MAPS_API_KEY=<server-restricted-key>
```

Enable Maps JavaScript API for the browser key and Places API (New) for the server key. Never expose the server key through a `NEXT_PUBLIC_` variable.

### Optional: real phone calls

Real phone calls require an approved Exotel number and a public connection for audio. See the [phone setup](apps/api/README.md#connect-an-exotel-phone-number) for the Voicebot configuration, scheduled calls, and environment variables.

## Google Cloud deployment

The repository contains Dockerfiles for both applications and a Cloud Build configuration. Build and push both images from the repository root:

```bash
gcloud builds submit --project "$GOOGLE_CLOUD_PROJECT" --config cloudbuild.yaml .
```

Deploy `carely-api` first, then configure `carely-web` with the API URL and the same `CARELY_AGENT_SECRET`.

## Prototype boundaries

SQLite databases, uploaded files, voice sessions, and reminder coordination stay on the instance that handles them. Keep each service at one instance for the demo. Scaling across instances requires shared storage and coordination.

Real carrier calls still depend on external provider credentials and number configuration. Provider-dependent behavior fails visibly rather than being presented as successful when those resources are unavailable.

## What's next

- Move database, upload, voice-session, and scheduler state to durable shared Google Cloud services.
- Expand multilingual and mixed-language conversations, including Hindi and Hinglish.
- Add stronger operational observability for retrieval, latency, tool execution, and provider failures.
- Continue accessibility testing with older adults and caregivers.

## Attribution

P22 Mackinac W01 Book is sourced from [OnlineWebFonts](https://www.onlinewebfonts.com/fonts) under the CC BY 4.0 terms stated by the supplied stylesheet.
