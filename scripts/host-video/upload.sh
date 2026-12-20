#!/usr/bin/env bash
# upload.sh <target> <audio.mp3> <video.webm>
# Puts a host clip on one announcement in the live app: first the exact audio the video lip-syncs
# to, then the transparent video. <target> is "welcome", "finale", "false", "<roundId>:intro" or "call:<1-90>"
# (GET /api/admin/host lists them). Needs BB_TOKEN (an admin token from POST /api/auth/login).
set -euo pipefail
U="${BB_URL:-https://bingo.fordycechristmas.app}/api"
T=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1")
curl -sf -X PUT -H "Authorization: Bearer $BB_TOKEN" -H 'Content-Type: audio/mpeg' --data-binary "@$2" "$U/admin/host/audio/$T" >/dev/null
curl -s -X POST -H "Authorization: Bearer $BB_TOKEN" -H 'Content-Type: video/webm' --data-binary "@$3" "$U/admin/host/avatar/$T"
echo
