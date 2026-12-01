#!/bin/bash
# Installs / updates the Paper Roadmap tailnet server on a Mac (no sudo, no Homebrew).
#   • Node 22 LTS into ~/.local/node (checksum-verified)
#   • repo in ~/paper-roadmap, data in ~/.paper-roadmap
#   • launchd agent keeps it running (and restarts it after self-updates)
#   • `tailscale serve` publishes it over HTTPS to your tailnet only
# Re-run any time; it's idempotent.
set -euo pipefail

REPO="${REPO:-https://github.com/Sylindril/paper-roadmap.git}"
DIR="${DIR:-$HOME/paper-roadmap}"
NODE_DIR="$HOME/.local/node"
PORT="${PORT:-4317}"
LABEL="com.paper-roadmap.server"
TS="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
command -v tailscale >/dev/null 2>&1 && TS="$(command -v tailscale)"

# 1. Node
if ! [ -x "$NODE_DIR/bin/node" ]; then
  echo "→ installing Node 22 LTS into $NODE_DIR"
  base="https://nodejs.org/dist/latest-v22.x"
  sums="$(curl -fsSL "$base/SHASUMS256.txt")"
  tarball="$(echo "$sums" | grep -o 'node-v[0-9.]*-darwin-arm64.tar.gz' | head -1)"
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/$tarball" "$base/$tarball"
  expected="$(echo "$sums" | grep " $tarball\$" | cut -d' ' -f1)"
  actual="$(shasum -a 256 "$tmp/$tarball" | cut -d' ' -f1)"
  [ "$expected" = "$actual" ] || { echo "Node checksum mismatch"; exit 1; }
  mkdir -p "$NODE_DIR"
  tar -xzf "$tmp/$tarball" -C "$NODE_DIR" --strip-components 1
  rm -rf "$tmp"
fi
export PATH="$NODE_DIR/bin:$PATH"
echo "→ node $(node --version)"

# 2. Code + build
[ -d "$DIR/.git" ] || git clone -q "$REPO" "$DIR"
cd "$DIR"
git pull -q --ff-only
npm ci --no-audit --no-fund --loglevel=error
GITHUB_SHA="$(git rev-parse HEAD)" npm run build --silent
mkdir -p "$HOME/.paper-roadmap"
[ -f "$HOME/.paper-roadmap/config.json" ] || echo '{ "autoUpdate": true }' > "$HOME/.paper-roadmap/config.json"
chmod 600 "$HOME/.paper-roadmap/config.json"

# 3. launchd agent
plist="$HOME/Library/LaunchAgents/$LABEL.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_DIR/bin/node</string>
    <string>$DIR/server/server.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$NODE_DIR/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>PORT</key><string>$PORT</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/paper-roadmap.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/paper-roadmap.log</string>
</dict>
</plist>
EOF
uid="$(id -u)"
launchctl bootout "gui/$uid/$LABEL" 2>/dev/null || launchctl bootout "user/$uid/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$uid" "$plist" 2>/dev/null || launchctl bootstrap "user/$uid" "$plist"
sleep 2
curl -fsS "http://127.0.0.1:$PORT/api/ping" && echo

# 4. Publish on the tailnet (HTTPS, tailnet-only)
"$TS" serve --bg "$PORT"
"$TS" serve status
