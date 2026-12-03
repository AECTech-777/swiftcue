# SwiftCue roadmap: version 1

Version 1 targets **Windows desktop** and a **web app** from one codebase, with **cloud mode** and **local mode**. The bar is feature parity with LockedIn AI's core interview copilot. The difference is grounding: answers are built on the user's own confirmed stories and never claim experience they don't have.

## Scope

In version 1:

- Live copilot. It hears the interviewer and you separately, detects the question, and streams an answer.
- Grounding in confirmed stories, routine answers, resume and job description. The "Do not claim" guard stays.
- Coding copilot. It captures the problem from the screen and gives a solution with an explanation and complexity.
- Speech coaching while you answer: filler words, vague wording, missing number, pace.
- Session history: transcript, summary and report.
- Overlay: always on top, click-through, adjustable opacity, global hotkeys, hidden from screen capture.

Not in version 1: mock interviews, career tools (resume, cover letter, job tracker), mobile, macOS, remote human helper.

**Will not build:** features meant to defeat proctoring or detection, such as a disguised process name, hiding from Task Manager, or evading assessment monitoring. Hiding the overlay from screen capture (`setContentProtection`) is a standard OS privacy flag and is in scope.

## Architecture

```
packages/
  engine/    On-device analysis: question detection, story retrieval, cue, speech check.
             Pure TypeScript with no network calls; a test enforces this.
  app/       The React interface, shared by desktop and web. It talks to its host
             only through the Platform interface (packages/app/src/platform.tsx).
  shared/    API types shared with the server.
apps/
  desktop/   Electron. src/main = services, src/preload = bridge,
             src/shared/ipc.ts = the typed IPC contract, renderer/ = mounts the app.
  web/       Vite SPA. Mounts the same app with a browser Platform.
  server/    Node API: speech-to-text tokens. Later: AI proxy, accounts, billing.
```

Rules:

1. UI code never checks which host it runs in. It asks the `Platform` for a capability and renders a fallback when that capability is `null`.
2. The main process owns hardware and native features: windows, shortcuts, screen capture, local models, files.
3. API keys never ship in a client. Cloud calls go through `apps/server`, or use short-lived tokens it issues.
4. Every cloud feature has an interface with two implementations, cloud and local. The user picks a mode in Settings.

## Phases

### Phase 1: Restructure (done)

- Monorepo with npm workspaces. The engine, app, desktop and web are separate packages.
- `Platform` interface. The `if (window.swiftcue)` checks are gone.
- Main process and preload rewritten in TypeScript, with one typed IPC contract.
- IPC calls accepted only from the app's own window. Navigation and pop-ups blocked. Strict CSP in production.
- Atomic JSON writes. Data folder unchanged (`%APPDATA%\SwiftCue`) and browser storage keys unchanged.
- Dev script with hot reload for the renderer and automatic restart for the main process.
- Removed: the Whisper IPC handler, which nothing called.
- Legacy Windows speech recognizer kept until Phase 2 replaces it.

### Phase 2: Audio and transcription (done)

- **Interface redesign:**
  - Sidebar shell with keyboard shortcuts: Ctrl+1/2/3 for the pages, Ctrl+L to listen, Ctrl+K to ask.
  - Design tokens with dark and light themes.
  - Live session page: the cue card, live level meters per speaker, a transcript with timestamps and streaming partials, and delivery flags.
  - Redesigned Stories editor and a new Settings page.
- **Capture in the renderer**, shared by desktop and web:
  - Desktop: system audio through `getDisplayMedia`, answered by the main process with WASAPI loopback and no picker.
  - Web: the user shares a tab with audio.
  - Microphone through `getUserMedia`.
  - An AudioWorklet turns audio into 16 kHz PCM, in an AudioContext with no output sink so its clock stays real time on PCs without speakers.
- **Two streams, two speakers.** Call audio is the interviewer and the mic is you. A "Microphone" mode covers in-person interviews.
- **`Transcriber` interface:**
  - Cloud: Deepgram Nova-3 over WebSocket, one socket per speaker. Uses a 30 s token from `apps/server`, bearer subprotocol auth, KeepAlive, CloseStream on stop, and reconnects up to 3 times.
  - Local: Whisper via transformers.js in a Web Worker, on WebAssembly. It runs on both desktop and web with no native binary. The model is cached by the browser, and the ONNX runtime ships with the app, not from a CDN. A voice-activity segmenter feeds it, and the interviewer is transcribed first.
  - Decision change: this replaced the planned whisper.cpp binary.
- **Desktop:** the UI is served from `app://swiftcue`, a secure origin. The legacy Windows speech recognizer is removed.
- **Server:** `apps/server` (Hono) with `/health` and `POST /v1/stt/token`. It has CORS, a rate limit, an optional client key, and binds to localhost by default.
- **Tests:**
  - 31 unit tests.
  - An e2e suite that plays real speech through Chromium's fake microphone into the built desktop and web apps, in both modes.

### Phase 3: AI answers (done)

- **`AnswerProvider` interface:**
  - Cloud: Claude through `POST /v1/answer` on the server, streamed to the app as server-sent events. Uses the official SDK, `claude-opus-5-5` by default (Sonnet 5.5 and Haiku 5.5 in Settings), `effort: low`, and server-side refusal fallback.
  - Local: Ollama's `/api/chat`, with a 16K context.
- **One shared prompt** (`packages/shared/src/answer.ts`):
  - Rules forbid invented experience and anything on a "Do not claim" list.
  - The profile holds enabled documents, confirmed stories and written answers, in a deterministic order, so the system prompt is cached (Anthropic prompt caching; Ollama's prefix cache).
  - Recent transcript and the matched story give context for follow-ups.
- **Early starts:** begin from a partial question once it has 3 or more meaningful words; restart at most twice if the question changes; keep the answer when the finished question matches. An answer is cancelled upstream as soon as it is superseded.
- **Documents page:** PDF (pdf.js), Word (mammoth) and text files, all parsed on the device, plus paste. Each has a kind and a "Use in answers" switch.
- **UI:**
  - An AI answer card next to the cue: streaming text, model tag, "Started early", time to first words, Stop and Regenerate.
  - An AI section in Settings: on/off, Claude model, Ollama address and model.
- **Tests:**
  - 52 unit tests.
  - 40 e2e checks, including real speech feeding a streamed answer in cloud, local and web, and real PDF/DOCX uploads.

### Phase 3 plan (for reference)

- **`AnswerProvider` interface:**
  - Cloud: a streaming proxy in `apps/server`, multi-model, with Claude as the default.
  - Local: Ollama's OpenAI-compatible API on localhost.
- **The prompt contains:**
  - The detected question and recent transcript.
  - The resume and job description.
  - The best confirmed stories from `engine.retrieve`.
  - Routine answers.
  - The "Do not claim" list, with an instruction never to invent experience.
- **On screen:**
  - The story card still appears instantly, on-device.
  - The AI answer streams next to it.
  - Generation starts early on confident partial questions.
- **Context documents:** upload, extract text from PDF and DOCX, choose which documents a session uses.
- Latency target: first token within 1 s of the question ending.

### Phase 4: Overlay and coding copilot (done)

- **Overlay window** (`apps/desktop/src/main/overlay.ts`, `packages/app/src/overlay`):
  - A second, frameless window, always on top of full-screen apps. It is shown without taking focus, and its size and position are remembered.
  - A thin view: the dashboard runs the session and publishes its state, and the overlay's buttons send commands back over typed IPC.
  - It shows the status, the question, the cue, the AI answer and the screen solver.
  - Click-through, and an opacity slider kept in step with Settings.
- **Capture protection:** "Hide SwiftCue from screen sharing" (on by default) calls `setContentProtection` on both windows. The overlay footer shows whether it is on.
- **Global shortcuts:**
  - Five, all remappable in Settings with a key recorder: show or hide the overlay, capture and solve, start or stop listening, clear, and click-through.
  - Each shows its status: active, off, invalid, used twice, or used by another app.
- **Screen solver:**
  - Desktop: the screen under the mouse, any screen, or a chosen window, through `desktopCapturer`. SwiftCue's own windows are always left out. Where thumbnails come back empty (remote desktop, virtual displays), it takes one frame from a video stream instead.
  - Web: frames from one `getDisplayMedia` share.
  - Captures are scaled to at most 1920 px. "Solve a region" crops the last capture.
  - Cloud: `POST /v1/solve`, Claude with adaptive thinking and `effort: medium`, streamed as server-sent events with a "thinking" event.
  - Local: an Ollama vision model; text-only models are refused with a clear message.
  - The output has fixed sections: problem, approach, code (with a Copy button), complexity, edge cases, and what to say.
- **Web:** the solver is an in-page card. Settings explains that a browser can't stay on top or hide from screen sharing.
- **Tests:**
  - 62 unit tests.
  - 61 e2e checks, including a real screen capture, a dragged region, and the global shortcut pressed through Windows.
  - Protection checked from outside: another app capturing the screen saw 0% of the overlay while protected, and 55% once protection was off.
  - One real Claude solve of a C++ screenshot: first words in 1.8 s, the full solution in 8.9 s.

### Phase 5: Sessions, coaching, release (done, except what needs outside accounts)

- **Session history** (`packages/app/src/history`):
  - Recorded as you go: the transcript, questions with the story the cue used and the AI answer, screen solutions, and per-answer delivery.
  - Saved on the device: `sessions.json` on desktop, browser storage on the web, newest 100 kept.
  - A session ends on Clear, after 30 idle minutes, or when the app closes.
  - The History page (Ctrl+4) shows a report: stats, delivery notes, an AI debrief (`POST /v1/report`, or Ollama), questions, solutions and the transcript. It can be copied or downloaded as Markdown.
- **Live speech coaching:**
  - Pace comes from transcriber timestamps: Deepgram word start and duration, or the Whisper segment's length.
  - `summarizeCoaching` in the engine rolls up pace, fast and slow answers, fillers, vague words, missing numbers and the longest answer into notes.
- **Server accounts** (`apps/server/src/accounts.ts`, built-in `node:sqlite`):
  - Email and password with scrypt, and revocable 30-day tokens stored as SHA-256 hashes.
  - Free and Pro plans plus credits, metered per calendar month. AI requests count at their first words; transcription counts from the app's reports once a minute.
  - The app stores its token DPAPI-encrypted (`safeStorage`).
- **Billing** (`apps/server/src/billing.ts`, `stripe` 23.1.0): Checkout (subscription and credit pack), the customer portal, and signed, applied-once webhooks.
- **Release:**
  - NSIS installer plus the portable build, and an original icon (`apps/desktop/build`).
  - `electron-updater` 6.8.12 against GitHub Releases. The portable build reports that it can't self-update.
  - Signing switches on when `CSC_LINK` and `CSC_KEY_PASSWORD` are set.
  - Crash reports (Crashpad minidumps and JavaScript errors) go to the user's own server, only after opt-in.
- **Tests:** 78 unit tests and 84 e2e checks, including a real renderer crash uploading a minidump, and an update downloaded and verified from a local feed.

Still to do, because each needs an outside account or a purchase:

- A code-signing certificate, or Azure Trusted Signing. Then add `publisherName` so updates are checked against the signature.
- Live Stripe keys, prices and the webhook endpoint on the hosted server.
- The first GitHub Release (`npm run release -w @swiftcue/desktop` with `GH_TOKEN`).
- Password reset by email, which needs an email service.
- Optional cloud sync of history.

## Decisions

| Decision | Proposal |
| --- | --- |
| Cloud speech-to-text | **Decided:** Deepgram Nova-3 |
| Cloud AI | **Decided:** Claude by default, with a model picker. Behind `AnswerProvider`. |
| Local speech-to-text | **Decided:** Whisper tiny.en or base.en through transformers.js (it replaced whisper.cpp; see Phase 2) |
| Local AI | **Decided:** Ollama, with the user's choice of model |
| Server hosting | Any Node host. Fly.io or Render keeps latency low. |
| Auth | **Decided:** email and password accounts on the server (Phase 5). A server without `ACCOUNTS_DB` stays single-user. |
| Billing | **Decided:** Stripe Checkout and the customer portal; Free, Pro and credit packs |
