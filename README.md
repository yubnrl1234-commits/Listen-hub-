# listen-hub

A relay server for temporary rooms. Each room carries chat and shared playback
state. Nothing is stored.

Status: engine, Node adapter and a protocol test runner. Early development.

## Layout

- `src/engine` — room logic as pure code, with no platform APIs
- `src/adapters/node` — Node HTTP and WebSocket server for self-hosting
- `src/adapters/cloudflare` — Cloudflare Workers adapter on Durable Objects
- `src/adapters/shared` — settings and route parsing used by both adapters
- `docs/PROTOCOL.md` — room protocol
- `docs/protocol-vectors` — protocol scenarios and their expected frames
- `test` — unit tests and the vector runner

## Self-hosting

The Node adapter runs the hub with `npm start`. It needs Node.js 18 or newer.
See [src/adapters/node/README.md](src/adapters/node/README.md) for the run
steps, the environment-variable table, proxy notes and a Termux note.

The Cloudflare Workers adapter runs the same engine in Durable Objects and can
be deployed from Git in the dashboard. See
[src/adapters/cloudflare/README.md](src/adapters/cloudflare/README.md).

```sh
npm ci
npm run build
npm start
```

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
```
