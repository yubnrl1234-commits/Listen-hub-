# Server registry

A signed list of hubs that an app can fetch and add to its server list. The
registry proves that a list came from the maintainer. It does not prove that a
listed server is trustworthy.

The published file is `servers.signed.json`. Clients fetch it from the direct
URL below. The same file is also an asset of the GitHub pre-release
`registry-latest`. The source is [../registry/servers.json](../registry/servers.json).
The public keys are in [../registry/public-keys.json](../registry/public-keys.json).

## Where clients fetch the list

```
https://raw.githubusercontent.com/<owner>/<repo>/registry-data/servers.signed.json
```

For this repository that is
`https://raw.githubusercontent.com/yubnrl1234-commits/Listen-hub-/registry-data/servers.signed.json`.

The file is served directly, with no redirect. The downloader of an app refuses
redirects, and the asset link of a GitHub release redirects, so clients use this
URL. The `registry` workflow writes the file to the orphan branch `registry-data`
after each signing. That branch holds only `servers.signed.json` and a short
`README.md`; do not edit it by hand.

The workflow signs only on a push to `main` that touches `registry/`, on the
weekly schedule, and on a manual run (`workflow_dispatch`). It never signs on a
pull request, so a pull request run always skips the `sign and publish` job.
Each run page states the event, the ref and whether the signing secret is set.
To sign by hand, open Actions, pick the `registry` workflow, and choose
"Run workflow" on the `main` branch.

Raw content can be cached for a few minutes. A fetch just after a publish may
still return the previous list, with an older `seq`. The workflow tries the URL
up to 5 times, 15 seconds apart, and verifies what it gets; a failure there is a
warning only.

## Envelope

```json
{
  "keyId": "<string>",
  "payload": "<base64url of the UTF-8 JSON payload bytes>",
  "sig": "<base64url DER ECDSA signature>"
}
```

- The signature is ECDSA on curve P-256 with SHA-256. It is DER-encoded and is
  computed over the exact decoded payload bytes. There is no canonicalisation:
  the bytes that are signed are the bytes that are sent.
- A public key is a SubjectPublicKeyInfo in DER, standard base64. A private key is
  PKCS8 in DER, standard base64.
- `base64url` means the url-safe alphabet with no padding.

## Payload

```json
{
  "v": 1,
  "seq": 1796083200,
  "issuedAtMs": 1796083200000,
  "expiresAtMs": 1798675200000,
  "servers": []
}
```

- `seq` is the Unix time in seconds at signing. It only goes up.
- `issuedAtMs` and `expiresAtMs` are Unix time in milliseconds.
- Clients ignore unknown fields, in the envelope, in the payload and in an entry.

Each server entry:

| Field | Rule |
|---|---|
| `id` | `[a-z0-9-]{3,32}` |
| `label` | 1 to 40 characters |
| `address` | an `https` URL that follows the address rules below |
| `region` | 1 to 24 characters of free text, such as `global`, `in`, `eu` |
| `tier` | `official` or `community` |
| `status` | `active` or `inactive` |
| `operator` | a handle, `[A-Za-z0-9-]{1,39}` |

## Address rules

- `https` only.
- A DNS host name. No IP literal, no `localhost`, and no name that ends in
  `.local`, `.internal`, `.lan` or `.home.arpa`.
- No username and no password, no query, no fragment.
- A port is allowed. A path is allowed.
- No trailing slash after normalisation. The host is lower-case.
  `https://Hub.Example.TEST:443/` normalises to `https://hub.example.test`.

## Rules of the list

- Every `id` is unique.
- Every normalised `address` is unique.
- At most 2 active `community` servers per `operator`. `official` servers have
  no per-operator limit.
- At most 200 servers.
- A published file is under 256 KB.

## Client verification

A client keeps a list of trusted public keys, each with a `keyId`. It runs these
steps in this order and stops at the first failure:

1. Refuse a file of 256 KB or more.
2. Parse the envelope as JSON. `keyId`, `payload` and `sig` must be non-empty
   strings.
3. Select the trusted key with that `keyId`. An unknown `keyId` fails, even with
   a valid signature from another key.
4. Decode `payload` and `sig` as unpadded base64url.
5. Verify the ECDSA P-256 SHA-256 DER signature over the decoded payload bytes
   with that public key.
6. Parse the payload as JSON.
7. Require `v == 1`.
8. Require `now < expiresAtMs`. A cached list may still be used for up to 14
   days past expiry, flagged stale. Past that, it fails.
9. Require `issuedAtMs <= now + 24 hours`.
10. Require `seq >=` the highest seq this client already accepted. A lower seq
    fails, so an old list cannot be replayed.
11. Validate every entry with the rules above. Skip an invalid entry with its
    reason and accept the rest.
12. Ignore unknown fields everywhere.
13. Never follow an HTTP redirect. A redirect ends the fetch.

`seq`, the accepted server count and the skipped entries with their reasons are
the result a client shows or logs.

## Key rotation

The client carries a list of trusted keys. To change the signing key the
maintainer adds the new public key to the apps first, waits for a release, then
signs with the new key, and only then removes the old key. A build with only the
old key fails closed on a list signed with the new one, so the order matters.

## Key pair check and repair

The `sign and publish` job derives the public key from the secret
`REGISTRY_SIGNING_KEY` with `scripts/registry-pubkey.mjs` and compares it with
`registry/public-keys.json` before it signs anything. The public key is not
secret. Only the private key is secret, and the job never prints it.

The step runs the shell script `scripts/registry-keycheck.sh`. It calls
`scripts/registry-pubkey.mjs --compare` with errexit off, so a non-zero exit
from the compare script does not stop the step before the summary and the step
outputs are written.

The job summary shows one result line:

- `MATCH`: the secret and `registry/public-keys.json` hold the same key pair.
  The step exits 0 and signing continues.
- `MISMATCH`: they are different keys. The summary shows both fingerprints.
- `MISSING`: `registry/public-keys.json` has no entry for the key id.

For `MISMATCH` and `MISSING`, the script always writes the summary and the step
outputs (`result`, `key_id`, `fingerprint`) first. Then:

- With `fix_public_key` not set to true, it exits 1 with an error that names the
  case (`MISMATCH` or `MISSING`) and says how to repair it. Nothing is signed or
  published.
- With `fix_public_key` set to true, it exits 0 so the repair step can run. The
  job then stops after the repair without signing or publishing.
- `NOTSET`: `REGISTRY_SIGNING_KEY` is empty. The step exits 0 with a notice and
  signing is skipped.
- A secret that is not a valid private key, or a `registry/public-keys.json`
  that cannot be read as JSON: the script prints the compare output, an error
  with the specific reason, and exits 1.

The summary also shows the snippet of the key derived from the secret in a code
block. The fingerprint is the first 12 hex characters of the SHA-256 of the
public key DER.

To fix a `MISMATCH` or `MISSING`, open Actions, pick the `registry` workflow on
`main`, choose "Run workflow", and set `fix_public_key` to true. The job then:

1. Rewrites `registry/public-keys.json`: it sets the entry for the key id to the
   key derived from the secret and keeps other keys.
2. Commits it as `github-actions[bot]` to the branch `registry-key-fix`, reset
   from `main`, with the message
   `Set public key for signing key <keyId> (fingerprint <fp>)`.
3. Prints the compare link
   `https://github.com/<owner>/<repo>/compare/main...registry-key-fix?expand=1`
   in the job summary and stops without signing or publishing.

Open the pull request from that link and merge it. After the merge, run the
workflow again, or wait for the next push or weekly run. With `fix_public_key`
set to true on a `MATCH`, the step exits 0 with `result=MATCH` and the workflow
signs as usual.
A workflow run on a pull request never signs, never repairs and never pushes.

If the key pair is `MATCH` but `registry-verify.mjs` still fails, the file was
signed with the matching key but did not verify. That points to a corrupted file
or a changed signing script.

## Trust tiers

- `official`: run by the maintainer.
- `community`: run by a volunteer.

`inactive` entries are listed and shown, but a client must not use them for a new
room.

## Threats

- A community operator sees room membership, message timing and size, and the
  playback state. It does not see the text of an encrypted chat message.
- The signature proves that the maintainer published the list. It says nothing
  about the honesty of a listed operator, who can log what a server can see.
- An operator can stop a server at any time. The list is a hint, not a promise.
- The private signing key lives only in the GitHub secret `REGISTRY_SIGNING_KEY`.
  It is never committed and never shared.

## How to join

1. Fork the repository and add one entry to `registry/servers.json`.
2. Open a pull request.
3. CI validates the rules and probes the new or changed active server at
   `/healthz`.
4. The maintainer reviews the entry and merges it.
5. On `main` the list is signed again and published as `registry-latest`.

See [../registry/README.md](../registry/README.md) for the steps and the CI
checks, and [DONATE_A_SERVER.md](DONATE_A_SERVER.md) for a phone-first guide.

## Tools

| Script | Job |
|---|---|
| `scripts/registry-keygen.mjs` | makes a P-256 key pair and prints it; writes nothing |
| `scripts/registry-pubkey.mjs` | derives the public key from `REGISTRY_SIGNING_KEY`, prints its fingerprint, and compares or repairs `public-keys.json` |
| `scripts/registry-keycheck.sh` | the workflow key check: writes the summary and step outputs, and sets the exit code and error message |
| `scripts/registry-validate.mjs` | checks every rule, and probes changed servers with `--probe` |
| `scripts/registry-sign.mjs` | signs `registry/servers.json` into `registry/dist/servers.signed.json` |
| `scripts/registry-verify.mjs` | the client verification, on one file |

The shared code is in `scripts/lib/registry.mjs`.

```sh
node scripts/registry-validate.mjs --probe --base origin/main
REGISTRY_SIGNING_KEY=... node scripts/registry-sign.mjs
node scripts/registry-verify.mjs registry/dist/servers.signed.json registry/public-keys.json
```

`docs/registry-test-vector.json` holds a test-only key pair and one fixed set of
accept and reject cases, so a second client implementation can match this one.
