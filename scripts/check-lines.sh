#!/usr/bin/env bash
# S7-1 line budget gate: legacy big files must not keep growing.
set -eu
cd "$(dirname "$0")/.."

fail=0
check_file() {
  file="$1"
  max="$2"
  current=$(wc -l < "$file" | tr -d ' ')
  if [ "$current" -gt "$max" ]; then
    echo "LINE BUDGET FAIL  $file: $current > $max (move new code into modules)"
    fail=1
  else
    echo "OK  line budget $file: $current <= $max"
  fi
}

check_file bridge.py 21564
check_file work.html 14009

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "OK  line budget gate"
