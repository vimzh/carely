Carely's API starts with Bun and no provider keys. **Try Carely → Voice mode** and the voice guide index use the server-side `OPENAI_API_KEY`. Browser voice defaults to `gpt-realtime-2.1`; set `CARELY_OPENAI_REALTIME_MODEL` to change it. Guide media requires `ffmpeg` and `ffprobe`, which are installed in the API Docker image. Open a previously saved guide and choose **Prepare for voice** to index its existing files.

Set the same `CARELY_AGENT_SECRET` on both apps so signed-in voice sessions can search the correct family's guides and save reminders. `CARELY_WEB_ORIGIN` is the browser-facing origin. Set `CARELY_WEB_INTERNAL_URL` if the API reaches the web server at a different address.

`GEMINI_API_KEY` enables the existing Gemini features, including text chat, conversation review, and telephony with Twilio. Nearby-place answers in the Gemini agents require `CARELY_PLACES_ENABLED=true` and a server-restricted `GOOGLE_MAPS_API_KEY` with Places API (New) enabled.

For inbound phone calls, set `TWILIO_AUTH_TOKEN`, `CARELY_WEB_ORIGIN`, and the public HTTPS `CARELY_API_PUBLIC_URL`. Configure the Twilio number's incoming Voice webhook as an HTTP `POST` to `${CARELY_API_PUBLIC_URL}/telephony/twilio/incoming`. The API validates both Twilio requests, resolves the caller from the care-recipient phone number, and bridges Twilio Media Streams to Gemini Live at `/telephony/twilio/media/`. Session admission is persisted in `CARELY_API_DATABASE_PATH`; completed phone transcripts, summaries, quality scores, and call duration are saved to the family dashboard.

To install dependencies:
```sh
bun install
```

To run:
```sh
bun run dev
```

The API starts at http://localhost:3001.

Deploy the API as one long-running instance with a durable `CARELY_API_DATABASE_PATH` and
WebSocket support. Voice admission is stored locally, so do not add API replicas until that
state is moved to shared storage. The web app likewise needs one long-running instance and
a durable data volume while it owns SQLite and the reminder scheduler.
