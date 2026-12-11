// Smoke test for the Cloudflare adapter. Run it against a live `wrangler dev`:
//   npm run dev:cf
//   node scripts/cf-smoke.mjs
// The base URL can be set with CF_SMOKE_URL (default http://127.0.0.1:8787).

import WebSocket from "ws";

const BASE = process.env.CF_SMOKE_URL ?? "http://127.0.0.1:8787";
const WS_BASE = BASE.replace(/^http/, "ws");
const TIMEOUT_MS = 8000;

function fail(message) {
  console.error(`FAIL ${message}`);
  process.exit(1);
}

function connect(url, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (options.token !== undefined) headers.Authorization = `Bearer ${options.token}`;
    const ws = new WebSocket(url, options.protocols ?? [], { headers });
    const frames = [];
    const waiters = [];
    const timer = setTimeout(() => fail(`socket did not open: ${url}`), TIMEOUT_MS);
    ws.on("message", (data) => {
      frames.push(JSON.parse(data.toString()));
      for (const wake of waiters.splice(0)) wake();
    });
    ws.on("error", (error) => reject(error));
    ws.on("unexpected-response", (_request, response) => {
      reject(new Error(`upgrade rejected with ${response.statusCode}`));
    });
    ws.on("open", () => {
      clearTimeout(timer);
      resolve({
        ws,
        frames,
        async next(predicate) {
          const deadline = Date.now() + TIMEOUT_MS;
          for (;;) {
            const found = frames.find(predicate);
            if (found !== undefined) return found;
            if (Date.now() > deadline) {
              throw new Error(`no matching frame, got ${JSON.stringify(frames)}`);
            }
            await new Promise((wake) => {
              waiters.push(wake);
              setTimeout(wake, 50);
            });
          }
        },
      });
    });
  });
}

async function post(path, body, token) {
  const headers = { "Content-Type": "application/json" };
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return fetch(`${BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

async function main() {
  const health = await fetch(`${BASE}/healthz`);
  if (health.status !== 200) fail(`/healthz returned ${health.status}`);
  const healthBody = await health.json();
  if (healthBody.ok !== true) fail(`/healthz body ${JSON.stringify(healthBody)}`);
  console.log(`OK   /healthz -> ${JSON.stringify(healthBody)}`);

  const created = await post("/api/parties", {
    userId: "u_smoke_host",
    deviceId: "d_smoke_host",
    displayName: "Host",
  });
  if (created.status !== 201) fail(`create returned ${created.status}: ${await created.text()}`);
  const party = await created.json();
  console.log(`OK   create -> ${party.code}`);

  const host = await connect(`${WS_BASE}/ws/parties/${party.code}`, {
    protocols: ["bitchord.v1", `bitchord.token.${party.token}`],
  });
  const welcome = await host.next((frame) => frame.type === "welcome");
  if (!Array.isArray(welcome.features) || !welcome.features.includes("chat")) {
    fail(`welcome has no chat feature: ${JSON.stringify(welcome.features)}`);
  }
  console.log(`OK   host welcome, subprotocol ${host.ws.protocol}, features ${JSON.stringify(welcome.features)}`);

  const joined = await post(
    `/api/parties/${party.code}/join`,
    { userId: "u_smoke_guest", deviceId: "d_smoke_guest", displayName: "Guest" },
  );
  if (joined.status !== 200) fail(`join returned ${joined.status}: ${await joined.text()}`);
  const guestBody = await joined.json();

  const guest = await connect(`${WS_BASE}/ws/parties/${party.code}`, { token: guestBody.token });
  await guest.next((frame) => frame.type === "welcome");
  await host.next((frame) => frame.type === "members" && frame.members.length === 2);
  console.log("OK   guest joined, both sockets have a welcome");

  host.ws.send(JSON.stringify({ type: "chat", text: "hello from the smoke test" }));
  const hostChat = await host.next((frame) => frame.type === "chat");
  const guestChat = await guest.next((frame) => frame.type === "chat");
  if (hostChat.text !== "hello from the smoke test" || guestChat.text !== hostChat.text) {
    fail(`chat mismatch: ${JSON.stringify([hostChat, guestChat])}`);
  }
  console.log("OK   chat reached both members");

  host.ws.send(JSON.stringify({ type: "control", action: "play", positionMs: 0 }));
  const state = await guest.next(
    (frame) => frame.type === "state" && frame.playback.isPlaying === true,
  );
  console.log(`OK   play control reached the guest, seq ${state.playback.seq}`);

  host.ws.close();
  guest.ws.close();
  console.log("PASS cloudflare smoke test");
}

main().catch((error) => fail(error instanceof Error ? error.stack ?? error.message : String(error)));
