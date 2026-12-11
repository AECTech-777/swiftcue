# SwiftCue

SwiftCue is an interview copilot for Windows and the web. It hears the interviewer, detects the question, and shows two things at once:

- **The cue card**, built instantly on the device from stories and answers you have confirmed.
- **An AI answer**, streamed from Claude (cloud) or Ollama (local), grounded in your resume, the job description, your confirmed stories and written answers. It never invents experience, and it never claims anything on your "Do not claim" lists.

Plans and architecture: [docs/ROADMAP.md](docs/ROADMAP.md).

## What the cue shows

- One sentence you want to say
- What was true, what you did, and what changed
- The number from that story, when you stored one
- The story and fields the lines came from

Routine questions, such as "Tell me about yourself", have their own answers. Each one has to be written. A story question with no confirmed story says **No story on file**. A phrase listed under **Do not claim** is shown as a warning and is never written into the answer.

The card can appear while the question is still being asked. Once the question ends, the card locks.

## Modes

| | Cloud mode | Local mode |
| --- | --- | --- |
| Speech-to-text | Deepgram Nova-3, streaming | Whisper (tiny.en or base.en) on this device |
| AI answers | Claude (Opus 5.5 by default; Sonnet 5.5 or Haiku 5.5 in Settings) | Ollama, with any model you have pulled |
| Needs | The SwiftCue server with Deepgram and Anthropic keys | A one-time Whisper download, and Ollama |
| Data leaves the device | Audio to Deepgram; questions, documents and stories to Claude, through your server | Nothing |

### AI answers

- **Grounding.** Answers use only your enabled documents, confirmed stories and written answers. Drafts are never used, and every "Do not claim" phrase is passed on as a hard limit.
- **Starting early.** An answer starts while the question is still being asked, once it has enough meaningful words. If later words change the question, it restarts, at most twice. If the finished question matches, the early answer is kept.
- **Claude settings.**
  - `effort: low`, for the fastest first words.
  - The rules and your profile are a cached system prompt, so only the question is new on each request.
  - Refusals fall back server-side to Anthropic's recommended model (`fallbacks: "default"`; not available on Haiku).
- **Documents.** Add PDF, Word (.docx) or text files on the **Documents** page, or paste text. Files are read on the device. Switch each one on or off for answers.

### Overlay and screen solver

- **Overlay** (Windows app). A small window that stays on top of the meeting or editor. It shows the status, the question, the cue, the AI answer and the screen solver.
  - It opens without taking focus, so typing stays where it was.
  - Drag its top bar to move it; it remembers where you put it.
  - Click-through lets clicks pass to the app underneath. It has its own opacity slider.
- **Hide from screen sharing** (on by default). Windows leaves SwiftCue's windows out of screen sharing, recordings and screenshots (Windows 10 2004 and later). Turn it off in Settings.
- **Screen solver.** Show a coding problem on screen and capture it. A vision model returns the problem, approach, code, complexity, edge cases, and how to explain it.
  - Desktop: the screen under the mouse, any screen, or a chosen window. SwiftCue's windows are never in the capture.
  - Browser: you share a screen, window or tab once, and each capture takes a fresh frame.
  - "Solve a region" crops the last capture. The code language matches the problem's starter code unless you choose one.
  - Cloud: Claude reasons first (`effort: medium`), so the first words take a few seconds. Local: an Ollama vision model such as `qwen2.5vl`.
- **Global shortcuts** (Windows app, remappable in Settings):

  | Action | Default |
  | --- | --- |
  | Show or hide the overlay | Ctrl+Shift+Space |
  | Capture the screen and solve | Ctrl+Shift+Enter |
  | Start or stop listening | Ctrl+Shift+L |
  | Clear | Ctrl+Shift+Backspace |
  | Click-through on or off | Ctrl+Shift+M |

Where the interviewer is heard from:

- **Call audio**: on the desktop app, everything the PC plays (Zoom, Teams, Meet), with no picker. In the browser, you pick the meeting tab and turn on "Share tab audio". Your microphone becomes a separate channel, so SwiftCue knows who said what.
- **Microphone**: one mic hears the room, for in-person interviews or a call on speakerphone.

### History and coaching

- **Live coaching.** While you answer, the Delivery card flags fillers, vague words, a missing number, and pace. Pace comes from the transcriber's word timestamps (Deepgram) or the length of the speech segment (Whisper). A running line shows your pace, filler count and number of answers.
- **History** (Ctrl+4). Each session is saved on the device as you go: the transcript, every question with the story the cue used and the AI answer, screen solutions, and your delivery. A session ends when you choose **Clear**, after 30 idle minutes, or when SwiftCue closes.
- **Report.** Each session shows its duration, the number of questions and answers, your pace and fillers, and delivery notes. **Write the debrief** asks the AI for what went well, what to improve, questions to prepare, and a thank-you note. Copy the session as Markdown or download it.

### The SwiftCue server

Each build has a server address built in, so a fresh install works without setup. Set it when building the installer:

```powershell
$env:SWIFTCUE_SERVER_URL = "https://swiftcue.example.com"   # or http://<this computer's address>:8787 for testing
npm run dist
```

Without it, builds use a server on the same computer (`http://localhost:8787`). The desktop app's security policy allows plain http only for that computer and for the built-in address; any other server needs https.

- **Status in the sidebar** (cloud mode): green **Server online**, amber when something needs attention (sign in, or a key missing on the server), red **Server offline** with **Retry**. SwiftCue checks at start-up, every 30 seconds, when its window gets focus and when the network comes back; while offline it retries after 5, 10, 20, then every 30 seconds.
- **Notices** appear inside SwiftCue's window when the connection drops and when it comes back. Windows notifications aren't used, because they would show in a screen share.
- **Your own server:** Settings → Advanced (collapsed) holds the address, with **Use the built-in server** to go back. Settings saved by older versions move to the built-in server; an address someone typed is kept.
- **Serving other computers:** start the server with `HOST=0.0.0.0` and accounts on (the test kit's `start-server-network.bat` does both), and open TCP 8787 in the firewall (`open-firewall.bat`). Use https before real users: over plain http, passwords and tokens cross the network unencrypted.

### Accounts and plans

Without accounts, the server is for one person: anyone who can reach it uses your API keys. Set `ACCOUNTS_DB` to require sign-in and meter use per plan.

| | Free | Pro |
| --- | --- | --- |
| AI answers a month | 25 | 500 |
| Screen solves a month | 5 | 50 |
| Cloud transcription a month | 30 min | 6 h |
| Claude model | Haiku 5.5 | Opus 5.5, Sonnet 5.5 or Haiku 5.5 |

- **Sized to cost less than the price.** At Claude Opus 5.5 and Deepgram list prices (December 2026), a Pro user who uses the whole allowance costs about $17.50 a month, against $19 less Stripe's fee. A Free account costs at most about $0.50, mostly transcription. Re-check when prices change.
- **Models:** the server runs Free requests on Haiku 5.5, whatever model the app asks for, and the stream reports the model that ran. Settings shows the other models as Pro. Without accounts, any model can be used.
- **Credits** cover use beyond the plan: 1 per answer, 5 per solve, 1 per minute of transcription. A pack is 300 credits.
- Prices and allowances live in [packages/shared/src/account.ts](packages/shared/src/account.ts). The prices shown are placeholders until you create the matching Stripe prices.
- **Sign-in:** email and password. Passwords are stored as scrypt hashes, and sign-in tokens are stored only as hashes. On Windows, the app keeps its token encrypted with the system's DPAPI.
- **Metering:**
  - An AI request counts when its first words arrive, so a cancelled early answer is free.
  - Audio goes straight from the app to Deepgram, so the app reports streamed seconds to the server once a minute. When the allowance and credits run out, the server answers 402 and listening stops with a clear message.
  - A modified app could under-report transcription. Closing that gap means routing audio through the server.
- **Payments:** Stripe Checkout for the Pro subscription and credit packs, and Stripe's customer portal to manage or cancel. Webhooks change the plan; each event is applied once. The app opens payment pages in the browser and never sees card details.

### Crash reports

Off by default. With **Settings → About → Send crash reports** on:
- Native crashes (minidumps from Electron's crash reporter) go to `POST /v1/crash` on your SwiftCue server.
- JavaScript errors from the app and the main process go to `POST /v1/errors`.
- They are saved in `CRASH_DIR` and never sent to a third party.

A report holds the error, the version and the platform. It never includes your transcript, stories, documents or answers.

## Layout

| Path | What it is |
| --- | --- |
| `packages/engine` | On-device analysis: question detection, story retrieval, cue, speech check. No network calls. |
| `packages/app` | The React interface, audio capture and transcription, shared by desktop and web |
| `packages/shared` | API types, prompts, and the overlay and shortcut protocol, shared by the server and clients |
| `apps/desktop` | The Electron app for Windows |
| `apps/web` | The browser app (Chromium browsers) |
| `apps/server` | Deepgram tokens, Claude answers, solutions and debriefs, accounts and plans, Stripe billing, crash reports. API keys stay here. |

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
| `DEEPGRAM_API_KEY` | none | Turns on cloud transcription. The key never leaves the server. |
| `ANTHROPIC_API_KEY` | none | Turns on cloud AI answers. The key never leaves the server. |
| `ANSWER_RATE_LIMIT_PER_MINUTE` | `60` | AI answers and screen solves per client per minute |
| `TRUST_PROXY` | `0` | How many reverse proxies are in front of the server. Set it to `1` behind Fly.io, Render or a single nginx, so rate limits use each client's address from `X-Forwarded-For` instead of the proxy's. Leave it at `0` when clients connect directly: a client could otherwise fake the header. |
| `SIGNUPS_PER_IP_PER_DAY` | `5` | New accounts allowed per client address per day (with accounts on). Failed sign-ups don't count. Each account gets the Free allowance, so this stops one person minting accounts in a loop. Raise it if many users share one network. |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | It refuses to listen beyond localhost without `ACCOUNTS_DB` or `SWIFTCUE_CLIENT_KEY`. |
| `SWIFTCUE_CLIENT_KEY` | none | Without accounts: makes clients send `Authorization: Bearer <key>`. |
| `ACCOUNTS_DB` | none | SQLite file, e.g. `data/swiftcue.db`. Turns on sign-in and plans. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | none | Turn on payments (with accounts). Use test-mode keys (`sk_test_…`) until launch. |
| `STRIPE_PRICE_PRO`, `STRIPE_PRICE_CREDITS` | none | Stripe price ids: the monthly Pro subscription, and the one-time credit pack. |
| `PUBLIC_URL` | `http://localhost:8787` | Where Stripe sends people back to. Point the Stripe webhook at `PUBLIC_URL/v1/billing/webhook`. |
| `CRASH_DIR` | `data/crashes` | Where crash reports are saved; `off` turns the endpoints off. |
| `ALLOWED_ORIGINS` | `app://swiftcue,http://localhost:5184,http://localhost:5185` | CORS |

Set `SWIFTCUE_DEV_PORT` if port 5184 is in use.

The desktop app keeps stories in `%APPDATA%\SwiftCue`. The web app keeps them in that browser. The two do not share a story bank.

## Build

```bash
npm run build      # apps/desktop/out and apps/web/dist
npm run exe        # apps/desktop/release/SwiftCue-<version>-portable.exe
npm run dist       # also the installer: SwiftCue-Setup-<version>.exe, plus latest.yml for updates
```

- **Installer:** NSIS, per user, with a choice of folder, and Start menu and desktop shortcuts. Uninstalling keeps your stories.
- **Updates:** the installed app checks GitHub Releases at start-up and every six hours, downloads in the background, and offers **Restart to install**. The portable build can't replace itself and says so. To publish, bump the version in `apps/desktop/package.json`, then run `npm run release -w @swiftcue/desktop` with `GH_TOKEN` set.
- **Code signing:** builds are unsigned until a certificate is set. Then set `CSC_LINK` (the .pfx file, or its base64) and `CSC_KEY_PASSWORD` before building; never commit them. Unsigned builds make Windows SmartScreen warn on first run.
- **Icon:** [apps/desktop/build/icon.svg](apps/desktop/build/icon.svg). Run `npx electron scripts/make-icon.cjs` in `apps/desktop` after changing it.

## Deploy the server

The server ships as a container ([apps/server/Dockerfile](apps/server/Dockerfile)). esbuild bundles it into one file, `dist/server.mjs`, so the image holds Node and that file, with no `node_modules`.

```bash
npm run build -w @swiftcue/server        # apps/server/dist/server.mjs
node apps/server/scripts/smoke.mjs       # runs the bundle as production does, and checks it
docker build -f apps/server/Dockerfile -t swiftcue-server .   # from the repository root
```

- **In the image:** `HOST=0.0.0.0`, `PORT=8787`, `ACCOUNTS_DB=/data/swiftcue.db` and `CRASH_DIR=/data/crashes`. Mount a volume at `/data`, or accounts are lost when the container is replaced.
- **Runs as an unprivileged user.** It starts as root only long enough to take ownership of `/data` (Fly.io mounts volumes owned by root).
- **Stops cleanly on SIGTERM.** It stops taking requests, gives answers in progress up to 8 s, and closes the database.
- **Health check:** `GET /health`, which also reports the server's version.

### Fly.io

[fly.toml](fly.toml) is ready to use. Change `app` and `PUBLIC_URL` to your own app name first. Then:

```bash
fly apps create <your-app-name>
fly volumes create swiftcue_data --size 1 --region iad     # the region in fly.toml
fly secrets set ANTHROPIC_API_KEY=... DEEPGRAM_API_KEY=...
fly secrets set STRIPE_SECRET_KEY=... STRIPE_WEBHOOK_SECRET=... STRIPE_PRICE_PRO=... STRIPE_PRICE_CREDITS=...
fly deploy
```

- **Point the apps at it:** build them with `SWIFTCUE_SERVER_URL=https://<your-app-name>.fly.dev`, and set Stripe's webhook to `https://<your-app-name>.fly.dev/v1/billing/webhook`.
- **One machine only.** Accounts are one SQLite file on one volume, and rate limits and in-flight quota holds live in that process's memory. A second machine would have its own database. Scale up (`fly scale vm`), not out, until the database moves to a shared one.
- **Always on.** `fly.toml` keeps the machine running, because a cold start would delay the first live answer.
- **Backups:** Fly keeps daily volume snapshots (`fly volumes snapshots list`). Copy them somewhere else before real users depend on them.
- **Other hosts:** the same image runs on Render, Railway or any Docker host. Give it a persistent disk at `/data`, set `TRUST_PROXY` to the number of proxies in front of it, and set `PUBLIC_URL` and `ALLOWED_ORIGINS`.

## Check

```bash
npm run typecheck  # every package
npm test           # unit tests: engine, audio and transcription, server
npm run e2e        # builds, then drives the real app with spoken audio
```

**CI** ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs on every push to main and every pull request, in two jobs:
- **Checks:** typecheck, unit tests, the desktop and web builds, and the server bundle with its smoke test.
- **Server image:** builds the image and runs it on a root-owned volume. It checks health and version, a sign-up written to the volume, that the server isn't running as root, the container health check, and a clean stop on SIGTERM.

The end-to-end suite isn't in CI: it needs a Windows desktop with audio, global shortcuts and screen capture. Run it before each release.

`npm run e2e` plays [tests/e2e/fixtures/question.wav](tests/e2e/fixtures/question.wav) through Chromium's fake microphone. It covers:

- cloud mode, through the real server, with mocks of Deepgram and Anthropic's Messages API driven by the official SDK
- local mode, with real Whisper (downloads tiny.en on first run) and a mock of Ollama
- uploading a real PDF and Word file
- the overlay window, a real screen capture solved through the server, a dragged region, and the global shortcut pressed through Windows
- a session saved to History, with live coaching from a spoken answer and an AI debrief
- accounts: sign-up in Settings, an encrypted token that survives a restart, usage, a Stripe webhook upgrading to Pro, and the plan limit
- crash reports: nothing before consent, then a JavaScript error and a real renderer crash reaching the server
- updates: a newer version found, downloaded and verified from a local feed
- system-audio loopback
- the web app, built and on the dev server

Screenshots land in `tests/e2e/.output`. The manual walkthrough is in [TEST-GUIDE.md](TEST-GUIDE.md).
