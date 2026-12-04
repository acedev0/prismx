#!/usr/bin/env bash
# PrismX — one-line VPS installer
# Usage: bash <(curl -Ls https://raw.githubusercontent.com/acedev0/prismx/main/install.sh)
set -euo pipefail

REPO="${PRISMX_REPO:-https://github.com/acedev0/prismx.git}"
APP_DIR="${PRISMX_DIR:-/opt/prismx}"
SERVICE="prismx"
DEFAULT_PORT=8090

C_RESET='\033[0m'; C_DIM='\033[2m'; C_BOLD='\033[1m'
C_VIOLET='\033[38;5;141m'; C_OK='\033[38;5;42m'; C_ERR='\033[38;5;203m'; C_CYAN='\033[38;5;80m'

say()  { printf " ${C_VIOLET}▸${C_RESET} %s\n" "$*"; }
ok()   { printf " ${C_OK}✓${C_RESET} %s\n" "$*"; }
warn() { printf " ${C_ERR}!${C_RESET} %s\n" "$*"; }
line() { printf "${C_DIM}%s${C_RESET}\n" "──────────────────────────────────────────────────────────────"; }

if [ "$(id -u)" -ne 0 ]; then
  warn "Run as root (sudo bash install.sh)."
  exit 1
fi

printf "\n${C_VIOLET}${C_BOLD}  PrismX // VPS SETUP${C_RESET}\n"
line

# ── OS detection ────────────────────────────────────────────────────────────
if [ -r /etc/os-release ]; then . /etc/os-release; else ID="unknown"; fi
case "${ID:-}" in
  ubuntu|debian|linuxmint|pop) PKG="apt";;
  almalinux|rocky|centos|fedora|rhel) PKG="dnf";;
  arch|manjaro) PKG="pacman";;
  *) PKG="";;
esac
ok "Detected ${PRETTY_NAME:-$ID} (${PKG:-unknown package manager})"

# ── Interactive configuration ───────────────────────────────────────────────
PORT=""
while :; do
  read -r -p " [1/3] Web port [default: $DEFAULT_PORT]: " PORT || true
  PORT="${PORT:-$DEFAULT_PORT}"
  case "$PORT" in ''|*[!0-9]*) warn "Numbers only."; PORT=""; continue;; esac
  if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then warn "Out of range."; PORT=""; continue; fi
  if (command -v ss >/dev/null && ss -ltn 2>/dev/null | grep -q ":${PORT} ") || \
     (command -v netstat >/dev/null && netstat -ltn 2>/dev/null | grep -q ":${PORT} "); then
    warn "Port $PORT is already in use."; PORT=""; continue
  fi
  ok "Port $PORT is free"
  break
done

read -r -p " [2/3] Dashboard username (blank = no login): " AUTH_USER_IN || true
AUTH_PASS_IN=""
if [ -n "${AUTH_USER_IN:-}" ]; then
  read -r -s -p "       Password: " AUTH_PASS_IN || true; echo
  [ -n "$AUTH_PASS_IN" ] || { warn "Empty password — login disabled."; AUTH_USER_IN=""; }
fi

read -r -p " [3/3] Bind publicly? 0.0.0.0 yes / 127.0.0.1 no [default: 0.0.0.0]: " BIND_IN || true
HOST_IN="${BIND_IN:-0.0.0.0}"

# ── Dependencies ────────────────────────────────────────────────────────────
say "Installing dependencies (git, curl, ffmpeg, Node.js 20+)"
if [ "$PKG" = "apt" ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates git tar xz-utils ffmpeg >/dev/null
  if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' 2>/dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null 2>&1
    apt-get install -y -qq nodejs >/dev/null
  fi
elif [ "$PKG" = "dnf" ]; then
  dnf install -y -q curl ca-certificates git tar xz ffmpeg-free nodejs npm >/dev/null 2>&1 || \
    dnf install -y -q curl ca-certificates git tar xz ffmpeg nodejs npm >/dev/null 2>&1 || true
  if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' 2>/dev/null; then
    curl -fsSL https://rpm.nodesource.com/setup_20.x | bash - >/dev/null 2>&1
    dnf install -y -q nodejs >/dev/null
  fi
elif [ "$PKG" = "pacman" ]; then
  pacman -Sy --noconfirm --needed curl git tar xz ffmpeg nodejs npm >/dev/null
else
  warn "Unknown OS — install git, ffmpeg and Node.js 20+ manually, then re-run."
fi
ok "Node $(node -v 2>/dev/null || echo missing) · $(ffmpeg -version 2>/dev/null | head -1 | cut -d' ' -f1-3 || echo 'ffmpeg missing (auto-downloaded instead)')"

# ── Source ──────────────────────────────────────────────────────────────────
if [ -f "$(dirname "$0")/src/server.js" ] && [ ! -d "$APP_DIR/.git" ]; then
  say "Installing from local checkout"
  mkdir -p "$APP_DIR"
  tar -C "$(dirname "$0")" --exclude=node_modules --exclude=bin --exclude=data \
      --exclude=recordings --exclude=logs --exclude=.git -cf - . | tar -C "$APP_DIR" -xf -
elif [ -d "$APP_DIR/.git" ]; then
  say "Updating existing installation in $APP_DIR"
  git -C "$APP_DIR" pull --ff-only --quiet || warn "Pull failed — continuing with the current checkout."
else
  say "Cloning $REPO"
  git clone --depth 1 --quiet "$REPO" "$APP_DIR"
fi
cd "$APP_DIR"

say "Installing npm packages"
npm install --omit=dev --no-audit --no-fund >/dev/null 2>&1 || npm install --omit=dev --no-audit --no-fund
ok "Dependencies ready"

mkdir -p data recordings logs bin

# ── Configuration ───────────────────────────────────────────────────────────
{
  echo "PORT=$PORT"
  echo "HOST=$HOST_IN"
  echo "AUTO_INSTALL_BINARIES=true"
  [ -n "${AUTH_USER_IN:-}" ] && echo "AUTH_USER=$AUTH_USER_IN"
  [ -n "${AUTH_PASS_IN:-}" ] && echo "AUTH_PASS=$AUTH_PASS_IN"
} > .env
chmod 600 .env
ok "Wrote $APP_DIR/.env"

# ── systemd ─────────────────────────────────────────────────────────────────
NODE_BIN="$(command -v node)"
cat >"/etc/systemd/system/${SERVICE}.service" <<EOF
[Unit]
Description=PrismX — self-hosted YouTube downloader and live recorder
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=${NODE_BIN} src/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now "$SERVICE" >/dev/null 2>&1
sleep 8
systemctl restart "$SERVICE" >/dev/null 2>&1
sleep 6

if systemctl is-active --quiet "$SERVICE"; then
  ok "Service ${SERVICE} is running"
else
  warn "Service failed to start — run: journalctl -u ${SERVICE} -n 60 --no-pager"
fi

IP="$(curl -fsS --max-time 6 https://api.ipify.org 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}')"
line
printf " ${C_OK}${C_BOLD}PrismX is live${C_RESET}\n\n"
printf "   Dashboard : ${C_CYAN}http://%s:%s${C_RESET}\n" "${IP:-<server-ip>}" "$PORT"
printf "   Directory : %s\n" "$APP_DIR"
printf "   Service   : systemctl status|restart|stop %s\n" "$SERVICE"
printf "   Logs      : journalctl -u %s -f\n" "$SERVICE"
printf "   Data      : %s/data (state) · %s/recordings (media)\n\n" "$APP_DIR" "$APP_DIR"
printf " ${C_DIM}First download on a datacenter IP usually needs cookies:\n open Engine & settings → YouTube cookies and paste a Netscape cookies.txt.${C_RESET}\n"
line
