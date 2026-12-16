# SwiftCue

SwiftCue is an interview copilot for Windows and the web. It hears the interviewer, detects the question, and streams an answer you can say out loud, grounded in your resume and the job description. It never invents experience.

Plans and architecture: [docs/ROADMAP.md](docs/ROADMAP.md).

## How it works

Everything that reads audio, documents or the screen runs on the device. Only text goes to the SwiftCue server, which asks OpenAI for the answer and streams it back.

| Step | Where it runs |
| --- | --- |
| Speech to text | Whisper (tiny.en or base.en) on this device. The model downloads once from Hugging Face. |
| Documents | PDF, Word (.docx), text files and images. Text is extracted on the device; images and scanned PDFs are read with Tesseract OCR, bundled with the app. |
| Screen solver | The screenshot is read with Tesseract OCR on the device. Only the text it reads is sent. |
| Answers, solutions, debriefs | The SwiftCue server, with OpenAI's Responses API. The model is chosen on the server (`OPENAI_MODEL`). |

What leaves the device: the text of each question, the text of your enabled documents, the text read from a screen capture, and (for a debrief) the session transcript. Audio and images never do.

### AI answers

- **Grounding.** Answers use only your enabled documents: resume, job description and notes. If they don't cover something, the answer says how to handle it honestly instead of inventing it.
- **Opening lines.** The moment a question lands, the answer card and the overlay show a short line to start with, such as "Sure, a good example comes to mind." The lines are stored in the app and chosen by the kind of question (behavioral, coding, system design, why this role, strengths, and so on), so they appear with no network wait. The answer is told what was already said and continues from it. A greeting or small talk ("Hi, how are you?") is answered by its line alone, with no request; **Regenerate** asks the AI anyway. Turn them off in **Settings → AI answers**.
- **Starting early.** An answer starts while the question is still being asked, once it is clearly a question. If later words change the question, it restarts, at most twice. If the finished question matches, the early answer is kept.
- **Server settings.**
  - Answers use `OPENAI_REASONING_EFFORT` (`low` by default) for fast first words. Solutions and debriefs use `OPENAI_DEEP_EFFORT` (`medium`).
  - The rules and your documents are sent as instructions, and with accounts on each user gets a `prompt_cache_key`, so OpenAI can reuse the cached prefix. Requests are sent with `store: false`.
- **Documents.** Add files on the **Documents** page, or paste text. Switch each one on or off for answers.

### Overlay and screen solver

- **Overlay** (Windows app). A small window that stays on top of the meeting or editor. It shows the status, the question, the AI answer and the screen solver.
  - It opens without taking focus, so typing stays where it was.
  - Drag its top bar to move it; it remembers where you put it.
  - Click-through lets clicks pass to the app underneath. It has its own opacity slider.
- **Hide from screen sharing** (on by default). Windows leaves SwiftCue's windows out of screen sharing, recordings and screenshots (Windows 10 2004 and later). Turn it off in Settings.
- **Screen solver.** Show a coding problem on screen and capture it. SwiftCue reads the text with OCR on the device and sends it to the server, which returns the problem, approach, code, complexity, edge cases, and how to explain it. The text it read is shown under the solution, so you can check what was sent.
  - Desktop: the screen under the mouse, any screen, or a chosen window. SwiftCue's windows are never in the capture.
  - Browser: you share a screen, window or tab once, and each capture takes a fresh frame.
  - "Solve a region" crops the last capture. The code language matches the problem's starter code unless you choose one.
  - OCR loses indentation and can misread characters; the model is told so. For the best result, capture the problem at a readable size, or drag a region around it.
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

- **Live coaching.** While you answer, the Delivery card flags fillers, vague words and pace. Pace comes from the length of each speech segment. A running line shows your pace, filler count and number of answers.
- **History** (Ctrl+3). Each session is saved on the device as you go: the transcript, every question with its AI answer, screen solutions, and your delivery. A question that settles in two parts (the start, then the whole of it) is kept once. A session ends when you choose **Clear**, after 30 idle minutes, or when SwiftCue closes.
- **Report.** Each session shows its duration, the number of questions and answers, your pace and fillers, and delivery notes. **Write the debrief** asks the AI for what went well, what to improve, questions to prepare, and a thank-you note. Copy the session as Markdown or download it.

### The SwiftCue server

Each build has a server address built in, so a fresh install works without setup. Set it when building the installer:

```powershell
$env:SWIFTCUE_SERVER_URL = "https://swiftcue.example.com"   # or http://<this computer's address>:8787 for testing
npm run dist
```

Without it, builds use a server on the same computer (`http://localhost:8787`). The desktop app's security policy allows plain http only for that computer and for the built-in address; any other server needs https.

- **Status in the sidebar**: green **Server online**, amber when something needs attention (sign in, or a key missing on the server), red **Server offline** with **Retry**. SwiftCue checks at start-up, every 30 seconds, when its window gets focus and when the network comes back; while offline it retries after 5, 10, 20, then every 30 seconds.
- **Notices** appear inside SwiftCue's window when the connection drops and when it comes back. Windows notifications aren't used, because they would show in a screen share.
- **Your own server:** Settings → Advanced (collapsed) holds the address, with **Use the built-in server** to go back. Settings saved by older versions move to the built-in server; an address someone typed is kept.
- **Serving other computers:** start the server with `HOST=0.0.0.0` and accounts on (the test kit's `start-server-network.bat` does both), and open TCP 8787 in the firewall (`open-firewall.bat`). Use https before real users: over plain http, passwords and tokens cross the network unencrypted.

### Accounts and plans

Without accounts, the server is for one person: anyone who can reach it uses your API keys. Set `ACCOUNTS_DB` to require sign-in and meter use per plan.

Plans are measured in **live-session time**, not in answers, so a greeting costs no more than a hard question.

| | Free | Pro |
| --- | --- | --- |
| Live-session time a month | 15 minutes | 3 hours |

- **What counts:** the time a live session runs, from **Start listening** to **Stop**. Every answer and screen solve inside it is included. Debriefs are free for sessions from the last 7 days. Speech to text runs on the device and costs nothing.
- **How it's counted:** the app opens a session on the server when listening starts and checks in every 30 seconds. The server charges the time between check-ins, but never more than 90 seconds for one gap, so a laptop that sleeps or an app that crashes isn't charged for the time it was silent.
- **Answers need a session:** with accounts on, answers and screen solves work only while a session runs. Outside one, the answer card says to start listening. The session page shows the time left, counting down.
- **When the time runs out:** listening and the transcript keep working; answers and screen solves pause, and the app says how to continue (upgrade, or buy minutes). The month's time resets on the 1st (UTC).
- **Extra minutes:** a pack adds 60 minutes, used after the month's time; bought time doesn't expire. Credits from before plans moved to time were converted once, at the same value (300 credits = 60 minutes).
- **One model for everyone:** the server's `OPENAI_MODEL`. The app shows it on the answer card and in Settings.
- **Check the margin** against OpenAI's current prices for the model you choose: a Pro user who uses all 3 hours might ask 100 to 200 questions and a few screen solves, against $19 less Stripe's fee. The status page shows the real cost per request.
- Prices and minutes live in [packages/shared/src/account.ts](packages/shared/src/account.ts). The prices shown are placeholders until you create the matching Stripe prices.
- **Sign-in:** email and password. Passwords are stored as scrypt hashes, and sign-in tokens are stored only as hashes. On Windows, the app keeps its token encrypted with the system's DPAPI.
- **Payments:** Stripe Checkout for the Pro subscription and minute packs, and Stripe's customer portal to manage or cancel. Webhooks change the plan; each event is applied once. The app opens payment pages in the browser and never sees card details.

### Status page

The server has a status page at `/admin` for whoever runs it. Set `ADMIN_TOKEN` to a long random value to turn it on; without it, `/admin` answers 404. Sign in with the token; the session lasts 12 hours.

- **Spending:** this month's estimated OpenAI spend against the monthly limit, a projection for the month, today's spend, and the number of requests, time to first words and share of input served from OpenAI's prompt cache.
- **Patterns:** daily spend for the last 30 days by request type (answers, screen solves, debriefs), requests by hour of day, cost per request type, token totals, and failed and cancelled requests.
- **Server:** whether OpenAI works, the model and effort, the last success and the last error, requests in progress, rate limits, accounts, payments and crash reports.
- **Users** (with accounts on): totals, and who used the most this month.
- **Latest requests:** time, type, model, user, result, tokens and cost. Never the text of a question or answer.

**Spending limit.** The default is $10 a month (`SPEND_LIMIT_USD`), and the page changes it. When the month's estimated spend reaches the limit, the server stops calling OpenAI and AI requests get a 503 (`spend_limit`) that says why, until the next month (UTC) or until the limit is raised. Requests already running finish, so the total can pass the limit by a few cents.

**Costs are estimates.** The server counts the tokens OpenAI reports for each request and multiplies them by the model's price per million tokens. It knows `gpt-5.4-mini` and `gpt-5.4-nano`; for another model, enter its prices on the page (or set `OPENAI_PRICE_*`), or its requests are counted but not priced. A cancelled request costs a little that OpenAI does not report. OpenAI's own usage page is the authoritative bill, so also set a budget there.

The ledger is a SQLite file (`USAGE_DB`) holding only metadata, kept for 400 days.

### Crash reports

Off by default. With **Settings → About → Send crash reports** on:
- Native crashes (minidumps from Electron's crash reporter) go to `POST /v1/crash` on your SwiftCue server.
- JavaScript errors from the app and the main process go to `POST /v1/errors`.
- They are saved in `CRASH_DIR` and never sent to a third party.

A report holds the error, the version and the platform. It never includes your transcript, documents or answers.

## Layout

| Path | What it is |
| --- | --- |
| `packages/engine` | On-device analysis: question detection, follow-ups, speech check, coaching. No network calls. |
| `packages/app` | The React interface, audio capture, Whisper, document extraction and OCR, shared by desktop and web |
| `packages/shared` | API types, prompts, and the overlay and shortcut protocol, shared by the server and clients |
| `apps/desktop` | The Electron app for Windows |
| `apps/web` | The browser app (Chromium browsers) |
| `apps/server` | OpenAI answers, solutions and debriefs, accounts and plans, Stripe billing, crash reports. The API key stays here. |

## Run

```bash
npm install
npm run dev        # desktop app, with hot reload (port 5184)
npm run dev:web    # web app at http://localhost:5185
npm run server     # SwiftCue server at http://localhost:8787 (needs OPENAI_API_KEY)
```

The server reads these settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | none | Turns on AI answers, solutions and debriefs. The key never leaves the server. |
| `OPENAI_MODEL` | `gpt-5.4-mini` | The OpenAI model for every request. Reported in `/health` and shown in the app. |
| `OPENAI_REASONING_EFFORT` | `low` | Reasoning effort for live answers: `none`, `minimal`, `low`, `medium`, `high`, or `off` to leave it unset (for models without reasoning). |
| `OPENAI_DEEP_EFFORT` | `medium` | Reasoning effort for screen solutions and debriefs. Unset when `OPENAI_REASONING_EFFORT` is `off`. |
| `OPENAI_BASE_URL` | OpenAI | Another endpoint that speaks the Responses API, such as a proxy. |
| `ANSWER_RATE_LIMIT_PER_MINUTE` | `60` | AI answers and screen solves per client per minute |
| `TRUST_PROXY` | `0` | How many reverse proxies are in front of the server. Set it to `1` behind Fly.io, Render or a single nginx, so rate limits use each client's address from `X-Forwarded-For` instead of the proxy's. Leave it at `0` when clients connect directly: a client could otherwise fake the header. |
| `SIGNUPS_PER_IP_PER_DAY` | `5` | New accounts allowed per client address per day (with accounts on). Failed sign-ups don't count. Each account gets the Free allowance, so this stops one person minting accounts in a loop. Raise it if many users share one network. |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | It refuses to listen beyond localhost without `ACCOUNTS_DB` or `SWIFTCUE_CLIENT_KEY`. |
| `SWIFTCUE_CLIENT_KEY` | none | Without accounts: makes clients send `Authorization: Bearer <key>`. |
| `ACCOUNTS_DB` | none | SQLite file, e.g. `data/swiftcue.db`. Turns on sign-in and plans. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | none | Turn on payments (with accounts). Use test-mode keys (`sk_test_…`) until launch. |
| `STRIPE_PRICE_PRO`, `STRIPE_PRICE_CREDITS` | none | Stripe price ids: the monthly Pro subscription, and the one-time pack of 60 extra minutes. |
| `PUBLIC_URL` | `http://localhost:8787` | Where Stripe sends people back to. Point the Stripe webhook at `PUBLIC_URL/v1/billing/webhook`. |
| `CRASH_DIR` | `data/crashes` | Where crash reports are saved; `off` turns the endpoints off. |
| `ADMIN_TOKEN` | none | Turns on the status page at `/admin`, and is its sign-in. Use 32 or more random characters. |
| `USAGE_DB` | `data/usage.db` | SQLite file for the usage ledger and the page's settings. |
| `SPEND_LIMIT_USD` | `10` | Monthly OpenAI spending limit in US dollars, until changed on the status page. |
| `OPENAI_PRICE_INPUT`, `OPENAI_PRICE_CACHED`, `OPENAI_PRICE_OUTPUT` | built in | US dollars per million tokens, for a model the server has no prices for. |
| `ALLOWED_ORIGINS` | `app://swiftcue,http://localhost:5184,http://localhost:5185` | CORS |

Set `SWIFTCUE_DEV_PORT` if port 5184 is in use.

The desktop app keeps documents, settings and history in `%APPDATA%\SwiftCue`. The web app keeps them in that browser. The two do not share data.

## Build

```bash
npm run build      # apps/desktop/out and apps/web/dist
npm run exe        # apps/desktop/release/SwiftCue-<version>-portable.exe
npm run dist       # also the installer: SwiftCue-Setup-<version>.exe, plus latest.yml for updates
```

- **Installer:** NSIS, per user, with a choice of folder, and Start menu and desktop shortcuts. Uninstalling keeps your documents and history.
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

- **In the image:** `HOST=0.0.0.0`, `PORT=8787`, `ACCOUNTS_DB=/data/swiftcue.db`, `USAGE_DB=/data/usage.db` and `CRASH_DIR=/data/crashes`. Mount a volume at `/data`, or accounts and the usage history are lost when the container is replaced.
- **Runs as an unprivileged user.** It starts as root only long enough to take ownership of `/data` (Fly.io mounts volumes owned by root).
- **Stops cleanly on SIGTERM.** It stops taking requests, gives answers in progress up to 8 s, and closes the database.
- **Health check:** `GET /health`, which also reports the server's version.

### Fly.io

[fly.toml](fly.toml) is ready to use. Change `app` and `PUBLIC_URL` to your own app name first. Then:

```bash
fly apps create <your-app-name>
fly volumes create swiftcue_data --size 1 --region iad     # the region in fly.toml
fly secrets set OPENAI_API_KEY=...          # and OPENAI_MODEL=... to choose the model
fly secrets set ADMIN_TOKEN=...             # the status page at /admin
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

- a spoken question through real Whisper (downloads tiny.en on first run), answered through the real server and a stand-in for OpenAI's Responses API driven by the official SDK
- the server going down and coming back
- uploading a real PDF, a Word file and an image read with OCR
- the overlay window, a real screen capture read with OCR and solved through the server, a dragged region, and the global shortcut pressed through Windows
- a session saved to History, with an AI debrief
- accounts: sign-up in Settings, an encrypted token that survives a restart, usage, a Stripe webhook upgrading to Pro, and the plan limit
- crash reports: nothing before consent, then a JavaScript error and a real renderer crash reaching the server
- updates: a newer version found, downloaded and verified from a local feed
- system-audio loopback
- the web app, built and on the dev server

Screenshots land in `tests/e2e/.output`. The manual walkthrough is in [TEST-GUIDE.md](TEST-GUIDE.md).
