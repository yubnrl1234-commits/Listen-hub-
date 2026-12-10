# listen-hub

A relay server for temporary rooms. Each room carries chat and shared playback
state. Nothing is stored.

Status: early development

## Planned layout

- `src/engine` — room logic as pure code, with no platform APIs
- `src/adapters/node` — Node WebSocket server for self-hosting
- `src/adapters/cloudflare` — Cloudflare Durable Object adapter
- `docs/PROTOCOL.md` — room protocol

## Development

```sh
npm install
npm test
npm run typecheck
```
