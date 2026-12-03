// Used by crash-test.ps1. Talks to the app over the DevTools protocol.
const [port, what] = process.argv.slice(2);
let targets;
try {
  targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
} catch {
  console.log(`SwiftCue isn't reachable on port ${port}. Start it with start-app.ps1 first.`);
  process.exit(1);
}
const page = targets.find((t) => t.type === "page" && !/overlay/i.test(t.url)) ?? targets.find((t) => t.type === "page");
if (!page) {
  console.log("No SwiftCue window found. Start it with start-app.ps1 first.");
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => (ws.onopen = resolve));
let nextId = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  pending.get(message.id)?.(message);
};
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++nextId;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (what === "crash") {
  // The renderer dies, so no reply comes back: wait a moment instead.
  await Promise.race([send("Page.crash"), sleep(1500)]);
  console.log("Crash sent. The window goes blank; close SwiftCue and start it again.");
} else {
  // Thrown from a timer so it is a real uncaught error inside the app's page.
  const reply = await send("Runtime.evaluate", {
    expression: `setTimeout(() => { throw new Error("Manual test error from crash-test") }, 0); "ok"`,
    returnByValue: true,
  });
  console.log(reply.result?.result?.value === "ok" ? "JavaScript error raised in the app." : `Couldn't raise the error: ${JSON.stringify(reply)}`);
  await sleep(1500);
}
process.exit(0);
