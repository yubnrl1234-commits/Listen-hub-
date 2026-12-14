#!/usr/bin/env bash
# Install the listen-hub Node server on a fresh Ubuntu or Debian host, with
# Caddy in front for automatic HTTPS. Every step checks first, every step is
# safe to run again, and --dry-run changes nothing.
set -euo pipefail

# The release workflow rewrites these two lines.
DEFAULT_VERSION="latest"
DEFAULT_IMAGE="ghcr.io/example-owner/listen-hub"
REPO_URL="https://github.com/yubnrl1234-commits/Listen-hub-"

DOMAIN=""
DIR="/opt/listen-hub"
TAG="$DEFAULT_VERSION"
IMAGE="$DEFAULT_IMAGE"
LABEL=""
REGION=""
OPERATOR=""
YES=0
SKIP_DNS=0
DRY=0
FORCE=0
PASS_LINES=()
WARN_LINES=()
FAIL_LINES=()
DONE_STEPS=()
TMP_DIR=""

usage() {
  cat <<EOF
Install the listen-hub server on this machine.

Usage: install.sh [options]

  --domain NAME   public name of the hub, for example hub.example.com
  --dir PATH      install directory (default /opt/listen-hub)
  --version TAG   image version (default $DEFAULT_VERSION)
  --image NAME    container image (default $DEFAULT_IMAGE)
  --label TEXT    display name for the network registry (default: the domain)
  --region TEXT   region for the registry entry (default: none)
  --operator TEXT your operator handle for the registry entry (default: none)
  --yes           no prompts, use the defaults for anything not given
  --skip-dns      do not fail when DNS does not point here yet
  --dry-run       print every action and change nothing
  --force         continue on an operating system this script does not know
  --help          show this text

Needs root or sudo. After the install: listen-hub status, listen-hub logs -f,
listen-hub update.
EOF
}

say() { printf '%s\n' "$*"; }
fail() { printf 'FAIL %s\n' "$*" >&2; exit 1; }

# Run a command, or print it when --dry-run is set.
run() {
  if ((DRY)); then printf 'would run: %s\n' "$*"; return 0; fi
  "$@"
}

# Mark a change, so the error trap can tell the user what to undo.
changed() { DONE_STEPS+=("$*"); }

# Write a file from stdin, or print its path when --dry-run is set.
write_file() {
  if ((DRY)); then printf 'would write: %s\n' "$1"; cat >/dev/null; return 0; fi
  cat >"$1"
}

parse_args() {
  while (($# > 0)); do
    case $1 in
    --domain) DOMAIN=${2:-}; shift 2 ;;
    --dir) DIR=${2:-}; shift 2 ;;
    --version) TAG=${2:-}; shift 2 ;;
    --image) IMAGE=${2:-}; shift 2 ;;
    --label) LABEL=${2:-}; shift 2 ;;
    --region) REGION=${2:-}; shift 2 ;;
    --operator) OPERATOR=${2:-}; shift 2 ;;
    --yes) YES=1; shift ;;
    --skip-dns) SKIP_DNS=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --force) FORCE=1; shift ;;
    --help) usage; exit 0 ;;
    *) say "unknown option: $1"; usage; exit 1 ;;
    esac
  done
}

ask() {
  local answer=""
  if ((YES)); then printf '%s' "$2"; return 0; fi
  read -r -p "$1 [$2]: " answer || answer=""
  printf '%s' "${answer:-$2}"
}

ask_values() {
  [[ -n $DOMAIN ]] || DOMAIN=$(ask "Domain name for this hub" "")
  [[ -n $DOMAIN ]] || fail "a domain name is required: --domain hub.example.com"
  [[ -n $LABEL ]] || LABEL=$(ask "Label shown in the app" "$DOMAIN")
  [[ -n $REGION ]] || REGION=$(ask "Region (short text, can be empty)" "")
  [[ -n $OPERATOR ]] || OPERATOR=$(ask "Operator handle (letters, digits, dash)" "")
}

# Preflight checks. They only read, they collect every problem, and they print
# one list at the end. Each FAIL carries the exact fix.
pf_pass() { PASS_LINES+=("$*"); }
pf_warn() { WARN_LINES+=("$*"); }
pf_fail() { FAIL_LINES+=("$1|$2"); }
mem_mb() { awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo; }

check_root() {
  if [[ ${EUID:-0} -eq 0 ]]; then pf_pass "running as root"; return 0; fi
  pf_fail "not running as root" "run it again with sudo: sudo ./install.sh $*"
}

check_os() {
  local id="" version=""
  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    id=${ID:-}; version=${VERSION_ID:-}
  fi
  case $id in
  ubuntu)
    if [[ ${version%%.*} -ge 22 ]]; then pf_pass "operating system is Ubuntu $version"
    else pf_fail "Ubuntu $version is too old" "use Ubuntu 22.04 or newer, then run this script again"; fi ;;
  debian)
    if [[ ${version%%.*} -ge 12 ]]; then pf_pass "operating system is Debian $version"
    else pf_fail "Debian $version is too old" "use Debian 12 or newer, then run this script again"; fi ;;
  *)
    if ((FORCE)); then pf_warn "operating system is ${id:-unknown} ${version:-}; continuing because of --force"
    else pf_fail "operating system is ${id:-unknown}, not Ubuntu or Debian" \
      "use Ubuntu 22.04 or newer, or Debian 12 or newer, or add --force and check each step"; fi ;;
  esac
}

check_arch() {
  local arch
  arch=$(uname -m)
  if [[ $arch == x86_64 || $arch == aarch64 ]]; then pf_pass "architecture is $arch"
  else pf_fail "architecture is $arch" "use an x86_64 or aarch64 server; the image is published for those two"; fi
}

check_ram() {
  local mb
  mb=$(mem_mb)
  if ((mb < 512)); then pf_fail "only ${mb} MB of RAM" "use a server with at least 512 MB of memory"
  elif ((mb < 1024)); then pf_warn "only ${mb} MB of RAM; the hub gets a 1 GB swap file and low limits"
  else pf_pass "RAM is ${mb} MB"; fi
}

check_disk() {
  local avail
  avail=$(df -Pk /var 2>/dev/null | awk 'NR == 2 { print int($4 / 1024 / 1024) }')
  avail=${avail:-0}
  if ((avail < 2)); then pf_fail "only ${avail} GB free disk on /var" "free at least 2 GB, then run this script again"
  else pf_pass "free disk on /var is ${avail} GB"; fi
}

port_free() { ! ss -H -l"$1" "sport = :$2" 2>/dev/null | grep -q .; }

check_ports() {
  local port busy="" ours=0
  if docker compose version >/dev/null 2>&1 && [[ -f $DIR/docker-compose.yml ]] &&
    (cd "$DIR" && docker compose ps --status running 2>/dev/null | grep -q .); then ours=1; fi
  for port in 80 443; do port_free tcp "$port" || busy="$busy $port/tcp"; done
  port_free udp 443 || busy="$busy 443/udp"
  if [[ -z $busy ]]; then pf_pass "ports 80, 443 and 443/udp are free"
  elif ((ours)); then pf_warn "ports${busy} are held by this hub's own stack; the re-run will replace it"
  else pf_fail "ports${busy} are already in use" \
    "stop the other program (nginx, apache, another proxy): sudo ss -ltnp 'sport = :80'"; fi
}

public_ip() { curl -fsS --max-time 6 https://api.ipify.org 2>/dev/null || true; }

check_dns() {
  local ip resolved
  ip=$(public_ip)
  if [[ -z $ip ]]; then pf_warn "could not look up this server's public address; DNS was not checked"; return 0; fi
  pf_pass "public address of this server is $ip"
  resolved=$(getent ahosts "$DOMAIN" 2>/dev/null | awk '{ print $1 }' | sort -u | tr '\n' ' ' || true)
  if [[ -z $resolved ]]; then
    if ((SKIP_DNS)); then pf_warn "no DNS record for $DOMAIN yet; continuing because of --skip-dns"
    else pf_fail "no DNS record for $DOMAIN" \
      "add an A record for $DOMAIN that points to $ip, wait a few minutes, then run again"; fi
  elif [[ " $resolved " == *" $ip "* ]]; then
    pf_pass "DNS for $DOMAIN points to this server ($ip)"
  elif ((SKIP_DNS)); then
    pf_warn "DNS for $DOMAIN points to $resolved, not to $ip; continuing because of --skip-dns"
  elif [[ $resolved == 104.1[6-9].* || $resolved == 104.2[0-9].* || $resolved == 104.3[01].* ||
    $resolved == 172.6[4-9].* || $resolved == 172.7[01].* ]]; then
    pf_warn "DNS for $DOMAIN points to a Cloudflare proxy, not to $ip; turn the proxy off (grey cloud) or use a DNS-only record"
  else
    pf_fail "DNS for $DOMAIN points to $resolved, not to $ip" \
      "change the A record to $ip and wait a few minutes; if a proxy is in front, remove it or add --skip-dns"
  fi
}

check_network() {
  local pair url name
  for pair in "https://ghcr.io/v2/|the container registry" \
    "https://download.docker.com/linux/|Docker's package repository" \
    "https://acme-v02.api.letsencrypt.org/directory|the Let's Encrypt API"; do
    url=${pair%%|*}; name=${pair##*|}
    if [[ $(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "$url" 2>/dev/null) != 000 ]]; then
      pf_pass "outbound access to $name works"
    else pf_warn "no outbound access to $name; the install may fail until the firewall allows it"; fi
  done
}

check_provider() {
  local vendor product
  vendor=$(cat /sys/class/dmi/id/sys_vendor 2>/dev/null || true)
  product=$(cat /sys/class/dmi/id/product_name 2>/dev/null || true)
  case "$vendor $product" in
  *Oracle*) pf_warn "Oracle Cloud: allow ingress on TCP 80 and 443 in the subnet's security list; the operating system cannot do that" ;;
  *Google*) pf_warn "Google Cloud: add a firewall rule for tcp:80,443; the operating system cannot do that" ;;
  *Amazon* | *AWS*) pf_warn "AWS: allow inbound TCP 80 and 443 in the security group; the operating system cannot do that" ;;
  *Microsoft* | *Azure*) pf_warn "Azure: allow inbound TCP 80 and 443 in the network security group; the operating system cannot do that" ;;
  *) pf_pass "no cloud firewall reminder for this machine (vendor: ${vendor:-unknown})" ;;
  esac
}

preflight() {
  check_root "$@"; check_os; check_arch; check_ram; check_disk
  check_ports; check_dns; check_network; check_provider
  local line
  say ""; say "Preflight"
  for line in "${PASS_LINES[@]}"; do say "PASS $line"; done
  for line in "${WARN_LINES[@]}"; do say "WARN $line"; done
  for line in "${FAIL_LINES[@]}"; do
    say "FAIL ${line%%|*}"
    say "     fix: ${line##*|}"
  done
  say ""
  if ((${#FAIL_LINES[@]} > 0)); then
    if ((DRY)); then say "dry run: an install would stop here, because ${#FAIL_LINES[@]} checks failed."
    else say "Fix the problems above, then run this script again."; exit 1; fi
  fi
}

install_docker() {
  if docker compose version >/dev/null 2>&1; then say "Docker and the compose plugin are already installed"; return 0; fi
  say "Step: install Docker Engine and the compose plugin from Docker's apt repository"
  local id codename arch
  # shellcheck disable=SC1091
  . /etc/os-release
  id=${ID:-debian}; codename=${VERSION_CODENAME:-bookworm}; arch=$(dpkg --print-architecture)
  run install -m 0755 -d /etc/apt/keyrings
  run curl -fsSL "https://download.docker.com/linux/$id/gpg" -o /etc/apt/keyrings/docker.asc
  run chmod a+r /etc/apt/keyrings/docker.asc
  write_file /etc/apt/sources.list.d/docker.list <<EOF
deb [arch=$arch signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$id $codename stable
EOF
  run apt-get update -q
  run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q \
    docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  changed "installed Docker Engine and the compose plugin"
}

open_firewall() {
  local jump answer
  say "Step: look at the local firewall"
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    say "ufw is active, so it gets rules for 80/tcp, 443/tcp and 443/udp (ufw is never enabled here)"
    run ufw allow 80/tcp; run ufw allow 443/tcp; run ufw allow 443/udp
    changed "allowed 80/tcp, 443/tcp and 443/udp in ufw"
  else
    say "ufw is not active, nothing to do there"
  fi
  jump=$(iptables -S INPUT 2>/dev/null | awk '/-j (REJECT|DROP)$/ { print NR; exit }' || true)
  if [[ -z $jump ]] || iptables -C INPUT -p tcp --dport 443 -j ACCEPT 2>/dev/null; then
    say "iptables has no catch-all reject rule that needs a fix"; return 0
  fi
  say "iptables has a catch-all reject rule in INPUT, as some cloud images do."
  answer=$(ask "Insert accept rules for 80 and 443 before it" y)
  if [[ $answer != y ]]; then say "Skipped the iptables change"; return 0; fi
  run iptables -I INPUT 1 -p tcp --dport 80 -j ACCEPT
  run iptables -I INPUT 1 -p tcp --dport 443 -j ACCEPT
  if ! command -v netfilter-persistent >/dev/null 2>&1; then
    run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q iptables-persistent
  fi
  run netfilter-persistent save
  changed "added iptables accept rules for 80 and 443 and saved them"
}

add_swap() {
  local swap_mb answer mb
  mb=$(mem_mb)
  swap_mb=$(awk '/^SwapTotal:/ { print int($2 / 1024) }' /proc/meminfo)
  if ((swap_mb > 0)) || ((mb >= 1536)); then say "Swap is not needed"; return 0; fi
  say "Less than 1.5 GB of RAM and no swap: a 1 GB swap file helps the image pull and the compose plugin."
  answer=$(ask "Create a 1 GB swap file at /swapfile" y)
  if [[ $answer != y ]]; then return 0; fi
  run fallocate -l 1G /swapfile; run chmod 600 /swapfile; run mkswap /swapfile; run swapon /swapfile
  if ! grep -q '^/swapfile ' /etc/fstab 2>/dev/null; then
    write_file /etc/fstab.new <<EOF
$(cat /etc/fstab 2>/dev/null || true)
/swapfile none swap sw 0 0
EOF
    run cp /etc/fstab.new /etc/fstab
  fi
  changed "created a 1 GB swap file at /swapfile and added it to /etc/fstab"
}

env_template() {
  cat <<EOF
# Public name of this hub. Caddy gets a certificate for it.
DOMAIN=$DOMAIN
# Container image and version. listen-hub update changes the version.
HUB_IMAGE=$IMAGE
HUB_VERSION=$TAG
# Memory cap for the hub container.
HUB_MEM_LIMIT=768m
# Room chat on or off.
JAM_CHAT_ENABLED=on
# Relay end-to-end encrypted chat frames.
JAM_CHAT_E2EE_ENABLED=on
# Allow the plaintext chat frame too.
JAM_CHAT_PLAINTEXT_ALLOWED=on
# Longest chat message, in Unicode code points.
JAM_CHAT_MAX_LENGTH=300
# Chat messages one member may send per window.
JAM_CHAT_RATE_COUNT=5
# Length of the chat rate window, in milliseconds.
JAM_CHAT_RATE_WINDOW_MS=7000
# Service-wide member records. Starting value; measure and adjust.
JAM_MAX_CONNECTIONS=$1
# Service-wide party count. Starting value; measure and adjust.
JAM_MAX_PARTIES=$2
# A create is refused at this share of a limit. Starting value; measure and adjust.
JAM_SOFT_RATIO=0.75
EOF
}

install_settings() {
  local env_file="$DIR/.env" mb conn rooms line key pending="" added=()
  mb=$(mem_mb)
  if ((mb < 1024)); then read -r conn rooms <<<"500 100"
  elif ((mb < 2048)); then read -r conn rooms <<<"2000 400"
  else read -r conn rooms <<<"5000 1000"; fi
  env_template "$conn" "$rooms" >"$TMP_DIR/env.new"
  if [[ ! -f $env_file ]]; then
    write_file "$env_file" <"$TMP_DIR/env.new"
    run chmod 600 "$env_file"
    changed "wrote $env_file"
    return 0
  fi
  if ((DRY)); then say "would keep $env_file and append these missing keys:"
  else say "Keeping the existing $env_file"; fi
  while IFS= read -r line; do
    case $line in
    \#*) pending=$line; continue ;;
    "") continue ;;
    esac
    key=${line%%=*}
    if grep -qE "^$key=" "$env_file"; then pending=""; continue; fi
    if ((DRY)); then say "  + $line"; pending=""; continue; fi
    {
      [[ -z $pending ]] || printf '%s\n' "$pending"
      printf '%s\n' "$line"
    } >>"$env_file"
    pending=""; added+=("$key")
  done <"$TMP_DIR/env.new"
  if ((DRY)); then return 0; fi
  if ((${#added[@]} > 0)); then
    say "Appended: ${added[*]}"
    run chmod 600 "$env_file"
    changed "appended ${#added[@]} keys to $env_file"
  else
    say "The existing .env already has every key"
  fi
}

install_files() {
  local name base="" script_dir
  script_dir=$(dirname "$0")
  say "Step: put the compose file, the Caddyfile and the settings in $DIR"
  run install -d -m 0755 "$DIR"
  base="${REPO_URL%.git}/releases/download/v$TAG"
  for name in docker-compose.yml Caddyfile; do
    if [[ $TAG == latest ]]; then
      run install -m 0644 "$script_dir/$name" "$DIR/$name"
    else
      run curl -fsSL "$base/$name" -o "$TMP_DIR/$name"
      run install -m 0644 "$TMP_DIR/$name" "$DIR/$name"
    fi
  done
  changed "installed $DIR/docker-compose.yml and $DIR/Caddyfile"
  if [[ $TAG != latest ]]; then
    if ((DRY)); then
      say "would download SHA256SUMS for $TAG and check both files against it"
    else
      run curl -fsSL "$base/SHA256SUMS" -o "$TMP_DIR/SHA256SUMS"
      for name in docker-compose.yml Caddyfile; do
        if ! (cd "$DIR" && grep -E "  $name\$" "$TMP_DIR/SHA256SUMS" | sha256sum -c - >/dev/null 2>&1); then
          fail "checksum mismatch for $name: the download is damaged. Nothing more was changed."
        fi
      done
      say "Checksums match release $TAG"
    fi
  fi
  install_settings
  write_file "$DIR/hub.meta" <<EOF
label=${LABEL:-$DOMAIN}
region=$REGION
operator=$OPERATOR
version=$TAG
previous=
EOF
  changed "wrote $DIR/hub.meta"
  run install -d -m 0755 /usr/local/bin
  if [[ $TAG == latest ]]; then
    run install -m 0755 "$script_dir/hubctl" /usr/local/bin/listen-hub
  else
    run curl -fsSL "$base/hubctl" -o "$TMP_DIR/hubctl"
    run install -m 0755 "$TMP_DIR/hubctl" /usr/local/bin/listen-hub
  fi
  changed "installed /usr/local/bin/listen-hub"
}

compose() { (cd "$DIR" && docker compose "$@"); }

hub_health() {
  local id
  id=$(compose ps -q hub 2>/dev/null | head -1 || true)
  if [[ -z $id ]]; then printf 'missing'; return 0; fi
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null ||
    printf 'unknown'
}

wait_healthy() {
  local waited=0
  while ((waited < $1)); do
    [[ $(hub_health) == healthy ]] && return 0
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

slug_of() {
  local id
  id=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//' | cut -c1-32)
  while ((${#id} < 3)); do id="$id-hub"; done
  printf '%s' "$id"
}

report() {
  say ""; say "Report"
  if [[ $1 == healthy ]]; then say "PASS container health"; else say "FAIL container health ($1)"; fi
  if [[ $2 == pass ]]; then say "PASS self-test"; else say "FAIL self-test"; fi
  case $3 in
  pass) say "PASS HTTPS: https://$DOMAIN/healthz answers" ;;
  pending) say "WARN HTTPS: no answer from https://$DOMAIN/healthz after 120 s" ;;
  *) say "FAIL HTTPS: https://$DOMAIN/healthz does not answer" ;;
  esac
  if [[ $3 != pass ]]; then
    say ""
    say "If HTTPS does not work yet, the usual causes are:"
    say "  - the provider's firewall still blocks TCP 80 and 443; open them in the cloud console"
    say "  - DNS has not reached this server yet; wait, then run: listen-hub status"
    say "  - Let's Encrypt rate limits; wait an hour, then: docker compose -f $DIR/docker-compose.yml logs caddy"
  fi
  say ""
  say "Registry entry for the network. Send it as a pull request: $REPO_URL"
  say "(registry/README.md says how.)"
  cat <<EOF
{
  "id": "$(slug_of "${LABEL:-$DOMAIN}")",
  "label": "${LABEL:-$DOMAIN}",
  "address": "https://$DOMAIN",
  "region": "${REGION:-global}",
  "tier": "community",
  "status": "active",
  "operator": "${OPERATOR:-change-me}"
}
EOF
  say ""
  say "Everyday commands:"
  say "  listen-hub status    container state, version and the health output"
  say "  listen-hub logs -f   follow the logs"
  say "  listen-hub update    move to the newest image, with automatic rollback"
}

on_error() {
  local code=$? step
  trap - ERR
  printf '\nThe install stopped with exit code %s.\n' "$code" >&2
  if ((${#DONE_STEPS[@]} == 0)); then
    printf 'No change was made yet.\n' >&2
    exit "$code"
  fi
  printf 'Steps that were already done:\n' >&2
  for step in "${DONE_STEPS[@]}"; do printf '  - %s\n' "$step" >&2; done
  printf 'To undo them, run: listen-hub uninstall\n' >&2
  exit "$code"
}

main() {
  parse_args "$@"
  trap on_error ERR
  TMP_DIR=$(mktemp -d)
  trap 'rm -rf "$TMP_DIR"' EXIT
  ((DRY)) && say "Dry run: every action is printed, nothing is changed."
  ask_values
  DIR=${DIR%/}
  preflight "$@"
  say "Plan: install version $TAG of $IMAGE into $DIR for https://$DOMAIN"
  say ""
  install_docker
  open_firewall
  add_swap
  install_files
  local health="missing" test="fail" https="pending" waited=0
  say "Step: pull the image and start the hub and Caddy"
  if ((DRY)); then
    say "would run: (cd $DIR && docker compose pull)"
    say "would run: (cd $DIR && docker compose up -d)"
  else
    compose pull
    compose up -d
  fi
  changed "started the hub and Caddy"
  if ((DRY)); then
    health=healthy; test=pass
  else
    if wait_healthy 90; then health=healthy; else health=$(hub_health); fi
    if [[ $health == healthy ]] && compose exec -T hub node scripts/live-check.mjs http://127.0.0.1:8788; then
      test=pass
    fi
    say ""
    say "Step: wait for the certificate and check HTTPS"
    while ((waited < 120)); do
      if curl -fsS --max-time 10 "https://$DOMAIN/healthz" 2>/dev/null | grep -q '"ok":true'; then
        https=pass
        break
      fi
      sleep 5
      waited=$((waited + 5))
    done
  fi
  report "$health" "$test" "$https"
  if [[ $health != healthy ]]; then
    say ""
    say "The hub is not healthy. Run: listen-hub status"
    exit 1
  fi
  if [[ $test != pass ]]; then
    say ""
    say "The hub did not pass its own checks. Run: listen-hub status"
    exit 1
  fi
  say ""
  say "Done. https://$DOMAIN is your hub."
}

main "$@"
