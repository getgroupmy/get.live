#!/bin/bash
# Runs ON the Synology as root: sudo bash /volume1/docker/getlive/app/nas.sh COMMAND
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"
export ROOT="${ROOT:-/volume1/docker/getlive}" SHARE="${SHARE:-/volume1/GETLIVE}"
fail(){ echo "$*" >&2; exit 1; }
[ -f "$ROOT/env" ] && [ ! -L "$ROOT/env" ] || fail "Missing $ROOT/env. Run move-to-nas.sh prepare on the M6."
dc(){ docker compose -f compose.nas.yaml --env-file "$ROOT/env" "$@"; }
value(){ sed -n "s/^$1=//p" "$ROOT/env"; }
id=$(value NAS_ID)
[[ "$id" =~ ^[a-f0-9]{32}$ ]] || fail 'Invalid NAS_ID'
for folder in media imports; do
 [ -d "$SHARE/$folder" ] && [ ! -L "$SHARE/$folder" ] || fail "Missing $SHARE/$folder"
 [ "$(cat "$SHARE/$folder/.getlive-id")" = "$id" ] || fail "Wrong storage identity in $folder"
done
catalog(){ dc exec -T live node -e 'fetch("http://127.0.0.1:8170/v1/catalog",{signal:AbortSignal.timeout(8000)}).then(async r=>{if(!r.ok||(await r.json()).setupRequired!==false)process.exit(1)},()=>process.exit(1))' >/dev/null 2>&1; }
waitready(){ local i; for i in {1..45}; do if catalog; then return 0; fi; sleep 2; done; return 1; }
probe(){
 # Prove the container's user can really use the share before anything moves.
 dc run --rm --no-deps -T live node -e '
  const fs=require("fs"),id=process.env.NAS_ID
  for(const d of ["/media","/library"])if(fs.readFileSync(d+"/.getlive-id","utf8")!==id)throw Error("Identity mismatch in "+d)
  fs.mkdirSync("/media/.workers",{recursive:true})
  for(const base of ["/media","/media/.workers"]){
   const p=base+"/.probe-"+process.pid
   fs.mkdirSync(p);fs.writeFileSync(p+"/a","x");fs.renameSync(p,p+".ok");fs.rmSync(p+".ok",{recursive:true})
  }
  fs.writeFileSync("/data/.probe","x");fs.rmSync("/data/.probe")
  for(const e of fs.readdirSync("/media",{withFileTypes:true}))fs.accessSync("/media/"+e.name,fs.constants.R_OK|(e.isDirectory()?fs.constants.W_OK|fs.constants.X_OK:0))'
}
backup(){
 local final
 [ -d "$SHARE/backups" ] && [ ! -L "$SHARE/backups" ] || fail 'Missing backups folder'
 final="$SHARE/backups/getlive-$(date +%Y%m%d-%H%M%S).db"
 # snapshot.mjs checks the copy's integrity before it sends it.
 dc exec -T live node --input-type=module < snapshot.mjs > "$final.partial" || { rm -f "$final.partial"; fail 'Backup failed'; }
 [ -s "$final.partial" ] || { rm -f "$final.partial"; fail 'Backup failed'; }
 mv "$final.partial" "$final"
 echo "Verified backup: $final"
}
case "${1:-}" in
 build)
  dc build live
  dc pull -q tunnel
  probe
  echo 'PASS: GET.live can read and write its folders on this NAS'
  ;;
 update)
  # Run from app.new, uploaded by update-nas.sh. The old code stays until the new one answers.
  [ "$(basename "$PWD")" = app.new ] && [ -f "$ROOT/app/nas.sh" ] || fail 'Use update-nas.sh on a Mac'
  if catalog; then backup; else echo 'GET.live is not answering, so no backup was made first'; fi
  docker tag getlive:nas getlive:previous
  restore(){
   trap - EXIT
   echo 'Update failed. Putting the previous version back.' >&2
   docker tag getlive:previous getlive:nas
   cd "$ROOT/app" && dc up -d --no-build live && waitready && echo 'The previous version is running again' >&2
   exit 1
  }
  trap restore EXIT
  dc build live
  probe
  dc up -d --no-build live
  waitready || { dc logs --tail 30 live >&2; fail 'The new version did not become ready'; }
  trap - EXIT
  rm -rf "$ROOT/app.old"
  mv "$ROOT/app" "$ROOT/app.old" && mv "$ROOT/app.new" "$ROOT/app"
  rm -rf "$ROOT/app.old"
  echo 'PASS: GET.live updated on this NAS'
  ;;
 start-app)
  [ -s "$ROOT/data/live.db" ] || fail 'No database yet. Run move-to-nas.sh switch on the M6.'
  dc up -d --no-build live
  waitready || { dc logs --tail 30 live >&2; fail 'GET.live did not become ready'; }
  echo 'PASS: GET.live is ready on this NAS'
  ;;
 start-tunnel) dc up -d --no-deps tunnel ;;
 stop) dc stop tunnel live ;;
 check)
  # Docker restarts a crashed app but not a frozen one. A stopped app stays stopped.
  dc ps --status running --services | grep -Fxq live || exit 0
  for try in 1 2 3; do if catalog; then exit 0; fi; sleep 10; done
  echo "$(date) GET.live not answering. Restarting it."
  dc restart live
  waitready || fail 'Still not answering after a restart'
  ;;
 backup)
  backup
  ;;
 tidy)
  # Old check-in files only: m4-1.pulse-<13 digits>. Shows the count unless told to delete.
  find_old(){ find "$SHARE/media/.workers" -maxdepth 1 -type f -mmin +10 -name 'm4-[12].pulse-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]' "$@"; }
  echo "Old check-in files: $(find_old -print | wc -l)"
  if [ "${2:-}" = delete ]; then find_old -delete; echo "Left: $(find_old -print | wc -l)"; fi
  ;;
 status)
  dc ps
  if catalog; then echo 'GET.live answering'; else echo 'GET.live NOT answering'; fi
  ;;
 *) fail 'Use build, update, start-app, start-tunnel, stop, check, backup, tidy [delete] or status' ;;
esac
