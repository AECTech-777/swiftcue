# SwiftCue test guide

## Automated

```bash
npm run typecheck
npm test
npm run e2e
```

**Unit tests (93):**

- Engine (15): opening lines (the right kind for each question, rotation, short whole sentences that claim no experience), question detection, common questions, early and settled questions, follow-ups, speech checks and the session coaching summary, and no network calls from the analysis code.
- Audio and transcription (6): PCM conversion, voice-activity segmenting (including steady background noise and very long speech), Whisper caption filtering, settings validation, and that the session only ever creates the on-device Whisper transcriber.
- AI answers (15):
  - Opening lines: shown at once, sent with the request, kept through restarts of the same question, new for the next one, off when turned off; a greeting is answered by its line alone, and Regenerate asks the AI.
  - Early starts, refreshes and keeps; cancellation; stale words never leaking into a new answer; which lines count as questions.
  - Profile building (resume, then job description, then notes) and document validation.
  - SSE parsing.
  - App to SwiftCue server to OpenAI (official SDK, against a stand-in): only text is sent.
- Screen solver, shortcuts and overlay settings (8):
  - A solve goes capturing, reading (OCR), waiting, thinking, streaming, done, and only the text read is sent. A capture with no readable text never reaches the server. A new capture cancels the old one, and its late words never leak in. Stop keeps what arrived.
  - Screen text is tidied and kept within the server's limit.
  - Key presses become shortcuts from the physical key. Shift-only and bare keys are rejected, and stored shortcuts are validated. Opacity can't go below 35%.
- History and accounts in the app (4): stored sessions are validated, newest first, and capped; title, coaching and the Markdown export; a question that settles in two parts is kept once; sign-up from the app, after which every AI request carries the token and the live session, and an answer costs no time of its own.
- Server address and status in the app (3): the built-in server replaces the old default but never an address the user chose; addresses are checked; the status line says what works and what to do.
- Server (42):
  - Accounts: scrypt password hashes, revocable tokens, clear errors, sign-ups capped per address. AI routes need sign-in.
  - Session time: answers and solves need a running session; time is charged between beats, not per answer (five answers in 30 seconds cost 30 seconds); a 10-minute silence pauses answers and is charged 90 seconds at most; stop closes the session for good, and another user can't borrow it. At zero, a clear 402, and bought minutes take over. Debriefs need a session from the last 7 days and cost no time. Time resets each month; Pro gets 3 hours. Old credits become minutes once. Every plan uses the server's model, and the prompt cache key is per user and not reversible.
  - Stripe, through the official SDK against a mock: checkout for Pro and 60-minute packs, and the portal. Forged webhooks are rejected, each event is applied once.
  - Crash reports: Electron minidumps (plain and gzipped) and JavaScript errors are saved.
  - Health reports the AI, the model and the version. The old speech-token routes are gone, and the API key never appears in a response. CORS, rate limits and `TRUST_PROXY`.
  - The opening line the app showed goes with the question, so the answer continues from it; the cached instructions don't change.
  - Answers stream through the official OpenAI SDK to a stand-in for the Responses API, with the server's model and low effort; a model sent by the app is ignored. The instructions are byte-identical across questions, so OpenAI's prompt cache hits. `OPENAI_REASONING_EFFORT=off` sends no reasoning setting.
  - Content-filter stops are reported as refusals, OpenAI errors become readable messages, and the upstream request is cancelled when the app stops reading. Bad input and a missing key are rejected before OpenAI is called.
  - Screen text is solved at the deeper effort, with a "thinking" event first. Text from documents, the transcript and the screen can't close or open prompt sections.
  - The debrief gets the transcript, the questions and the delivery, as text.
  - Status page and spending limit: costs from OpenAI's token counts (cached input at its own price, dated model names, unknown models left unpriced); the $10 default and the month reset; requests are recorded without their text; at the limit an AI request gets a 503 and OpenAI is not called. The page is off without `ADMIN_TOKEN`, needs the token, locks out after 5 wrong tries, sends a strict CSP, and refuses changes from other sites.

**End to end (`npm run e2e`):** drives the built app over the DevTools protocol, with real spoken audio from `tests/e2e/fixtures/question.wav` as the microphone, real Whisper (tiny.en, downloaded once into `tests/e2e/.output/model-cache`) and real Tesseract OCR. The server is the real one; only OpenAI is a stand-in.

| Scenario | What it proves |
| --- | --- |
| `session` | Whisper loads on the device and transcribes the spoken question. The answer card shows the question and streams the answer from the server, grounded in the resume, with the server's model name and time to first words. Only text went to OpenAI: the rules and resume as instructions, the question as input, `store: false`. The sidebar shows **Server online**. No renderer errors or CSP violations. |
| `offline` | With the server stopped, the answer card says it could not be reached; the sidebar shows **Server offline**, **Retry**, and a notice that AI features are paused. Retry finds the restarted server, and **Regenerate** answers. |
| `documents` | A real PDF and Word file, and a PNG of a job posting read with OCR, are uploaded through the file input, read on the device, typed by name, counted, and kept after a reload. |
| `ui` | No Stories page. Ctrl+1 to Ctrl+4 open the pages. Settings offers the Whisper download, names the server's OpenAI model, and has no Ollama, Claude or Deepgram settings. A typed question shows on the answer card and is answered. |
| `overlay` | All five global shortcuts register with Windows. The overlay opens as its own window with capture protection on, and mirrors the question and answer. With a coding problem shown on screen (another app's window), its capture button reads the screen with OCR and the solution streams into the overlay and the dashboard. Only the screen text is sent (no image), at the deeper effort, and the dashboard shows what was read. A dragged region reads only that part. A separate app capturing the screen sees none of the overlay while it is protected, and sees it once protection is off. Click-through, opacity synced to Settings, and Ctrl+Shift+Space pressed through Windows hides and shows it. |
| `history` | A spoken question is heard, answered early, then completed: the answer card follows the whole question, and History keeps it once. A typed question is added. Clear saves the session with 2 questions in order. The AI debrief streams with the transcript and questions at the deeper effort, and the session and debrief survive a restart. Delete asks twice. |
| `account` | A server with accounts refuses AI answers until sign-in, and says so. You create an account in Settings, and the token is stored DPAPI-encrypted. Free shows 15 minutes. Outside a live session the answer card says to start listening; listening starts the session clock and shows the time left, and the spoken question is answered with the server's model. The session's time, not the answers, counts against Free. A signed Stripe webhook upgrades the plan to Pro with 3 hours. You stay signed in after a restart. With no time left, listening still works, a notice says answers are paused, and the answer card says how to continue. Crash reports: nothing is sent before consent; after it, a JavaScript error and a real renderer crash (minidump) reach the server. |
| `updates` | Against a local update feed: the next version is found, downloaded and verified (sha512). Settings offers **Restart to install**. |
| `web` / `webdev` | The browser build and the dev server: Whisper in the browser hears the spoken question, and the answer streams through CORS. The screen solver reads a frame from a shared screen (Chromium's fake device shows no text, so it explains that), and the page says a browser can't hide from sharing. |
| `loopback` | System audio opens with no picker, or fails with a clear message. |

Run one scenario with `npx tsx tests/e2e/run.ts session`.

The e2e run cannot check these on the build PC, so check them by hand:

- Loopback carries real call audio when the machine has a sound output device (step 3 below).
- The real OpenAI API accepts the request, with your chosen model (steps 6 and 8 below). The tests use a faithful stand-in.
- OCR reads a real coding page well enough to solve it (step 8).
- Capture protection hides SwiftCue in a real meeting app's screen share (step 9). The e2e run already proves it against a separate app capturing the screen.

## Manual

Set `OPENAI_API_KEY` (and optionally `OPENAI_MODEL`) as Windows user environment variables, then run `npm run server` and `npm run dev`, or use `npm run exe`. The server's first log lines name the model.

1. **Empty start.** **Live session**'s answer card says it is listening for a question and lists what it has: no resume, no job description, and the Whisper model in use. The sidebar shows **Server online** and "Whisper on device · OpenAI <model>".
2. **Whisper.** In **Settings → Speech to text**, choose tiny.en or base.en and **Download now**; wait for **Ready**. The first listen after a restart reuses the cached model.
3. **A real call.** Interviewer = **Call audio**. Start listening and play a video of someone asking an interview question.

   Expected:
   - The **Interviewer** meter moves, and their words stream into the transcript.
   - The answer card shows the question (**Still being asked**, then **Question**). A **Start with** line appears at once, and the answer streams in after it without repeating it.
   - Say "Hi, how are you?": the card shows a **Say** line with **Instant reply**, and nothing waits on the network.
4. **Your answer.** With **Hear my answers** on, answer out loud. Your lines appear as **You**. Fillers ("kind of") and vague words show under **Delivery**.
5. **In person.** Set Interviewer = **Microphone** and ask a question out loud. The single **Room** meter moves, and the question is answered.
6. **Documents and real answers.** On **Documents**, add your resume (PDF or Word) and a job description; try a screenshot of a job posting too: its text is read on the device. Ask a question.

   Expected:
   - The answer starts within a second or two and uses your resume's facts.
   - On a second question, the server log line for that answer shows cached tokens above 0 (with accounts on).
   - Asking about something not in your documents gives an honest "closest experience" answer, not invented experience.
7. **Errors.** Stop the server and type a question: the answer card says the server could not be reached, and the sidebar offers **Retry**. Pull the microphone mid-session: the error says the microphone stopped.
8. **Overlay and screen solver.** In the Windows app, press **Ctrl+Shift+Space**: the overlay appears top right without taking focus. Open a coding problem (for example a LeetCode page) and press **Ctrl+Shift+Enter**.

    Expected:
    - The overlay switches to **Screen solver**, shows **Reading the screen…**, then **Thinking…**, then streams the problem, approach, code, complexity and edge cases.
    - In the dashboard, **Text read from the screen** shows exactly what was sent.
    - **Solve a region** lets you drag over just the problem and solve again.
    - The click-through button (or **Ctrl+Shift+M**) lets clicks pass through the overlay; press **Ctrl+Shift+M** again to use it.
9. **Hidden from screen sharing.** Start a Teams, Zoom or Meet call (or OBS) and share your whole screen. Look at what the other side sees, or at OBS's preview.

    Expected:
    - SwiftCue's dashboard and overlay are not in the shared picture.
    - Turn off **Settings → Overlay → Hide SwiftCue from screen sharing**: both windows appear in the share, and the overlay footer says "Visible to screen capture".
10. **Web.** Run `npm run dev:web` and use Chromium. Listening with call audio asks you to pick a tab; leaving "Share tab audio" off gives a clear message.
11. **History and debrief.** Answer two or three questions out loud with **Hear my answers** on, then choose **Clear**. On **History** (Ctrl+3), the session shows your pace and fillers. Choose **Write the debrief**, then **Download** to save it as Markdown.
12. **Model choice.** Stop the server, set `OPENAI_MODEL` to another model, and start it again. **Settings → AI answers** and the answer card show the new model.
13. **Accounts and Stripe (test mode).** Create a Stripe account, stay in test mode, and create two prices: a monthly "Pro" subscription and a one-time "60 minutes".

    Start the server:
    ```powershell
    $env:ACCOUNTS_DB = "data/swiftcue.db"   # OPENAI_API_KEY is already set as a user environment variable
    $env:STRIPE_SECRET_KEY = "sk_test_..."
    $env:STRIPE_PRICE_PRO = "price_..."
    $env:STRIPE_PRICE_CREDITS = "price_..."
    stripe listen --forward-to localhost:8787/v1/billing/webhook   # prints the webhook secret
    $env:STRIPE_WEBHOOK_SECRET = "whsec_..."
    npm run server
    ```

    Expected:
    - In **Settings → Account**, create an account. It shows **Session time 0 s / 15 min**.
    - Type a question without listening: the answer card says to start listening. Start listening: the session page shows the time left (**15 min left**), counting down. Stop after a minute, then **Refresh** in Settings: about a minute is used, however many questions were answered.
    - **Upgrade to Pro** opens Stripe Checkout in your browser.
    - Pay with the test card 4242 4242 4242 4242.
    - Back in SwiftCue, the account shows **Pro** with **3 h 00 min**. **Manage billing** opens Stripe's portal, and cancelling there returns the plan to Free.
14. **Installer and updates.** Run `npm run dist`, then install `apps/desktop/release/SwiftCue-Setup-<version>.exe`. Windows SmartScreen warns, because the build is unsigned; choose **More info → Run anyway**.

    Expected:
    - SwiftCue is in the Start menu with its icon. Uninstalling keeps `%APPDATA%\SwiftCue`.
    - To try updates: bump the version, run `npm run release -w @swiftcue/desktop` with `GH_TOKEN` set, and start the installed app. Within a minute, **Update ready** appears in the sidebar.
15. **Crash reports.** Turn on **Settings → About → Send crash reports**, then make the renderer crash (or wait for a real error). A report appears in the server's `data/crashes` folder.
