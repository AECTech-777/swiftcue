# SwiftCue test guide

## Automated

```bash
npm run typecheck
npm test
npm run e2e
```

**Unit tests (31):**

- Engine (16): question detection, story matching, the confirm rules, the "Do not claim" guard, follow-ups, speech checks, and no network calls.
- Audio and transcription (9):
  - Deepgram utterance assembly and PCM conversion.
  - Voice-activity segmenting, including someone already talking when listening starts and very long speech.
  - Whisper caption filtering and settings validation.
  - A cloud round-trip against a mock Deepgram: token, bearer auth, query parameters, PCM bytes, transcripts, clean close.
- Server (6): token grant, the key never echoed, errors, client key, rate limit, CORS.

**End to end (`npm run e2e`):** drives the built app over the DevTools protocol, with real spoken audio from `tests/e2e/fixtures/question.wav` as the microphone.

| Scenario | What it proves |
| --- | --- |
| `ui` | Keyboard navigation, Settings switches, a typed coding question shows the code pane |
| `cloud` | Mic audio streamed as 16-bit PCM, an early cue while the question is still arriving, the final cue, the "Do not claim" warning, a clean close, a clear error when the server is down |
| `local` | Whisper downloads and loads, transcribes the spoken question, builds the cue |
| `loopback` | System audio opens with no picker, or fails with a clear message |
| `web` / `webdev` | The browser build and the dev server: cloud through CORS, and local Whisper |

Run one scenario with `npx tsx tests/e2e/run.ts cloud`.

The e2e run cannot check that loopback captures real call audio when the machine has no sound output device. Check that by hand (step 4 below).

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
