# Donate a server

A server that joins the network lets apps that use this network show it in their
server list. Users can then pick it. This guide is written for someone with a
phone. You do not need a computer or a terminal for the steps below.

## What donating means

You run a hub and you agree that it appears in the signed list. Users connect
their devices to your hub. Each room is a group of listeners who share chat and
playback state.

## What the server does and does not do

- Listeners connect to it to share a room. **No audio passes through it.** Music
  and sound go from one device to another; the hub never carries them.
- The operator (you) can see: member display names, which rooms exist, when
  people are active, the playback state, and the IP addresses of the devices
  that connect.
- Chat is end-to-end encrypted when clients use encrypted chat. Then you cannot
  read it. If plain chat is allowed (it is allowed by default), you can read
  that chat.
- Nothing is stored on the hub. Rooms live in memory only and vanish when the
  server restarts.

## What you promise

- Keep a stable `https` address. It must not change without notice.
- Keep the server updated to a recent release.
- Keep a reasonable uptime.
- Do not log or modify chat or room content.
- Answer a message from the maintainers within a few days.

## What the maintainers may do

The maintainers may mark your server `inactive` or remove it from the list if
it is unreachable for a long time, out of date, or misbehaving.

## Choose your path

### A. Cloudflare Worker (free, no server to pay for)

You can deploy the hub from Git in a browser, from your phone. Steps are in
[../src/adapters/cloudflare/README.md](../src/adapters/cloudflare/README.md).
The free plan limits change, so check them on Cloudflare's limits page before
you start. A room that stays open wakes the Worker often, so a busy hub can hit
the free plan limits.

### B. Any Ubuntu or Debian server with the deploy kit

This puts the hub and its HTTPS certificate on one server. The steps are in
[../deploy/README.md](../deploy/README.md). You need a server with Ubuntu 22.04
or newer, or Debian 12 or newer, and a domain name. The installer is one
command and prints a check list at the end.

Free or cheap options, and what to watch:

| Host | What to know |
|---|---|
| Oracle Cloud Always Free | Pick a region near your users. You must open TCP ports 80 and 443 in the subnet's security list; the installer cannot do that. |
| Google Cloud e2-micro | US regions only, and a small monthly outbound data allowance. Add a firewall rule for tcp:80,443. |
| Any other paid server | An ordinary Ubuntu or Debian server works. Open ports 80 and 443 in the provider's firewall. |

### C. A phone or a computer at home

This is fine for private use with friends. It is **not** good for a donated
server: the device sleeps, the network drops, and the address can change.

## Check your server

1. Open your address with `/healthz` at the end, for example
   `https://hub.example.com/healthz`. You should see `{"ok":true,...}`.
2. Run the live check from a terminal:

   ```sh
   node scripts/live-check.mjs https://hub.example.com
   ```

   Each `PASS` line is one thing that works: health, room create, connect,
   join, chat, play control, empty chat error, ping time, leave, and that an old
   member token is refused. A `FAIL` line tells you what to fix. The guide is in
   the root `README.md` of the repository.
3. Set sensible capacity limits. The deploy kit picks starting numbers from your
   RAM. They are starting values, not measured ones. Watch `/healthz` and change
   `JAM_MAX_CONNECTIONS` and `JAM_MAX_PARTIES` in `.env` if you need to. See
   [../deploy/README.md](../deploy/README.md) section 5.

## Submit it

### Way 1: the issue form (no code needed)

Open the Issues tab of the repository and choose **Add a server**. Fill in the
form:

- **Server address**: your http**s** address, no trailing slash.
- **Label**: the name users see, 1 to 40 characters.
- **Region**: a short word, such as `global`, `eu` or `in`.
- **Operator handle**: your GitHub name.
- **Hub type**: how you run it.
- **Checks**: tick `/healthz` when it answered ok, and the live check when every
  step passed.
- **Commit or version** and **Contact**: optional.

Tick the three promises at the end and send the issue. A maintainer turns it
into the list entry for you.

### Way 2: a pull request with the web editor

1. Open the repository on GitHub in your phone browser and sign in.
2. Open `registry/servers.json` and press the pencil (edit) button.
3. Add one entry to the `servers` list. Copy this template and change the
   values:

   ```json
   {
     "id": "hub-example-com",
     "label": "hub.example.com",
     "address": "https://hub.example.com",
     "region": "global",
     "tier": "community",
     "status": "active",
     "operator": "your-github-name"
   }
   ```

4. Follow the rules:
   - `id`: lower-case letters, digits and `-`, 3 to 32 characters, not used by
     another entry.
   - `address`: `https` only, a DNS name, no IP address, no `localhost`, no
     username, no query, no fragment. No trailing slash.
   - `label`: 1 to 40 characters.
   - `region`: 1 to 24 characters.
   - `operator`: your handle, letters, digits and `-`.
   - `tier`: `community`. `status`: `active`.
5. Press **Propose changes**, then **Create pull request**. Say in the text
   which server you run and where it is.

## What happens next

1. Automatic checks run: the rules, and a test that your `/healthz` answers ok.
2. A maintainer reviews the entry.
3. The maintainer merges it. The list is then signed and published at the
   direct URL in [REGISTRY.md](REGISTRY.md).
4. Apps pick up the new list at their next start, usually within hours. The
   list refreshes at most once an hour.
5. Community servers are off by default in apps until a user turns them on.

## Change or remove your server

Open a pull request that edits or deletes your entry in `registry/servers.json`,
or open an issue with the **Add a server** form and say what must change. To
stop new users without removing the entry, set `"status": "inactive"`. The entry
stays in the list but apps do not use it for a new room.

## Security and abuse

To report a problem, use GitHub's private vulnerability reporting if it is
enabled on the repository. If it is not, open an issue marked sensitive and do
not put details in it; ask for a private channel.

Nothing is guaranteed: the list is a hint, not a promise. A server can stop at
any time. The signature proves the maintainers published the list; it does not
prove that an operator is honest.

## FAQ

- **Does it cost money?** Not always. A Cloudflare Worker has a free plan, and
  some hosts offer a free server. Check current limits on the provider's page.
- **How many servers may one person run?** Up to 2 active community servers per
  operator. Official servers have no per-operator limit. There is no limit on
  how many inactive community entries you keep.
- **Can I cheat the list?** No. Every entry is checked by CI, a maintainer
  reviews it, and the list is signed.
- **Can the operator read my chat?** Not encrypted chat. Plain chat is readable
  if the server allows it.
- **What if my server is behind a proxy?** A proxy that answers for your server
  is fine. The public address must be `https` and must answer `/healthz`
  without a redirect. A proxying service that hides the certificate from the
  hub (for the deploy kit) does not work; see the deploy guide.
- **What if my address changes?** Tell the maintainers with an issue or a pull
  request. An address that stops working can be marked inactive or removed.

## More reading

- [REGISTRY.md](REGISTRY.md): the list format, the rules and how clients check
  the signed list.
- [../registry/README.md](../registry/README.md): the steps for a pull request
  and what CI checks.
- [../deploy/README.md](../deploy/README.md): how to run the hub on one server.
- [../src/adapters/cloudflare/README.md](../src/adapters/cloudflare/README.md):
  how to run the hub as a Cloudflare Worker.
