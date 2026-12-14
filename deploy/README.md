# Run your own hub

This kit puts the Node hub on one server, in two containers: the hub and Caddy.
Caddy gets and renews the HTTPS certificate, so the hub is never open without
TLS. The hub container has a read-only file system and runs as the unprivileged
`node` user.

You can do all of this from a phone. It takes about 15 minutes.

## 1. Choose a host

Any server with Ubuntu 22.04 or newer, or Debian 12 or newer, works. One vCPU
and 1 GB of RAM is enough for a small hub. The image is built for `x86_64` and
`aarch64`.

Free tiers change. Check the provider's own page before you sign up.

| Host | What to know |
|---|---|
| Oracle Cloud Always Free | Pick a home region near your users. Open ingress on TCP 80 and 443 in the subnet's security list; the server cannot do that for you. The Arm and AMD shapes both work, because the image has both architectures. |
| Google Cloud e2-micro | US regions only, and a small monthly outbound data allowance. Add a firewall rule for `tcp:80,443`. |
| Any other VPS | The usual Ubuntu or Debian image is enough. Open 80 and 443 in the provider's firewall panel. |

## 2. Point a domain at it

Add an A record for the name you want, for example `hub.example.com`, with the
server's public address. A free subdomain service works fine.

Do not put a proxying provider (a Cloudflare "orange cloud", for example) in
front of the name. Caddy must answer the certificate challenge directly. A
DNS-only record is right.

## 3. Install

Get the files from the newest tagged release, check them, then run the
installer. Replace `vX.Y.Z` with the tag you downloaded.

```sh
curl -fsSLO https://github.com/yubnrl1234-commits/Listen-hub-/releases/download/vX.Y.Z/SHA256SUMS
curl -fsSLO https://github.com/yubnrl1234-commits/Listen-hub-/releases/download/vX.Y.Z/install.sh
sha256sum -c SHA256SUMS --ignore-missing
less install.sh          # read it before you run it
chmod +x install.sh
sudo ./install.sh --domain hub.example.com
```

The installer asks for a label (the name in the app) and, if you want, a region
and your operator handle. It then prints one preflight list and stops if
anything fails, with the fix for each problem:

```
PASS operating system is Ubuntu 24.04
PASS RAM is 1024 MB
WARN Oracle Cloud: allow ingress on TCP 80 and 443 in the subnet's security list; the operating system cannot do that
```

After that it installs Docker, opens the local firewall, writes
`/opt/listen-hub/.env`, starts the stack, waits for the hub, runs the end-to-end
self-test, and waits up to two minutes for the certificate. The last screen
looks like this:

```
Report
PASS container health
PASS self-test
PASS HTTPS: https://hub.example.com/healthz answers

Registry entry for the network. Send it as a pull request: ...
{
  "id": "hub-example-com",
  "label": "hub.example.com",
  "address": "https://hub.example.com",
  "region": "global",
  "tier": "community",
  "status": "active",
  "operator": "your-handle"
}
```

If anything fails, the installer prints what it already changed and how to undo
it. `--dry-run` prints every action and changes nothing. `--skip-dns` lets you
install before DNS is ready. `--yes` takes the defaults without prompts.

## 4. Everyday commands

```sh
listen-hub status      # containers, version, /healthz output, last 5 log lines
listen-hub logs -f     # follow the logs
listen-hub update      # newest image, health check, automatic rollback
listen-hub rollback    # back to the version before the last update
listen-hub selftest    # end-to-end check against the running hub
listen-hub config      # edit .env in $EDITOR or nano, then restart
listen-hub info        # the registry entry again
```

`update` records the old version, pulls the new one, waits 60 seconds for
health, and runs the self-test. If either fails, it puts the old version back
and tells you what happened. `--version X` picks a version yourself.

## 5. Settings

`/opt/listen-hub/.env` holds every setting. Each one has a comment. The names and
defaults come from [the Node adapter README](../src/adapters/node/README.md).

| Key | Default here | Meaning |
|---|---|---|
| `DOMAIN` | none | public name; Caddy gets the certificate for it |
| `HUB_IMAGE` | release image | container image |
| `HUB_VERSION` | release tag | image tag; `listen-hub update` changes it |
| `HUB_MEM_LIMIT` | `768m` | memory cap for the hub container |
| `JAM_CHAT_ENABLED` | `on` | room chat on or off |
| `JAM_CHAT_E2EE_ENABLED` | `on` | relay end-to-end encrypted chat frames |
| `JAM_CHAT_PLAINTEXT_ALLOWED` | `on` | allow the plaintext chat frame too |
| `JAM_CHAT_MAX_LENGTH` | `300` | longest message, in Unicode code points |
| `JAM_CHAT_RATE_COUNT` | `5` | messages one member may send per window |
| `JAM_CHAT_RATE_WINDOW_MS` | `7000` | length of the chat rate window |
| `JAM_MAX_CONNECTIONS` | 500 / 2000 / 5000 | service-wide member records |
| `JAM_MAX_PARTIES` | 100 / 400 / 1000 | service-wide party count |
| `JAM_SOFT_RATIO` | `0.75` | a create is refused at this share of a limit |

`TRUST_PROXY=1` is set by the compose file, not by `.env`. Caddy is the only
path to the hub, so the hub must read the client address from the proxy header.

### About the capacity numbers

The installer picks the numbers from RAM: under 1 GB gets 500 connections and
100 parties, 1 to 2 GB gets 2000 and 400, and more gets 5000 and 1000. **These
are starting values, not measured ones.** No load test has been run. Watch
`/healthz` (`load.ratio`) after a few busy evenings and raise or lower them.

## 6. Register with the network

The installer prints a JSON entry. Send it as a pull request to
[registry/README.md](../registry/README.md). Your server then appears in the
signed list that apps read. A maintainer checks the address answers and signs
the list. `listen-hub info` prints the entry again.

## 7. Security

- The hub stores no chat and never touches audio. It relays frames and drops
  them. A room lives in memory only.
- The hub container runs as `node`, with a read-only file system, all
  capabilities dropped, `no-new-privileges` and a process limit.
- The hub image has no published ports. Only Caddy can reach it.
- Chat can be end-to-end encrypted. Then the hub checks the encoding and the
  size and relays the bytes; it holds no key and sees no text. Operators can
  still see room membership, timing and playback state.
- Keep the server patched: `sudo apt-get update && sudo apt-get upgrade`, and
  turn on unattended upgrades.

### The client address behind Caddy

`TRUST_PROXY=1` and the adapter's rule (use the first `X-Forwarded-For` entry)
fit Caddy: Caddy 2.5 and newer ignore an incoming `X-Forwarded-For` from an
untrusted peer and set the header to the address of the connection. Tested with
Caddy 2.10.2 and the Node adapter: a forged `X-Forwarded-For` arrived at the hub
as the real client address, and four create requests with four different forged
values were counted as one client (201, 201, 429, 429 by the per-IP creation
limit). Do not set Caddy's `trusted_proxies` unless you put another proxy in
front, and then the first entry stops being the client.

## 8. Troubleshooting

| What you see | What to do |
|---|---|
| `curl https://your-name/healthz` times out | Ports 80 and 443 are blocked. Open them in the provider's firewall (security list, security group, firewall rule). The installer cannot do that. |
| The HTTPS check warns "no answer after 120 s" | DNS is not on this server yet: check your A record, wait, then `listen-hub status`. Or the certificate is still being issued; `docker compose -f /opt/listen-hub/docker-compose.yml logs caddy` shows the reason. |
| `certificate not issued` and a proxying provider is in front | Turn the proxy off (grey cloud) or use a DNS-only record. Caddy must answer the challenge itself. |
| The hub restarts or the process is killed | Out of memory. Raise `HUB_MEM_LIMIT` in `.env` (for example `1g`), then `listen-hub config`. |
| `image pull denied` or `denied` on pull | The container package must be public. The release workflow pushes it to `ghcr.io`; if it says denied, the package is still private. |
| The clock is wrong, so certificates and rooms behave oddly | Set the time zone and start `systemd-timesyncd`: `sudo timedatectl set-ntp true`. |
| "ports 80/tcp are already in use" | Another web server is running. Stop it: `sudo systemctl disable --now nginx` (or apache2), then run the installer again. |

## What was tested, and what was not

- **Tested in CI:** shellcheck on every script, a real build of the amd64 image,
  the compose stack started with `DOMAIN=localhost` (Caddy's internal
  certificate), `curl -k https://localhost/healthz`, the full end-to-end
  self-test through the proxy inside the container, and the installer run with
  `--dry-run` plus a check that nothing outside the temporary directory
  changed.
- **Tested while building this kit:** Caddy 2.10.2 in front of the Node adapter
  on one machine, the client-address result above, and the whole live check
  (WebSockets, chat, encrypted chat) through Caddy.
- **Only dry-run, never on a real cloud server:** the Docker install, the ufw
  and iptables changes, the swap file, the certificate issue for a public name,
  `listen-hub update` and `listen-hub rollback`. Run the installer with
  `--dry-run` first and read the list.
