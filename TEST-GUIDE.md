# SwiftCue test guide

## Automated

```bash
npm run typecheck
npm test
npm run e2e
```

**Unit tests (81):**

- Engine (19): question detection, story matching, the confirm rules, the "Do not claim" guard, follow-ups, speech checks, and no network calls. Pace from the transcriber's timestamps, and the session coaching summary.
- Audio and transcription (9):
  - Deepgram utterance assembly and PCM conversion.
  - Voice-activity segmenting, including someone already talking when listening starts and very long speech.
  - Whisper caption filtering and settings validation.
  - A cloud round-trip against a mock Deepgram: token, bearer auth, query parameters, PCM bytes, transcripts, clean close.
- AI answers (13):
  - Early starts, refreshes and keeps; cancellation; stale words never leaking into a new answer; which lines count as questions.
  - Profile building and document validation.
  - SSE parsing.
  - Cloud answers through the real server and the official SDK; local answers through a mock of Ollama.
- Screen solver, shortcuts and overlay settings (7):
  - A solve goes capturing, waiting, thinking, streaming, done. A new capture cancels the old one, and its late words never leak in. Stop keeps what arrived.
  - A cloud solve goes through the real server with the screenshot as an image block. A local solve sends Ollama the image, and a model without vision is refused before anything is sent.
  - Key presses become shortcuts from the physical key. Shift-only and bare keys are rejected, and stored shortcuts are validated.
  - Opacity can't go below 35%.
- History and accounts in the app (4):
  - Stored sessions are validated, newest first, and capped. The title, coaching and Markdown export are checked.
  - Sign-up from the app, after which every cloud request carries the token.
  - Deepgram's word timestamps become speech timing, and streamed seconds are reported to the server, which stops listening at the plan limit.
- Server address and status in the app (3): the built-in server replaces the old default but never an address the user chose; addresses are checked; the status line says what works and what to do.
- Server (26):
  - Accounts: scrypt password hashes, revocable tokens, clear errors for a taken email, a short password or a wrong password. Cloud routes need sign-in.
  - Metering: an answer counts at its first words, so a cancelled one is free. Credits take over after the allowance, then a 402. Transcription reports are capped, and the allowance resets each month.
  - Stripe, through the official SDK against a mock: checkout for Pro and credits, and the portal. Forged webhooks are rejected, each event is applied once, and a cancellation returns the plan to Free while keeping credits.
  - Crash reports: Electron minidumps (plain and gzipped) and JavaScript errors are saved; malformed ones are refused.
  - Speech tokens, CORS, rate limits.
  - Answers stream through the official Anthropic SDK to a mock Messages API. The request carries `effort: low`, a cached system prompt that stays byte-identical across questions, and `fallbacks: "default"` (none for Haiku).
  - Refusals and API errors are reported clearly, and the upstream request is cancelled when the app stops reading.
  - Bad input is rejected before Claude is called.
  - Screen solves send the image block, adaptive thinking, `effort: medium` and the fallback; a "thinking" event comes before the text. Bad images (type, base64, size) are rejected.

**End to end (`npm run e2e`):** drives the built app over the DevTools protocol, with real spoken audio from `tests/e2e/fixtures/question.wav` as the microphone.

| Scenario | What it proves |
| --- | --- |
| `history` | A spoken question and a spoken answer (room microphone). The live delivery line shows pace from Deepgram's timestamps and the filler. Clear saves the session. History shows 2 questions, 1 answer, pace, fillers, delivery notes and the story per question. The AI debrief streams with the transcript and measured delivery, and the session and debrief survive a restart. Delete asks twice. |
| `account` | A server with accounts refuses cloud AI until sign-in, and says so. You create an account in Settings, and the token is stored DPAPI-encrypted. Answers work and count against Free. A signed Stripe webhook upgrades the plan to Pro. You stay signed in after a restart. At the limit, the answer card says how to continue. Crash reports: nothing is sent before consent; after it, a JavaScript error and a real renderer crash (minidump) reach the server. |
| `updates` | Against a local update feed: version 0.5.1 is found, downloaded and verified (sha512). The sidebar and Settings offer **Restart to install**. |
| `cloud` (server status) | The sidebar shows **Server online**. With the server stopped: **Server offline**, **Retry**, and a notice that cloud features are paused. Retry finds the restarted server, with a "connected again" notice. |
| `overlay` | All five global shortcuts register with Windows. The overlay opens as its own window with capture protection on, and mirrors the cue and AI answer. Its capture button takes a real screenshot (not blank, at most 1920 px) that the solver answers in the overlay and the dashboard. A dragged region sends only that part. A separate app capturing the screen sees none of the overlay while it is protected, and sees it once protection is off. Click-through, opacity synced to Settings, and Ctrl+Shift+Space pressed through Windows hides and shows it. |
| `ui` | Keyboard navigation, Settings switches, a typed coding question shows the code pane |
| `cloud` | Mic audio streamed as 16-bit PCM, an early cue while the question is still arriving, the final cue, the "Do not claim" warning. The AI answer streams from Claude through the server, starts early, is grounded in the resume and story, and shows time to first words. Also a clean close, and a clear error when the server is down. |
| `local` | Whisper downloads and loads, transcribes the spoken question, builds the cue; Ollama answers from the same profile |
| `documents` | A real PDF and Word file are uploaded through the file input, read on the device, typed by name, counted, and kept after a reload |
| `loopback` | System audio opens with no picker, or fails with a clear message |
| `web` / `webdev` | The browser build and the dev server: cloud transcription and AI answers through CORS, and local Whisper. The screen solver solves a frame from a shared screen, and the page says a browser can't hide from sharing. |

Run one scenario with `npx tsx tests/e2e/run.ts cloud`.

The e2e run cannot check two things on a machine like the build PC, so check them by hand:

- Loopback carries real call audio when the machine has a sound output device (step 4 below).
- The real Claude API accepts the request (steps 10 and 12 below). The tests use a faithful mock.
- Capture protection hides SwiftCue in a real meeting app's screen share (step 13 below). The e2e run already proves it against a separate app capturing the screen.

## Manual

Run `npm run server` (with `DEEPGRAM_API_KEY` set) and `npm run dev`, or use `npm run exe`.

1. **Empty start.** **Live session** lists the readiness checks: no confirmed stories, 8 blank required answers, and the transcription mode. **Stories** says "No stories yet."
2. **Confirm rules.** On **Stories**, choose **New story**. The **Confirmed** switch stays off until the sentence and one beat are filled in. Editing a confirmed story makes it a draft again.
3. **Typed question.** Load the sample, then type `Tell me about a time you disagreed with a product manager about a missed deadline` into the ask bar.

   Expected:
   - The claim is "I held the release until we fixed the retry bug."
   - The number shows `2.0% to 1.3%`.
   - **Do not claim: missed deadline** is shown.
4. **A real call (cloud).** In Settings choose Cloud. The sidebar's server line turns green: **Server online**. Interviewer = **Call audio**. Start listening and play a video of someone asking an interview question.

   Expected:
   - The **Interviewer** meter moves.
   - Their words stream into the transcript.
   - The card turns to **Still being asked**, then **Say this**.
5. **Your answer.** With **Hear my answers** on, answer out loud. Your lines appear as **You**. Fillers ("kind of") and vague words show under **Delivery**.
6. **Local mode.** Switch to Local, choose **Download now**, and wait for **Ready**. Repeat step 4. The first listen after a restart reuses the cached model.
7. **In person.** Set Interviewer = **Microphone** and ask a question out loud. The single **Room** meter moves, and the question becomes the cue.
8. **Errors.** Stop the server and start listening in cloud mode: the error says the server could not be reached. Pull the microphone mid-session: the error says the microphone stopped.
9. **Web.** Run `npm run dev:web` and use Chromium. Listening with call audio asks you to pick a tab; leaving "Share tab audio" off gives a clear message.
10. **Real AI answers (cloud).** Set `ANTHROPIC_API_KEY` on the server and add your resume on **Documents**. Ask a question you have a confirmed story for.

    Expected:
    - The AI answer starts within about a second and names that story's facts.
    - On a second question, the server log line for that answer shows `cache read` above 0.
    - Asking about something not in your profile gives an honest "closest experience" answer, not invented experience.
11. **Local AI.** Install Ollama and run `ollama pull llama3.2`. In Settings → Local, choose **Check**; it lists the model. Ask a question: the answer comes from Ollama.
12. **Overlay and screen solver.** In the Windows app, press **Ctrl+Shift+Space**: the overlay appears top right without taking focus. Open a coding problem (for example a LeetCode page) and press **Ctrl+Shift+Enter**.

    Expected:
    - The overlay switches to **Screen solver**, shows **Thinking…**, then streams the problem, approach, code, complexity and edge cases.
    - The code is in the language of the page's starter code.
    - In the dashboard, **Solve a region** lets you drag over just the problem and solve again.
    - The click-through button (or **Ctrl+Shift+M**) lets clicks pass through the overlay; press **Ctrl+Shift+M** again to use it.
13. **Hidden from screen sharing.** Start a Teams, Zoom or Meet call (or OBS) and share your whole screen. Look at what the other side sees, or at OBS's preview.

    Expected:
    - SwiftCue's dashboard and overlay are not in the shared picture.
    - Turn off **Settings → Overlay → Hide SwiftCue from screen sharing**: both windows appear in the share, and the overlay footer says "Visible to screen capture".
14. **History and debrief.** Answer two or three questions out loud with **Hear my answers** on, then choose **Clear**. On **History** (Ctrl+4), the session shows your pace and fillers. Choose **Write the debrief**, then **Download** to save it as Markdown.
15. **Accounts and Stripe (test mode).** Create a Stripe account, stay in test mode, and create two prices: a monthly "Pro" subscription and a one-time "300 credits".

    Start the server:
    ```powershell
    $env:ACCOUNTS_DB = "data/swiftcue.db"
    $env:STRIPE_SECRET_KEY = "sk_test_..."
    $env:STRIPE_PRICE_PRO = "price_..."
    $env:STRIPE_PRICE_CREDITS = "price_..."
    stripe listen --forward-to localhost:8787/v1/billing/webhook   # prints the webhook secret
    $env:STRIPE_WEBHOOK_SECRET = "whsec_..."
    npm run server
    ```

    Expected:
    - In **Settings → Account**, create an account. **Upgrade to Pro** opens Stripe Checkout in your browser.
    - Pay with the test card 4242 4242 4242 4242.
    - Back in SwiftCue, the account shows **Pro**. **Manage billing** opens Stripe's portal, and cancelling there returns the plan to Free.
16. **Installer and updates.** Run `npm run dist`, then install `apps/desktop/release/SwiftCue-Setup-<version>.exe`. Windows SmartScreen warns, because the build is unsigned; choose **More info → Run anyway**.

    Expected:
    - SwiftCue is in the Start menu with its icon. Uninstalling keeps `%APPDATA%\SwiftCue`.
    - To try updates: bump the version, run `npm run release -w @swiftcue/desktop` with `GH_TOKEN` set, and start the installed app. Within a minute, **Update ready** appears in the sidebar.
17. **Crash reports.** Turn on **Settings → About → Send crash reports**, then make the renderer crash (or wait for a real error). A report appears in the server's `data/crashes` folder.
