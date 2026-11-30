Carely's API starts with Bun and no provider keys. **Test Carely → Voice mode**, phone conversations, text chat, reviews, and guide indexing share the server-side `OPENAI_API_KEY`. Voice defaults to `gpt-realtime-2.1`. Set `CARELY_OPENAI_REALTIME_MODEL` to change it. Guide media requires `ffmpeg` and `ffprobe`, which are installed in the API Docker image. Sample guides are ready immediately. When OpenAI is configured, saving a guide prepares it for voice automatically. Use **Prepare for voice** to retry or index a guide saved without a key.

Set the same `CARELY_AGENT_SECRET` on both apps so signed-in voice sessions can search the correct family's guides and save reminders. `CARELY_WEB_ORIGIN` is the browser-facing origin. Set `CARELY_WEB_INTERNAL_URL` if the API reaches the web server at a different address.

Text chat reads care profiles directly from the dashboard. Nearby-place answers remain optional and require `CARELY_PLACES_ENABLED=true` and a server-restricted `GOOGLE_MAPS_API_KEY` with Places API (New) enabled.

## Connect an Exotel phone number

Use an approved Exotel number with AgentStream enabled. Set `EXOTEL_ACCOUNT_SID`, `EXOTEL_STREAM_SECRET`, and `OPENAI_API_KEY` on the API. The stream secret is a dedicated random value, separate from `CARELY_AGENT_SECRET`. A hex value from `openssl rand -hex 32` can go directly into the connection URL.

For calls people make to Carely, map the number to an Exotel **Voicebot** applet. Set its URL to the following, replacing both placeholders:

```text
wss://carely:<stream-secret>@<public-api-host>/telephony/exotel/media?sample-rate=24000
```

Save the consenting caller as a care recipient in a signed-in family account. Carely verifies the stream credentials and Exotel account, then looks up that phone number in the family dashboard. Configure an Exotel fallback message for calls Carely cannot accept.

For scheduled reminder calls, set these on the web service:

```dotenv
CARELY_REMINDER_SCHEDULER_ENABLED=true
CARELY_PUBLIC_URL=https://your-carely-web.example
CARELY_API_PUBLIC_URL=https://your-carely-api.example
EXOTEL_ACCOUNT_SID=
EXOTEL_API_KEY=
EXOTEL_API_TOKEN=
EXOTEL_FROM_NUMBER=
EXOTEL_STREAM_SECRET=
```

Use the same Exotel account and stream secret as the API. Families choose the recipient, time, and message in **Reminders**. The web service asks Exotel to dial when a reminder is due. Carely associates the stream with that reminder and tracks status updates after Exotel accepts the request. The saved reply records what the recipient said.

The provider paths have been tested with simulated Exotel messages and live OpenAI. Before using a real phone, verify both call directions with your approved account, with consent from the people receiving reminders.

To install dependencies:
```sh
bun install
```

To run:
```sh
bun run dev
```

The API starts at http://localhost:3001.

Deploy the API as one long-running instance with a durable `CARELY_API_DATABASE_PATH` and WebSocket support. The web app needs a durable data volume and a continuously running instance for its SQLite data and reminder scheduler.
