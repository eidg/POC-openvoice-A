#!/usr/bin/env bash
set -euo pipefail

# Nasoni Streaming Voice Module - One-step installer/runner
# Usage: bash install.sh

# Resolve to script directory to ensure docker compose runs in the correct place
SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
cd "$SCRIPT_DIR"

# -------------------------
# Helpers
# -------------------------
log() { echo -e "[\e[34mINFO\e[0m] $*"; }
warn() { echo -e "[\e[33mWARN\e[0m] $*"; }
err() { echo -e "[\e[31mERROR\e[0m] $*" >&2; }

have_cmd() { command -v "$1" >/dev/null 2>&1; }
is_ssh() { [[ -n "${SSH_CONNECTION:-}" || -n "${SSH_TTY:-}" ]]; }

# Try to open a URL in the active graphical session on this machine (X11/Wayland)
open_in_gui_session() {
  local url="$1"
  # Prefer discovering the active local graphical session via loginctl
  if have_cmd loginctl; then
    while read -r sid user seat; do
      # Query session details
      local type active display name
      type=$(loginctl show-session "$sid" -p Type --value 2>/dev/null || echo "")
      active=$(loginctl show-session "$sid" -p Active --value 2>/dev/null || echo "no")
      display=$(loginctl show-session "$sid" -p Display --value 2>/dev/null || echo "")
      name=$(loginctl show-session "$sid" -p Name --value 2>/dev/null || echo "")
      # We want an active, local graphical session (x11 or wayland)
      if [[ "$active" == "yes" && ( "$type" == "x11" || "$type" == "wayland" ) ]]; then
        local tgt_user="$name"
        local tgt_uid
        tgt_uid=$(id -u "$tgt_user" 2>/dev/null || echo "")
        local tgt_display=${display:-:0}
        if [[ -n "$tgt_uid" ]]; then
          local envs=("DISPLAY=${tgt_display}" "XDG_RUNTIME_DIR=/run/user/${tgt_uid}" "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${tgt_uid}/bus")
          if have_cmd sudo; then
            sudo -u "$tgt_user" env "${envs[@]}" xdg-open "$url" >/dev/null 2>&1 && return 0
            sudo -u "$tgt_user" env "${envs[@]}" sensible-browser "$url" >/dev/null 2>&1 && return 0
          fi
          # Try without sudo if already the same user
          env "${envs[@]}" xdg-open "$url" >/dev/null 2>&1 && return 0
          env "${envs[@]}" sensible-browser "$url" >/dev/null 2>&1 && return 0
        fi
      fi
    done < <(loginctl list-sessions --no-legend 2>/dev/null | awk '{print $1" "$3" "$5}')
  fi
  # Fallback: try current user on common local display :0
  local uid; uid=$(id -u)
  env DISPLAY=:0 XDG_RUNTIME_DIR="/run/user/${uid}" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${uid}/bus" xdg-open "$url" >/dev/null 2>&1 && return 0
  env DISPLAY=:0 XDG_RUNTIME_DIR="/run/user/${uid}" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${uid}/bus" sensible-browser "$url" >/dev/null 2>&1 && return 0
  return 1
}

# -------------------------
# Pre-flight checks
# -------------------------
if ! have_cmd docker; then
  err "Docker is required but not found. Install Docker and try again."
  echo "On Raspberry Pi OS, you can install Docker with:"
  echo "  curl -fsSL https://get.docker.com | sh"
  echo "Then add your user to the docker group and reboot:"
  echo "  sudo usermod -aG docker $USER && sudo reboot"
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  err "Docker Compose v2 is required (docker compose). Please install/update Docker Desktop/Engine."
  echo "Verify compose plugin with: docker compose version"
  exit 1
fi

if ! have_cmd curl; then
  err "curl is required for health checks. Install it and rerun."
  echo "On Raspberry Pi OS: sudo apt-get update && sudo apt-get install -y curl"
  exit 1
fi

# Verify Docker daemon is running and user has permissions
if ! docker info >/dev/null 2>&1; then
  err "Docker daemon not reachable. Ensure the Docker service is running."
  echo "Start it with: sudo systemctl start docker"
  echo "Enable on boot: sudo systemctl enable docker"
  exit 1
fi

# Quick permission check
if ! docker ps >/dev/null 2>&1; then
  warn "Cannot run 'docker ps'. You may need to run this script with sudo or add your user to the docker group:"
  echo "  sudo usermod -aG docker $USER && newgrp docker"
  echo "If issues persist, try: sudo systemctl restart docker"
fi

# Check for Chromium browser (required for headless wake word functionality)
if ! have_cmd chromium-browser && ! have_cmd chromium && ! have_cmd google-chrome; then
  warn "Chromium browser not found. This is required for headless wake word functionality."
  if have_cmd apt-get; then
    log "Attempting to install chromium-browser..."
    if sudo apt-get update && sudo apt-get install -y chromium-browser; then
      log "Chromium browser installed successfully."
    else
      err "Failed to install chromium-browser. Please install manually:"
      echo "  sudo apt-get update && sudo apt-get install -y chromium-browser"
      exit 1
    fi
  else
    err "Cannot auto-install Chromium (apt-get not found). Please install manually:"
    echo "  Debian/Ubuntu/Raspberry Pi OS: sudo apt-get install -y chromium-browser"
    echo "  Fedora/RHEL: sudo dnf install -y chromium"
    echo "  Arch: sudo pacman -S chromium"
    exit 1
  fi
fi

if [[ ! -f .env ]]; then
  err "Missing .env in ${SCRIPT_DIR}. Create it from .env.example before running."
  exit 1
fi

# shellcheck disable=SC1091
set -a; source .env; set +a

if [[ -z "${OPENAI_API_KEY:-}" ]]; then
  err "OPENAI_API_KEY is not set in .env. Please add your key and rerun."
  exit 1
fi

PORT_API_VAL="${PORT_API:-8080}"
PORT_WEB_VAL="${PORT_WEB:-8081}"

log "Using PORT_API=${PORT_API_VAL}, PORT_WEB=${PORT_WEB_VAL}"

# -------------------------
# Build & start
# -------------------------
log "Building Docker images (this may take a few minutes on first run)..."
docker compose build

log "Starting containers..."
docker compose up -d

# -------------------------
# Post-start verification
# -------------------------
log "Checking container status..."
if ! docker compose ps; then
  warn "Could not list compose services. Continuing with health checks."
fi

# Poll API health endpoint
API_HEALTH_URL="http://localhost:${PORT_API_VAL}/api/health"
log "Waiting for API to become healthy at ${API_HEALTH_URL}..."
ATTEMPTS=30
SLEEP_SECS=2
OK=0
for i in $(seq 1 ${ATTEMPTS}); do
  if curl -sf "${API_HEALTH_URL}" | grep -q '"ok":\s*true'; then
    OK=1
    break
  fi
  sleep "${SLEEP_SECS}"
done

if [[ "${OK}" -ne 1 ]]; then
  err "API did not become healthy after $((ATTEMPTS*SLEEP_SECS))s. Check logs with: docker compose logs -f api"
  exit 2
fi
log "API is healthy."

# Optional: brief wait to allow web and wake-word to finish startup
sleep 2 || true

# -------------------------
# Open browser to web app (headless mode for wake word)
# -------------------------
URL="http://localhost:${PORT_WEB_VAL}/app/"
log "Opening web app: ${URL}"

# Check if we should launch in headless/kiosk mode (for wake word functionality)
HEADLESS_MODE="${HEADLESS_BROWSER:-auto}"

launch_headless_browser() {
  local url="$1"
  log "Launching headless browser for wake word functionality..."
  
  # Kill any existing chromium instances to avoid conflicts
  pkill -f "chromium.*${PORT_WEB_VAL}" 2>/dev/null || true
  sleep 1
  
  # Try chromium-browser (Raspberry Pi OS)
  if have_cmd chromium-browser; then
    DISPLAY=:0 chromium-browser \
      --kiosk \
      --noerrdialogs \
      --disable-infobars \
      --no-first-run \
      --disable-session-crashed-bubble \
      --disable-features=TranslateUI \
      --autoplay-policy=no-user-gesture-required \
      --use-fake-ui-for-media-stream \
      "${url}" >/dev/null 2>&1 &
    log "Headless Chromium browser launched (PID: $!)"
    return 0
  fi
  
  # Try chromium (generic Linux)
  if have_cmd chromium; then
    DISPLAY=:0 chromium \
      --kiosk \
      --noerrdialogs \
      --disable-infobars \
      --no-first-run \
      --disable-session-crashed-bubble \
      --disable-features=TranslateUI \
      --autoplay-policy=no-user-gesture-required \
      --use-fake-ui-for-media-stream \
      "${url}" >/dev/null 2>&1 &
    log "Headless Chromium browser launched (PID: $!)"
    return 0
  fi
  
  # Try google-chrome
  if have_cmd google-chrome; then
    DISPLAY=:0 google-chrome \
      --kiosk \
      --noerrdialogs \
      --disable-infobars \
      --no-first-run \
      --disable-session-crashed-bubble \
      --disable-features=TranslateUI \
      --autoplay-policy=no-user-gesture-required \
      --use-fake-ui-for-media-stream \
      "${url}" >/dev/null 2>&1 &
    log "Headless Chrome browser launched (PID: $!)"
    return 0
  fi
  
  warn "No Chromium/Chrome found for headless mode. Install with:"
  echo "  sudo apt-get install -y chromium-browser"
  return 1
}

# Determine launch mode
if [[ "${HEADLESS_MODE}" == "true" ]] || [[ "${HEADLESS_MODE}" == "auto" && -z "${DISPLAY:-}" ]]; then
  # Headless mode: launch browser in kiosk mode
  if launch_headless_browser "${URL}"; then
    log "Browser running in headless mode for wake word detection"
  else
    warn "Could not launch headless browser. Wake word functionality requires a browser."
    echo "Manually open: ${URL}"
  fi
elif is_ssh; then
  log "SSH session detected; attempting to open browser in the Pi's active graphical session..."
  if ! open_in_gui_session "${URL}"; then
    warn "Could not open a browser in the Pi's GUI session automatically."
    echo "Open this URL on the Pi (or any device that can reach it): ${URL}"
  fi
else
  # Regular GUI mode
  if have_cmd xdg-open; then
    xdg-open "${URL}" >/dev/null 2>&1 || warn "Could not open browser automatically. Please navigate to ${URL}"
  elif have_cmd sensible-browser; then
    sensible-browser "${URL}" >/dev/null 2>&1 || warn "Could not open browser automatically. Please navigate to ${URL}"
  elif have_cmd gnome-open; then
    gnome-open "${URL}" >/dev/null 2>&1 || warn "Could not open browser automatically. Please navigate to ${URL}"
  else
    warn "No known browser opener found. Please navigate to ${URL}"
  fi
fi

# -------------------------
# Final messages
# -------------------------
log "All set! Containers are running. Useful commands:"
echo "  - docker compose logs -f             # follow logs for all services"
echo "  - docker compose logs -f api         # follow API logs"
echo "  - docker compose logs -f web         # follow web logs"
echo "  - docker compose logs -f wake-word   # follow wake word logs"
echo "  - docker compose down                # stop all services"

exit 0
