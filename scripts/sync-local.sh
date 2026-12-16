#!/bin/sh
# Sync this working tree into the local installed copy used by AgentOffice.app.
# Usage: scripts/sync-local.sh [destination]
set -eu
SRC=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
DEST=${1:-"$HOME/agent-office"}
if [ ! -d "$DEST" ]; then
  echo "Destination not found: $DEST" >&2
  exit 1
fi
rsync -a \
  --exclude='.git' \
  --exclude='__pycache__' \
  --exclude='.DS_Store' \
  --exclude='bridge-state.json' \
  --exclude='missions.json' \
  --exclude='providers.json' \
  --exclude='providers.local.json' \
  --exclude='uploads/' \
  --exclude='backups/' \
  --exclude='last-update.json' \
  --exclude='update.lock' \
  --exclude='examples/' \
  --exclude='web/node_modules/' \
  "$SRC/" "$DEST/"
for required in index.html styles.css features.css memory.css usage.css demo-mode.css missions.css src/main.js src/shell.js src/memory.js src/usage.js bridge.py log_events.py terminal.py local_agents.py missions.py workflow.py delivery.py favicon.ico site.webmanifest sw.js starring.html starring.css workbench.html workbench.css work.html board.html work.css session.html session.css apple-ui.css src/apple-ui.js src/starring.js src/starring-model.js src/workbench.js src/work.js src/session.js orchestration.py scripts/orchctl.py vendor/xterm/xterm.js vendor/xterm/xterm.css vendor/xterm/addon-fit.js assets/brand/agent-office-mark.svg assets/brand/AppIcon.icns; do
  if [ ! -e "$DEST/$required" ]; then
    echo "Sync incomplete: missing $required" >&2
    exit 1
  fi
done
echo "Synced $(cat "$SRC/VERSION") -> $DEST"
echo "Reload the AgentOffice window (Cmd+R / Ctrl+R) to pick up CSS/JS changes."
