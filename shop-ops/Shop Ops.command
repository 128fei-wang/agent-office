#!/bin/zsh
# Double-click in Finder to start Shop Ops and open the browser.
cd "$(dirname "$0")"
exec python3 server.py --open
