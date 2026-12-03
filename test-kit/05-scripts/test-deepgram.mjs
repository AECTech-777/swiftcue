// Used by test-deepgram.ps1.
import fs from "node:fs";
const key = process.env.DEEPGRAM_API_KEY;
if (!key) { console.log("no key in env"); process.exit(1); }
const wav = fs.readFileSync(process.argv[2]);
// find "data" chunk
let off = 12, rate = 16000, data;
while (off < wav.length) { const id = wav.toString("ascii", off, off+4); const size = wav.readUInt32LE(off+4);
  if (id === "fmt ") rate = wav.readUInt32LE(off+12); if (id === "data") { data = wav.subarray(off+8, off+8+size); break; } off += 8 + size; }
const url = `wss://api.deepgram.com/v1/listen?model=nova-3&encoding=linear16&sample_rate=${rate}&channels=1&smart_format=true&punctuate=true&language=en`;
const ws = new WebSocket(url, ["token", key]);
const t0 = Date.now(); const out = [];
ws.onopen = async () => { for (let i = 0; i < data.length; i += 3200) { ws.send(data.subarray(i, i+3200)); await new Promise(r => setTimeout(r, 20)); } ws.send(JSON.stringify({ type: "CloseStream" })); };
ws.onmessage = (e) => { const m = JSON.parse(e.data); const t = m.channel?.alternatives?.[0]?.transcript; if (m.is_final && t) out.push(t); };
ws.onclose = (e) => { console.log("close", e.code, "after", Date.now()-t0, "ms"); console.log("TRANSCRIPT:", out.join(" ")); };
ws.onerror = (e) => console.log("error", e.message ?? e);
