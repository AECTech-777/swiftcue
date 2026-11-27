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

## Layout

| Path | What it is |
| --- | --- |
| `packages/engine` | On-device analysis: question detection, story retrieval, cue, speech check. No network calls. |
| `packages/app` | The React interface, audio capture and transcription, shared by desktop and web |
| `packages/shared` | API types, prompts, and the overlay and shortcut protocol, shared by the server and clients |
| `apps/desktop` | The Electron app for Windows |
| `apps/web` | The browser app (Chromium browsers) |
| `apps/server` | Issues short-lived Deepgram tokens, and streams Claude answers and screen solutions. API keys stay here. |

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

- cloud mode, through the real server, with mocks of Deepgram and Anthropic's Messages API driven by the official SDK
- local mode, with real Whisper (downloads tiny.en on first run) and a mock of Ollama
- uploading a real PDF and Word file
- the overlay window, a real screen capture solved through the server, a dragged region, and the global shortcut pressed through Windows
- system-audio loopback
- the web app, built and on the dev server

Screenshots land in `tests/e2e/.output`. The manual walkthrough is in [TEST-GUIDE.md](TEST-GUIDE.md).
