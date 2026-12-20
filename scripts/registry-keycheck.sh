#!/usr/bin/env bash
# Checks that REGISTRY_SIGNING_KEY and registry/public-keys.json hold one key
# pair. It writes the result, the public key snippet and the fingerprints to the
# job summary and the step outputs. It never prints, logs or writes the private
# key.
#
# Exit rules:
#   MATCH            exit 0
#   NOTSET           exit 0 with a notice
#   MISMATCH/MISSING write the summary and the outputs first; exit 0 when
#                    FIX_PUBLIC_KEY is "true" (so the repair step can run),
#                    otherwise exit 1 with an ::error:: that says how to repair
#   bad secret/file  print the script output, an ::error:: with the reason, exit 1
#
# It runs under "bash -e" in GitHub Actions, so the compare script is called
# with errexit off and the result line decides what happens next.

set -uo pipefail

KEYS_FILE="registry/public-keys.json"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
OUTPUT="${GITHUB_OUTPUT:-/dev/null}"
FIX_PUBLIC_KEY="${FIX_PUBLIC_KEY:-false}"

if [ -z "${REGISTRY_SIGNING_KEY:-}" ]; then
  echo "result=NOTSET" >> "${OUTPUT}"
  {
    echo "### Signing key pair check"
    echo ""
    echo "- Result: **NOTSET**"
    echo ""
    echo "REGISTRY_SIGNING_KEY is not set, so the key pair was not checked and the list was not signed."
  } >> "${SUMMARY}"
  echo "::notice title=Registry key check::REGISTRY_SIGNING_KEY is not set, so the list was not signed."
  exit 0
fi

set +e
OUT=$(node scripts/registry-pubkey.mjs --compare "${KEYS_FILE}" --json 2>&1)
STATUS=$?
set -e

RESULT_LINE=$(printf '%s\n' "${OUT}" | sed -n 's/^Result: //p' | head -n 1)
RESULT=$(printf '%s\n' "${RESULT_LINE}" | awk '{print $1}')
if [ -z "${RESULT}" ]; then
  printf '%s\n' "${OUT}"
  if grep -q '^ERROR keys-file:' <<< "${OUT}"; then
    echo "::error title=Registry key check::${KEYS_FILE} could not be read as JSON. Check that the file exists and holds a JSON object with a keys array."
  elif grep -q '^ERROR key-invalid:' <<< "${OUT}"; then
    echo "::error title=Registry key check::REGISTRY_SIGNING_KEY is set but is not a PKCS8 DER base64 private key. Replace the secret with the private key printed by scripts/registry-keygen.mjs."
  else
    echo "::error title=Registry key check::the compare script failed with exit code ${STATUS} before it printed a result."
  fi
  exit 1
fi

KEY_ID=$(printf '%s\n' "${OUT}" | sed -n 's/^Key id: //p' | head -n 1)
FP=$(printf '%s\n' "${OUT}" | sed -n 's/^Fingerprint: //p' | head -n 1)
SNIPPET=$(printf '%s\n' "${OUT}" | sed -n '/^{"keyId":/p' | head -n 1)
REGISTRY_FP=$(printf '%s\n' "${RESULT_LINE}" | sed -n 's|.*registry/public-keys\.json ||p')

{
  echo "### Signing key pair check"
  echo ""
  echo "- Result: **${RESULT}**"
  echo "- Key id: \`${KEY_ID}\`"
  echo "- Fingerprint of the key derived from the secret: \`${FP}\`"
  if [ "${RESULT}" = "MISMATCH" ]; then
    echo "- Fingerprint in ${KEYS_FILE}: \`${REGISTRY_FP}\`"
  fi
  echo ""
  echo "Public key derived from the signing secret:"
  echo ""
  echo '```json'
  echo "${SNIPPET}"
  echo '```'
  if [ "${RESULT}" = "MISMATCH" ] || [ "${RESULT}" = "MISSING" ]; then
    echo ""
    echo "The signing secret and ${KEYS_FILE} are different keys. Run this workflow by hand with fix_public_key set to true to write the matching public key to the registry-key-fix branch, then merge that pull request."
  fi
} >> "${SUMMARY}"

{
  echo "result=${RESULT}"
  echo "key_id=${KEY_ID}"
  echo "fingerprint=${FP}"
} >> "${OUTPUT}"

printf '%s\n' "${OUT}" | grep -v '^Result: ' || true
echo "Key comparison: ${RESULT_LINE}"

case "${RESULT}" in
  MATCH)
    exit 0
    ;;
  MISMATCH | MISSING)
    if [ "${FIX_PUBLIC_KEY}" = "true" ]; then
      exit 0
    fi
    if [ "${RESULT}" = "MISMATCH" ]; then
      echo "::error title=Registry key check::MISMATCH: the signing secret and ${KEYS_FILE} are different keys. Nothing was signed or published. To repair it, run the workflow with fix_public_key set to true to make the registry-key-fix branch, then merge the pull request."
    else
      echo "::error title=Registry key check::MISSING: ${KEYS_FILE} has no entry for key id ${KEY_ID}. Nothing was signed or published. To repair it, run the workflow with fix_public_key set to true to add the public key on the registry-key-fix branch, then merge the pull request."
    fi
    exit 1
    ;;
  *)
    echo "::error title=Registry key check::unknown key check result: ${RESULT}."
    exit 1
    ;;
esac
