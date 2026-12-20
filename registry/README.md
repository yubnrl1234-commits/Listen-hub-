# registry

The source list and the tools of the signed server registry. The format, the
rules and the client verification are in [../docs/REGISTRY.md](../docs/REGISTRY.md).

```
registry/
  servers.json        the source list; a pull request adds one entry here
  servers.example.json  example only: the list plus two placeholder official entries
  public-keys.json    the public signing keys that apps trust
  dist/               the signed output, written by the tools, not committed
```

`servers.example.json` is not read, validated or signed. It holds the current
list plus two placeholder official entries (`cloudflare-b` and `render-eu`).
Their addresses (`https://REPLACE-ME-CF-B` and `https://REPLACE-ME-RENDER`)
must be replaced with the real addresses. To add one, copy the entry into
`servers.json` with the real address.

New here? [../docs/DONATE_A_SERVER.md](../docs/DONATE_A_SERVER.md) is a
phone-first guide to donating a server.
## Add a server

1. Fork the repository.
2. Add exactly one entry to the `servers` array of `servers.json`:

   ```json
   {
     "id": "mumbai-community-1",
     "label": "Mumbai community hub",
     "address": "https://hub.example.net",
     "region": "in",
     "tier": "community",
     "status": "active",
     "operator": "your-github-handle"
   }
   ```

3. Pick an `id` that no other entry uses. Use lower-case letters, digits and `-`,
   from 3 to 32 characters.
4. Put your own host in `address`. It must be `https`, use a DNS name, and carry
   no username, query or fragment. A port and a path are allowed.
5. Set `operator` to your handle. One operator may have at most 2 active
   community servers. Official servers have no per-operator limit.
6. Run the check yourself:

   ```sh
   node scripts/registry-validate.mjs --probe --base origin/main
   ```

7. Open a pull request. Say which server you run and where it is.

## What CI checks

- Every rule of [../docs/REGISTRY.md](../docs/REGISTRY.md): fields, formats,
  address rules, unique `id`, unique normalised address, at most 2 active
  community servers per operator (official servers do not count), at most 200
  servers.
- With `--probe`, each new or changed active entry must answer
  `GET <address>/healthz` within 5 seconds with a JSON body that holds
  `"ok": true`. Redirects are not followed. At most 10 entries are probed in one
  run and the rest are reported as skipped.
- CI uses no secrets on a pull request.

## Remove or change a server

Open a pull request that deletes the entry, or that sets `"status": "inactive"`.
An inactive entry stays in the list and is shown to users, but clients do not use
it for a new room. To change an address, edit the entry; the next pull request
probes it again.

## Signing (maintainer only)

1. Make a key pair once, on a trusted machine:

   ```sh
   node scripts/registry-keygen.mjs
   ```

   The script prints a key id, the public key and the private key. It writes no
   file. The test vector in `docs/registry-test-vector.json` is a public test key
   and must never be used here.

2. Save only the private key as the repository secret `REGISTRY_SIGNING_KEY`
   (Settings, Secrets and variables, Actions). Optionally set the repository
   variable `REGISTRY_KEY_ID`; the default is `k1`. Never share the private key:
   do not commit it and do not paste it into a pull request, an issue or a chat.

3. Run the `registry` workflow once by hand on `main` with `fix_public_key`
   set to true. The workflow derives the public key from the secret and writes
   the matching entry to `registry/public-keys.json` on the branch
   `registry-key-fix`:

   ```json
   { "keys": [{ "keyId": "k1", "publicKey": "<SPKI DER base64>" }] }
   ```

   Open the pull request from the compare link in the job summary and merge it.
   The public key is not secret; only the private key is.

4. After that, the `registry` workflow signs on every push to `main` that
   touches `registry/`, every Monday at 03:00 UTC, and on a manual run. It
   validates, signs, verifies its own output against `public-keys.json`, and
   replaces the asset `servers.signed.json` in the pre-release `registry-latest`.
   It also publishes the same file to the orphan branch `registry-data`, so
   clients can fetch it at a direct URL that does not redirect:
   `https://raw.githubusercontent.com/<owner>/<repo>/registry-data/servers.signed.json`.
   It never runs on a pull request, so a pull request run skips the
   `sign and publish` job. To sign by hand, choose "Run workflow" on `main`.
   See [../docs/REGISTRY.md](../docs/REGISTRY.md), section "Where clients fetch
   the list".

5. Never commit the private key and never paste it into a pull request, an issue
   or a chat.

The signed file is `registry/dist/servers.signed.json`. The folder is not
committed; the published copy is the release asset.

## Key pair check and repair

Before signing, the workflow runs `scripts/registry-keycheck.sh`, which calls
`scripts/registry-pubkey.mjs --compare` against `registry/public-keys.json`
with the secret `REGISTRY_SIGNING_KEY`. It never prints the private key. The
job summary shows:

- `MATCH`: the secret and `public-keys.json` hold the same key pair. The step
  exits 0 and signing continues.
- `MISMATCH`: they are different keys. The summary shows both fingerprints.
- `MISSING`: `public-keys.json` has no entry for the key id.

For `MISMATCH` and `MISSING`, the script always writes the summary and the step
outputs (`result`, `key_id`, `fingerprint`) first. Then it exits 1 with an error
that names the case and says how to repair it, unless `fix_public_key` is true,
in which case it exits 0 so the repair step can run. Nothing is signed or
published in either case. An empty secret exits 0 with a notice and skips
signing. A secret that is not a valid private key, or a keys file that cannot
be read as JSON, exits 1 with the specific reason.

The summary also shows the snippet of the derived key in a code block. To fix
`MISMATCH` or `MISSING`, run the workflow by hand with `fix_public_key` set to
true. It rewrites `registry/public-keys.json` on the branch `registry-key-fix`
(reset from `main`), commits as `github-actions[bot]` with the message
`Set public key for signing key <keyId> (fingerprint <fp>)`, prints the compare
link `https://github.com/<owner>/<repo>/compare/main...registry-key-fix?expand=1`
in the summary, and stops without signing or publishing. Open the pull request
from that link and merge it, then run the workflow again. The public key is not
secret; never share the private key.

The same check runs by hand:

```sh
REGISTRY_SIGNING_KEY=... node scripts/registry-pubkey.mjs --compare registry/public-keys.json --json
```

Exit code 0 means `MATCH` only. `--json` prints the snippet
`{"keyId":"k1","publicKey":"..."}`. If the pair is `MATCH` and
`registry-verify.mjs` still fails, the file was signed with the matching key but
failed verification, which points to a corrupted file or a changed signing
script.

## Rotate the key

1. Add the new public key to `public-keys.json` and release an app build that
   trusts both keys.
2. Change the secret to the new private key and set `REGISTRY_KEY_ID`.
3. Sign again.
4. Remove the old public key in a later change, after the app build is in use.

## Check a published file

```sh
node scripts/registry-verify.mjs registry/dist/servers.signed.json registry/public-keys.json
```

The command prints `OK seq <n>, <count> servers, <skipped> skipped`, or the exact
failure. Use `--now <ms>` and `--min-seq <n>` to test a clock and a rollback.
