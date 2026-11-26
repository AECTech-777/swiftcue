# SwiftCue

SwiftCue is an interview copilot for Windows and the web. It hears the interviewer, detects the question, and shows a short card you can say out loud. The card is built only from stories and answers you have confirmed.

Plans and architecture: [docs/ROADMAP.md](docs/ROADMAP.md).

## What the cue shows

- One sentence you want to say
- What was true, what you did, and what changed
- The number from that story, when you stored one
- The story and fields the lines came from

Routine questions, such as "Tell me about yourself", have their own answers. Each one has to be written. A story question with no confirmed story says **No story on file**. A phrase listed under **Do not claim** is shown as a warning and is never written into the answer.

The card can appear while the question is still being asked. Once the question ends, the card locks.

## Listening

| | Cloud mode | Local mode |
| --- | --- | --- |
| Speech-to-text | Deepgram Nova-3, streaming | Whisper (tiny.en or base.en) on this device |
| Needs | The SwiftCue server with a Deepgram key | A one-time model download (about 41 or 77 MB) |
| Audio leaves the device | Yes, to Deepgram while listening | No |

Where the interviewer is heard from:

- **Call audio**: on the desktop app, everything the PC plays (Zoom, Teams, Meet), with no picker. In the browser, you pick the meeting tab and turn on "Share tab audio". Your microphone becomes a separate channel, so SwiftCue knows who said what.
- **Microphone**: one mic hears the room, for in-person interviews or a call on speakerphone.

## Layout

| Path | What it is |
| --- | --- |
| `packages/engine` | On-device analysis: question detection, story retrieval, cue, speech check. No network calls. |
| `packages/app` | The React interface, audio capture and transcription, shared by desktop and web |
| `packages/shared` | API types shared by the server and clients |
| `apps/desktop` | The Electron app for Windows |
| `apps/web` | The browser app (Chromium browsers) |
| `apps/server` | Issues short-lived Deepgram tokens. Later it will also proxy the AI. |

## Run

```bash
npm install
npm run dev        # desktop app, with hot reload (port 5184)
npm run dev:web    # web app at http://localhost:5185
npm run server     # SwiftCue server at http://localhost:8787 (for cloud mode)
```

The server reads these settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DEEPGRAM_API_KEY` | none | Turns on cloud mode. The key never leaves the server. |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | It refuses to listen beyond localhost without `SWIFTCUE_CLIENT_KEY`. |
| `SWIFTCUE_CLIENT_KEY` | none | Makes clients send `Authorization: Bearer <key>`. |
| `ALLOWED_ORIGINS` | `app://swiftcue,http://localhost:5184,http://localhost:5185` | CORS |

Set `SWIFTCUE_DEV_PORT` if port 5184 is in use.

The desktop app keeps stories in `%APPDATA%\SwiftCue`. The web app keeps them in that browser. The two do not share a story bank.

## Build

```bash
npm run build      # apps/desktop/out and apps/web/dist
npm run exe        # apps/desktop/release/SwiftCue.exe (portable)
```

## Check

```bash
npm run typecheck  # every package
npm test           # unit tests: engine, audio and transcription, server
npm run e2e        # builds, then drives the real app with spoken audio
```

`npm run e2e` plays [tests/e2e/fixtures/question.wav](tests/e2e/fixtures/question.wav) through Chromium's fake microphone. It covers:

- cloud mode, through the real server and a mock of Deepgram
- local mode, with real Whisper (downloads tiny.en on first run)
- system-audio loopback
- the web app, built and on the dev server

Screenshots land in `tests/e2e/.output`. The manual walkthrough is in [TEST-GUIDE.md](TEST-GUIDE.md).
