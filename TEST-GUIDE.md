# SwiftCue test guide

## Automated

```bash
npm run typecheck
npm test
npm run e2e
```

**Unit tests (62):**

- Engine (16): question detection, story matching, the confirm rules, the "Do not claim" guard, follow-ups, speech checks, and no network calls.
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
- Server (17):
  - Speech tokens, CORS, rate limits.
  - Answers stream through the official Anthropic SDK to a mock Messages API. The request carries `effort: low`, a cached system prompt that stays byte-identical across questions, and `fallbacks: "default"` (none for Haiku).
  - Refusals and API errors are reported clearly, and the upstream request is cancelled when the app stops reading.
  - Bad input is rejected before Claude is called.
  - Screen solves send the image block, adaptive thinking, `effort: medium` and the fallback; a "thinking" event comes before the text. Bad images (type, base64, size) are rejected.

**End to end (`npm run e2e`):** drives the built app over the DevTools protocol, with real spoken audio from `tests/e2e/fixtures/question.wav` as the microphone.

| Scenario | What it proves |
| --- | --- |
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
4. **A real call (cloud).** In Settings choose Cloud, set the server address, and choose **Test**; it says cloud transcription is ready. Interviewer = **Call audio**. Start listening and play a video of someone asking an interview question.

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
