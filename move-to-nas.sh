#!/bin/bash
# Moves GET.live from the M6 to the Synology. Run ON the M6, in ~/get.live.
#   bash move-to-nas.sh prepare   copies and tests everything, nothing goes offline
#   bash move-to-nas.sh switch    stops the M6 copy, moves the database, starts the NAS copy
#   bash move-to-nas.sh back      returns to the M6 with the database as it was at the switch
# NAS=user@192.168.68.25 selects the Synology login. It must be a DSM administrator.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:/Applications/OrbStack.app/Contents/MacOS/xbin:$PATH"
fail(){ echo "$*" >&2; exit 1; }
nas="${NAS:-kabeer@192.168.68.25}" root=/volume1/docker/getlive
state="$HOME/.getlive-ops" agents="$HOME/Library/LaunchAgents"
host=live.getcdn.link
[ -s .env ] && [ ! -L .env ] || fail 'Run this in ~/get.live on the M6'
[ -s "$state/tunnel-id" ] || fail 'Missing the M6 tunnel. Run operations.sh publish first.'
id=$(cat "$state/tunnel-id")
[[ "$id" =~ ^[a-f0-9-]{36}$ ]] || fail 'Invalid tunnel ID'
onnas(){ ssh -t "$nas" "sudo bash $root/app/nas.sh $*"; }
dc(){ docker compose -f compose.yaml --env-file .env "$@"; }
volume(){ local cid; cid=$(dc ps -aq live); [ -n "$cid" ] || fail 'No GET.live container on this Mac'
 docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$cid"; }
image(){ docker inspect -f '{{.Config.Image}}' "$(dc ps -aq live)"; }
pause_m6(){
 local job
 for job in supervise tunnel; do
  launchctl bootout "gui/$(id -u)/link.getcdn.live.$job" 2>/dev/null || true
  # Keep it off at the next login too.
  if [ -f "$agents/link.getcdn.live.$job.plist" ]; then mv "$agents/link.getcdn.live.$job.plist" "$state/"; fi
 done
 dc stop live
}
resume_m6(){
 local job
 dc start live
 for job in tunnel supervise; do
  if [ -f "$state/link.getcdn.live.$job.plist" ]; then mv "$state/link.getcdn.live.$job.plist" "$agents/"; fi
  launchctl bootstrap "gui/$(id -u)" "$agents/link.getcdn.live.$job.plist" || echo "Start $job again: bash operations.sh recover" >&2
 done
}
public(){ curl -fsS --max-time 8 "https://$host/v1/catalog" 2>/dev/null | grep -F '"setupRequired":false' >/dev/null; }
rollback(){
 trap - EXIT
 set +e
 echo 'Switch failed. Returning to the M6.' >&2
 onnas stop
 resume_m6
 echo 'GET.live is back on the M6. Nothing was lost.' >&2
 exit 1
}
case "${1:-}" in
 prepare)
  creds="$HOME/.cloudflared/$id.json"
  [ -s "$creds" ] || fail 'Missing tunnel credentials'
  grep -Fxq "ORIGIN=https://$host" .env || fail 'Unexpected ORIGIN in .env'
  git diff --quiet HEAD || fail 'Commit or discard local changes first'
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
  mkdir "$tmp/app" "$tmp/tunnel" "$tmp/data"
  git archive HEAD | tar x -C "$tmp/app"
  # DSM gives shared folders to the administrators group (101), not to the user.
  owner=$(ssh "$nas" 'id -u; id -G | tr " " "\n" | grep -x 101 || id -g') || fail "Cannot sign in to $nas. Turn on SSH in DSM and set NAS=user@192.168.68.25"
  { grep -E '^(ADMIN_KEY|EDITOR_KEY|INGEST_KEY|PLAYER_ORIGIN|ORIGIN|MAX_HEIGHT|MAX_BYTES|NAS_ID)=' .env
    printf 'PUID=%s\nPGID=%s\n' $owner
    echo "LOCAL_ENCODE=${LOCAL_ENCODE:-1}"; } > "$tmp/env"
  cp "$creds" "$tmp/tunnel/credentials.json"
  printf 'tunnel: %s\ncredentials-file: /etc/getlive/credentials.json\ningress:\n  - hostname: %s\n    service: http://live:8170\n  - service: http_status:404\n' "$id" "$host" > "$tmp/tunnel/tunnel.yml"
  ssh "$nas" "umask 077; mkdir -p $root && cd $root && rm -rf app && tar xf -" < <(tar c -C "$tmp" .)
  onnas build
  if [ -e "$state/on-nas" ]; then onnas start-app; echo 'Updated GET.live on the Synology'
  else echo 'Ready. GET.live is still on this Mac. Next: bash move-to-nas.sh switch'; fi
  ;;
 switch)
  [ ! -e "$state/on-nas" ] || fail 'Already moved. Use back first.'
  ssh "$nas" "test -s $root/env && test -s $root/app/nas.sh" || fail 'Run prepare first'
  vol=$(volume); img=$(image); [ -n "$vol" ] && [ -n "$img" ] || fail 'Cannot find the database volume'
  db="$state/moved-$(date +%Y%m%d-%H%M%S).db"
  # On any exit before the end, including Ctrl-C, go back to the M6.
  trap rollback EXIT
  onnas stop
  pause_m6
  # The public check below only means something if nothing else answers now.
  if public; then fail "$host still answers with the M6 stopped. Another copy is running."; fi
  # The database volume alone, so a stuck network share cannot block the copy.
  docker run --rm -i --network none -v "$vol:/data" "$img" node --input-type=module < snapshot.mjs > "$db"
  [ "$(sqlite3 "$db" 'PRAGMA integrity_check;')" = ok ]
  sum=$(shasum -a 256 "$db" | cut -d' ' -f1)
  ssh "$nas" "umask 077; cd $root/data && rm -f live.db live.db-* && cat > live.db" < "$db"
  [ "$(ssh "$nas" "sha256sum $root/data/live.db" | cut -d' ' -f1)" = "$sum" ]
  onnas start-app
  onnas start-tunnel
  ok=no
  for i in {1..30}; do
   if public; then ok=yes; break; fi
   sleep 4
  done
  [ "$ok" = yes ]
  trap - EXIT
  touch "$state/on-nas"
  echo "PASS: https://$host now runs on the Synology. The M6 copy is stopped and kept: $db"
  ;;
 back)
  [ -e "$state/on-nas" ] || fail 'GET.live is not on the NAS'
  echo 'Anything added since the switch (uploads, accounts, comments) will not be in the M6 database.'
  read -r -p 'Type BACK to continue: ' answer
  [ "$answer" = BACK ] || fail 'Cancelled'
  onnas backup || echo 'Could not back up the NAS database first. It stays in place.' >&2
  onnas stop
  resume_m6
  rm "$state/on-nas"
  echo 'GET.live is back on the M6.'
  ;;
 *) fail 'Use prepare, switch or back' ;;
esac
