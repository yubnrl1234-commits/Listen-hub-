// End-to-end check of a running hub: Cloudflare or Node, local or remote.
//   node scripts/live-check.mjs <base-url>
// It needs only Node.js 22 or newer: built-in fetch and the global WebSocket.
// Every wait gives up after 10 seconds, and the first failure exits with 1.

const TIMEOUT_MS = 10_000;

if (typeof WebSocket !== "function") {
  console.log("FAIL setup: this Node.js has no global WebSocket");
  console.log("     install Node.js 22 or newer (on Termux: pkg install nodejs) and run again");
  process.exit(1);
}

const rawBase = process.argv[2];
if (rawBase === undefined || rawBase === "") {
  console.log("usage: node scripts/live-check.mjs <base-url>");
  console.log("example: node scripts/live-check.mjs https://YOUR-HUB-ADDRESS");
  process.exit(1);
}

let BASE;
try {
  const parsed = new URL(rawBase);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("bad scheme");
  BASE = parsed.origin + parsed.pathname.replace(/\/+$/, "");
} catch {
  console.log(`FAIL setup: "${rawBase}" is not an http or https address`);
  process.exit(1);
}

const WS_BASE = BASE.replace(/^http/, "ws");

const IDENTITY_A = { userId: "u_live_check_a", deviceId: "d_live_check_a", displayName: "Live A" };
const IDENTITY_B = { userId: "u_live_check_b", deviceId: "d_live_check_b", displayName: "Live B" };

function pass(step, reason) {
  console.log(`PASS ${step}: ${reason}`);
}

function note(text) {
  console.log(`NOTE ${text}`);
}

function warn(text) {
  console.log(`WARN ${text}`);
}

function fail(step, reason) {
  console.log(`FAIL ${step}: ${reason}`);
  process.exit(1);
}

function describe(frames) {
  if (frames.length === 0) return "no frames";
  return frames.map((frame) => frame.type).join(", ");
}

async function request(method, path, body, token) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new Error(`${method} ${path} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, json, text };
}

// One WebSocket, with a frame log and a timeout on every wait. The token travels
// in the subprotocol, because the global WebSocket cannot set headers.
function connect(code, token) {
  const url = `${WS_BASE}/ws/parties/${code}`;
  return new Promise((resolve, reject) => {
    let ws;
    try {
      ws = new WebSocket(url, ["bitchord.v1", `bitchord.token.${token}`]);
    } catch (error) {
      reject(error);
      return;
    }

    const frames = [];
    const wakes = new Set();
    let opened = false;

    const timer = setTimeout(() => {
      if (opened) return;
      try {
        ws.close();
      } catch {
        // nothing to do
      }
      reject(new Error("the socket did not open within 10 s"));
    }, TIMEOUT_MS);

    const socket = {
      /** Index of the next frame to arrive. Wait from here to see new frames only. */
      cursor: () => frames.length,
      send(frame) {
        ws.send(JSON.stringify(frame));
      },
      async waitFor(predicate, description, from = 0) {
        const deadline = Date.now() + TIMEOUT_MS;
        for (;;) {
          for (let index = from; index < frames.length; index += 1) {
            if (predicate(frames[index])) return frames[index];
          }
          if (Date.now() >= deadline) {
            throw new Error(`no ${description} within 10 s (got: ${describe(frames.slice(from))})`);
          }
          await new Promise((wake) => {
            wakes.add(wake);
            setTimeout(wake, 25);
          });
        }
      },
      /** True when no frame after `from` matches. Waits `ms` first. */
      async staysQuiet(predicate, from, ms = 1500) {
        const deadline = Date.now() + ms;
        while (Date.now() < deadline) {
          if (frames.slice(from).some(predicate)) return false;
          await new Promise((wake) => setTimeout(wake, 25));
        }
        return !frames.slice(from).some(predicate);
      },
      close() {
        try {
          ws.close();
        } catch {
          // already closed
        }
      },
    };

    ws.addEventListener("message", (event) => {
      let frame;
      try {
        frame = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
      } catch {
        return;
      }
      frames.push(frame);
      for (const wake of [...wakes]) {
        wakes.delete(wake);
        wake();
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      if (!opened) reject(new Error("the socket reported an error before it opened"));
    });
    ws.addEventListener("close", () => {
      clearTimeout(timer);
      if (!opened) reject(new Error("the socket closed before it opened"));
    });
    ws.addEventListener("open", () => {
      opened = true;
      clearTimeout(timer);
      resolve(socket);
    });
  });
}

const sockets = [];

async function main() {
  // 1. health, twice 2 s apart, so the server clock shows that it moves
  const firstHealth = await request("GET", "/healthz");
  if (firstHealth.status !== 200 || firstHealth.json?.ok !== true) {
    fail("health", `GET /healthz returned ${firstHealth.status} ${firstHealth.text.slice(0, 80)}`);
  }
  const firstMs = firstHealth.json.serverMs;
  await new Promise((wake) => setTimeout(wake, 2000));
  const secondHealth = await request("GET", "/healthz");
  if (secondHealth.status !== 200 || secondHealth.json?.ok !== true) {
    fail("health", `the second GET /healthz returned ${secondHealth.status} ${secondHealth.text.slice(0, 80)}`);
  }
  const secondMs = secondHealth.json.serverMs;
  if (typeof firstMs !== "number" || typeof secondMs !== "number") {
    fail("health", `serverMs is not a number: ${JSON.stringify([firstMs, secondMs])}`);
  }
  if (firstMs === secondMs) {
    warn(`serverMs was ${firstMs} on both calls, so the server clock did not move in 2 s`);
  } else {
    pass("health", `GET /healthz returned ok, serverMs ${firstMs} then ${secondMs} after 2 s`);
  }

  // 2. create a party
  const created = await request("POST", "/api/parties", IDENTITY_A);
  if (created.status !== 201) {
    fail("create", `POST /api/parties returned ${created.status} ${created.text.slice(0, 80)}`);
  }
  const party = created.json ?? {};
  if (typeof party.code !== "string" || party.code === "") fail("create", "the response has no code");
  if (typeof party.token !== "string" || party.token === "") fail("create", "the response has no token");
  if (typeof party.you?.memberId !== "string") fail("create", "the response has no you.memberId");
  const code = party.code;
  const tokenA = party.token;
  const memberIdA = party.you.memberId;
  pass("create", `party ${code} created for member A`);

  // 3. member A connects and gets a welcome
  const a = await connect(code, tokenA);
  sockets.push(a);
  const welcomeA = await a.waitFor((frame) => frame.type === "welcome", "welcome frame");
  if (!Array.isArray(welcomeA.features) || !welcomeA.features.includes("chat")) {
    fail("connect A", `welcome features do not list chat: ${JSON.stringify(welcomeA.features)}`);
  }
  pass("connect A", `welcome received, features ${JSON.stringify(welcomeA.features)}`);

  // 4. member B joins over REST and connects
  const markABeforeJoin = a.cursor();
  const joined = await request("POST", `/api/parties/${code}/join`, IDENTITY_B);
  if (joined.status !== 200) {
    fail("join B", `POST /api/parties/${code}/join returned ${joined.status} ${joined.text.slice(0, 80)}`);
  }
  const tokenB = joined.json?.token;
  if (typeof tokenB !== "string" || tokenB === "") fail("join B", "the join response has no token");
  const b = await connect(code, tokenB);
  sockets.push(b);
  await b.waitFor((frame) => frame.type === "welcome", "welcome frame");
  await a.waitFor(
    (frame) => frame.type === "members" && Array.isArray(frame.members) && frame.members.length === 2,
    "members frame with 2 members",
    markABeforeJoin,
  );
  await b.waitFor(
    (frame) => frame.type === "members" && Array.isArray(frame.members) && frame.members.length === 2,
    "members frame with 2 members",
  );
  pass("join B", "both sockets received a members frame with 2 members");

  // 5. chat from A reaches both members
  const markABeforeChat = a.cursor();
  const markBBeforeChat = b.cursor();
  const text = `live check ${new Date().toISOString()}`;
  a.send({ type: "chat", text });
  const chatA = await a.waitFor((frame) => frame.type === "chat", "chat frame", markABeforeChat);
  const chatB = await b.waitFor((frame) => frame.type === "chat", "chat frame", markBBeforeChat);
  for (const [who, frame] of [
    ["A", chatA],
    ["B", chatB],
  ]) {
    if (frame.memberId !== memberIdA) fail("chat", `${who} got sender ${frame.memberId}, expected member A`);
    if (frame.text !== text) fail("chat", `${who} got text ${JSON.stringify(frame.text)}`);
  }
  pass("chat", "both members received the chat frame with the right sender and text");

  // 5a. encrypted chat, when the hub lists the feature. The bytes are random
  // and opaque: this checks the relay, not the encryption.
  if (Array.isArray(welcomeA.features) && welcomeA.features.includes("chat-e2ee")) {
    const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString("base64url");
    const ct = Buffer.from(crypto.getRandomValues(new Uint8Array(40))).toString("base64url");
    const markABeforeE2ee = a.cursor();
    const markBBeforeE2ee = b.cursor();
    a.send({ type: "chat", enc: 1, nonce, ct });
    const echoA = await a.waitFor(
      (frame) => frame.type === "chat",
      "encrypted chat frame",
      markABeforeE2ee,
    );
    const echoB = await b.waitFor(
      (frame) => frame.type === "chat",
      "encrypted chat frame",
      markBBeforeE2ee,
    );
    for (const [who, frame] of [
      ["A", echoA],
      ["B", echoB],
    ]) {
      if (frame.enc !== 1) fail("chat-e2ee", `${who} got enc ${JSON.stringify(frame.enc)}`);
      if (frame.nonce !== nonce) fail("chat-e2ee", `${who} got a different nonce`);
      if (frame.ct !== ct) fail("chat-e2ee", `${who} got a different ciphertext`);
      if ("text" in frame) fail("chat-e2ee", `${who} got a text field`);
      if (frame.memberId !== memberIdA) fail("chat-e2ee", `${who} got the wrong sender`);
    }
    pass("chat-e2ee", "both members received the encrypted frame unchanged and with no text");
  } else {
    warn("the welcome frame does not list chat-e2ee, so encrypted chat was not checked");
  }

  // 6. a play control from the host reaches B as a playing state
  const markBBeforePlay = b.cursor();
  a.send({ type: "control", action: "play", positionMs: 0 });
  const state = await b.waitFor(
    (frame) => frame.type === "state" && frame.playback?.isPlaying === true,
    "state frame with isPlaying true",
    markBBeforePlay,
  );
  pass("play", `B received state with isPlaying true, seq ${state.playback.seq}`);

  // 7. an empty chat is refused to B alone
  const markABeforeEmpty = a.cursor();
  const markBBeforeEmpty = b.cursor();
  b.send({ type: "chat", text: "   " });
  const error = await b.waitFor(
    (frame) => frame.type === "error" && frame.error === "chat_empty",
    "chat_empty error frame",
    markBBeforeEmpty,
  );
  const leaked = !(await a.staysQuiet((frame) => frame.type === "chat", markABeforeEmpty));
  if (leaked) fail("empty chat", "member A also received a chat frame");
  pass("empty chat", `B got error chat_empty ("${error.message}") and A got no chat`);

  // 8. latency from a ping. It runs before the leave step, because leave
  // detaches the leaver's socket.
  const markABeforePing = a.cursor();
  const sentAt = performance.now();
  a.send({ type: "ping", clientMs: sentAt });
  await a.waitFor((frame) => frame.type === "pong", "pong frame", markABeforePing);
  const rtt = Math.max(0, Math.round(performance.now() - sentAt));
  pass("latency", `ping/pong round trip ${rtt} ms`);

  // 9. A leaves, then B leaves
  const markBBeforeLeave = b.cursor();
  const leftA = await request("POST", `/api/parties/${code}/leave`, undefined, tokenA);
  if (leftA.status !== 200) {
    fail("leave A", `POST /api/parties/${code}/leave returned ${leftA.status} ${leftA.text.slice(0, 80)}`);
  }
  await b.waitFor(
    (frame) => frame.type === "members" && Array.isArray(frame.members) && frame.members.length === 1,
    "members frame with 1 member",
    markBBeforeLeave,
  );
  pass("leave A", "B received a members frame with 1 member");

  const leftB = await request("POST", `/api/parties/${code}/leave`, undefined, tokenB);
  if (leftB.status !== 200) {
    fail("leave B", `POST /api/parties/${code}/leave returned ${leftB.status} ${leftB.text.slice(0, 80)}`);
  }
  const oldToken = await request("GET", `/api/parties/${code}`, undefined, tokenA);
  if (oldToken.status !== 401 && oldToken.status !== 404) {
    fail("leave B", `the old member token still works: GET /api/parties/${code} returned ${oldToken.status}`);
  }
  pass("leave B", `the party no longer accepts the old member token (${oldToken.status})`);

  const preview = await request("GET", `/api/parties/${code}/preview`);
  if (preview.status === 200 && preview.json?.memberCount === 0) {
    note(
      "the empty party still exists and a new join can succeed until empty_party_ttl_ms expires (120 s default)",
    );
  } else if (preview.status === 404) {
    note("the empty party was dropped at once, so the code is no longer joinable");
  }

  for (const socket of sockets) socket.close();
  console.log("PASS live check: the hub is working");
  process.exit(0);
}

main().catch((error) => {
  fail("check", error instanceof Error ? error.message : String(error));
});
