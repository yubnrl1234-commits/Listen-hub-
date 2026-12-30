# Cloudflare adapter

This deploys the hub as a Cloudflare Worker. Each party runs in its own
Durable Object, and each client IP gets one small object for the creation
limit. The Worker has no room logic: it forwards requests and frames to the
engine, exactly like the Node adapter.

You can deploy it from a phone, from a browser, without a terminal.

## Free plan

- Both object classes are SQLite-backed (`new_sqlite_classes` in
  `wrangler.toml`), which the free plan supports.
- The free plan counts requests per day and bills WebSocket messages at a
  ratio of about 20 messages to one request. Check the current numbers on
  Cloudflare's limits page: <https://developers.cloudflare.com/workers/platform/limits/>.
- A connected party wakes its object for the heartbeat, so it is not free of
  charges while a room is open. Read "How often a party wakes" below.

## Deploy from Git

1. Open the Cloudflare dashboard and go to **Workers & Pages**.
2. Choose **Create application**, then **From Git repository**.
3. Pick this repository and the branch you want to run (`main`).
4. Build command: leave it **empty**.
5. Deploy command: `npx wrangler deploy`.
6. Save and deploy. The first deploy runs the `v1` migration and creates the
   two Durable Object classes.

Wrangler reads `wrangler.toml` from the repository, so no other setting is
needed.

## Change settings

All settings are variables. In the dashboard open the Worker, then
**Settings**, then **Variables and secrets**, and add a variable. The names are
the same as the Node adapter: `JAM_MAX_MEMBERS`, `JAM_STATE_HEARTBEAT_MS`,
`JAM_ALLOWED_ORIGINS`, `JAM_CHAT_ENABLED`, `JAM_CHAT_E2EE_ENABLED`,
`JAM_CHAT_PLAINTEXT_ALLOWED`, `JAM_CHAT_E2EE_MAX_BYTES` and the rest. The Node
adapter README has the full table with defaults.

A new value applies to a new object instance. A value that does not parse logs
a warning and the default is used, so a bad variable cannot stop the Worker.

You can also set the variables in `[vars]` in `wrangler.toml`; the file has
them listed in comments.

The client IP for the creation limit comes only from the `CF-Connecting-IP`
header, which Cloudflare sets. `TRUST_PROXY` and `X-Forwarded-For` are not used
here.

## Check that it works

Open the Worker address with `/healthz` added:

```
https://<your-worker>.workers.dev/healthz
```

You should see `{"ok":true,"serverMs":...}`. Then create a party:

```sh
curl -i -X POST https://<your-worker>.workers.dev/api/parties \
  -H 'Content-Type: application/json' \
  -d '{"userId":"u_demo","deviceId":"d_demo","displayName":"Demo"}'
```

A `201` with a `code`, a `token` and the party snapshot means it works. Keep the
token: the WebSocket handshake needs it.

`GET /`, `GET /api/time`, `GET /invite/{code}` and every unknown path answer
`404` on this adapter. The Node adapter serves `/` and `/api/time`; these two
need service-wide counts and one clock, and Durable Objects do not share them.

## Encrypted chat

The worker relays end-to-end encrypted chat like the Node adapter. The room key
stays on the clients; the hub sees only a nonce and opaque ciphertext. The three
settings are `JAM_CHAT_E2EE_ENABLED` (`true`), `JAM_CHAT_PLAINTEXT_ALLOWED`
(`true`) and `JAM_CHAT_E2EE_MAX_BYTES` (`1280`). See
[docs/PROTOCOL.md](../../../docs/PROTOCOL.md) §13 for the frame.

## Backpressure and errors

Cloudflare manages backpressure for WebSocket writes in the platform. This
adapter does not read `bufferedAmount` and does not drop or close slow readers
itself. Every per-connection send and close is wrapped in try and catch, so a
failing socket never stops the effects for the other connections. The Node
adapter has its own slow-reader protection with `WS_MAX_BUFFERED_BYTES`.

## Capacity and reserve

The worker reads `JAM_MAX_CONNECTIONS`, `JAM_SOFT_RATIO` and `JAM_HARD_RATIO`
like the Node adapter, but they act per party, not for the whole service: one
Durable Object holds one party and cannot see the others.

`/healthz` therefore keeps its old body, `{"ok":true,"serverMs":...}`, with no
`load` field. A service-wide `ratio` needs counts that Durable Objects do not
share. The Node adapter reports the load; see its README for the settings and
their meaning.

## Location hint

When a party is created, the Worker asks Cloudflare for a location hint that
follows the creator's continent: `NA` to `enam`, `SA` to `sam`, `EU` to `weur`,
`AS` to `apac`, `OC` to `oc`, `AF` to `afr`. With no known continent it sends
no hint. A hint is only advice: Cloudflare may place the object elsewhere, and
it is used only at creation. Every later request goes to the object's real
location.

## How often a party wakes

A party with at least one connected socket wakes its object every
`JAM_STATE_HEARTBEAT_MS`, which is 5000 ms by default. That is the heartbeat
`state` frame the protocol requires, so the object wakes about 12 times a
minute per open room.

This heartbeat prevents hibernation: the alarm brings the object back, so a
room with a connected member does not stay asleep. A party with no socket wakes
only for the empty-party TTL sweep and then frees its storage. The WebSocket
Hibernation API still saves memory and keeps sockets open between frames; it
does not skip the heartbeat wakes.

## Run it locally

```sh
npm ci
npm run dev:cf
```

Then in another terminal:

```sh
node scripts/cf-smoke.mjs
```

Set `CF_SMOKE_URL` if the dev server uses another address.
