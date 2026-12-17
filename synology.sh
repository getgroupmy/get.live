#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
root=/Volumes/GETLIVE
fail(){ echo "$*" >&2; exit 1; }
mounted(){
  local folder
  /sbin/mount | grep -Fq '@192.168.68.25/GETLIVE on /Volumes/GETLIVE (smbfs,' || fail "Mount smb://192.168.68.25/GETLIVE as /Volumes/GETLIVE first."
  for folder in media imports; do
    [ -d "$root/$folder" ] && [ ! -L "$root/$folder" ] || fail "Missing or unsafe $folder directory"
  done
}
mounted
[ -f .env ] && [ ! -L .env ] || fail "Run mac-mini.sh first."
export PATH="/Applications/OrbStack.app/Contents/MacOS/xbin:$PATH"
unset MEDIA_PATH LIBRARY_PATH NAS_ID
dc(){ docker compose -f compose.yaml --env-file .env "$@"; }
cid=$(dc ps -q live)
[ -n "$cid" ] || fail "Expected an existing running GET.live installation."
image=$(docker inspect -f '{{.Config.Image}}' "$cid")
case "$image" in ""|sha256:*|*@*) fail "Expected a Compose image tag."; esac
db=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$cid")
[ -n "$db" ] || fail "Expected a local database volume."
token=$(sed -n 's/^NAS_ID=//p' .env)
if [ -z "$token" ]; then
  if grep -Eq '^[[:space:]]*(MEDIA_PATH|LIBRARY_PATH|NAS_ID)=' .env; then fail "Custom storage already configured. Review .env locally before migrating."; fi
  dc exec -T live node -e 'for(const d of ["/media","/library"])if(require("fs").readdirSync(d).length)throw Error("Existing files in "+d+" need migration first")'
  echo "Checking both NAS identity files..."
  for folder in media imports; do
    mounted
    marker="$root/$folder/.getlive-id"
    [ ! -L "$marker" ] || fail "Invalid marker in $folder"
    if [ -e "$marker" ]; then
      [ -f "$marker" ] || fail "Invalid marker in $folder"
      existing=$(cat "$marker")
      [[ "$existing" =~ ^[a-f0-9]{32}$ ]] || fail "Invalid share marker in $folder"
      [ -z "$token" ] || [ "$existing" = "$token" ] || fail "Mismatched storage identity"
      token=$existing
    fi
  done
  if [ -z "$token" ]; then token=$(openssl rand -hex 16); fi
  for folder in media imports; do
    mounted
    marker="$root/$folder/.getlive-id"
    if [ ! -e "$marker" ]; then
      echo "Creating missing identity in $folder..."
      (set -C; printf '%s' "$token" > "$marker")
    fi
    [ "$(cat "$marker")" = "$token" ] || fail "Identity check failed in $folder"
  done
  first=yes
else
  grep -Fxq "MEDIA_PATH=$root/media" .env && grep -Fxq "LIBRARY_PATH=$root/imports" .env || fail "Unexpected paths."
  first=no
fi
[[ "$token" =~ ^[a-f0-9]{32}$ ]] || fail "Invalid NAS_ID"
mounted
# Resolve the Compose tag after building. The previous image ID may no longer exist.
dc build live
docker image inspect "$image" >/dev/null
mounted
probe=".getlive-probe-$(openssl rand -hex 12)"
echo "Testing OrbStack access to the two SMB folders..."
docker run --rm --pull=never --network none --mount "type=bind,src=$root/media,dst=/media" --mount "type=bind,src=$root/imports,dst=/library,readonly" "$image" node -e '
 const fs=require("fs")
 for(const d of ["/media","/library"])if(fs.readFileSync(d+"/.getlive-id","utf8")!==process.argv[1])throw Error("NAS identity mismatch")
 const p="/media/"+process.argv[2]
 fs.writeFileSync(p,process.argv[1],{flag:"wx"})
 fs.renameSync(p,p+".ok")
' "$token" "$probe"
mounted
[ "$(cat "$root/media/$probe.ok")" = "$token" ] || fail "Write test failed"
rm "$root/media/$probe.ok"
echo "PASS: Docker can read both NAS folders and write media."
mounted
if [ "$first" = yes ]; then
  backup=$(mktemp "$HOME/.getlive-before-nas.XXXXXX")
  cat .env > "$backup"
  echo "Private environment backup: $backup"
  dc stop live
  if ! docker run --rm --pull=never --network none --volumes-from "$cid:ro" "$image" node -e 'for(const d of ["/media","/library"])if(require("fs").readdirSync(d).length)process.exit(1)'; then
    dc start live
    fail "Local storage check failed. No settings changed."
  fi
  mounted
  printf '\nMEDIA_PATH=%s/media\nLIBRARY_PATH=%s/imports\nNAS_ID=%s\n' "$root" "$root" "$token" >> .env
fi
dc up -d --no-build --force-recreate live
new=$(dc ps -q live)
[ "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$new")" = "$db" ] || fail "Database volume changed."
for i in {1..30}; do
 if curl --max-time 3 -fsS http://127.0.0.1:8170/v1/catalog >/dev/null 2>&1; then
   dc exec -T live node -e 'const fs=require("fs");for(const d of ["/media","/library"])if(fs.readFileSync(d+"/.getlive-id","utf8")!==process.argv[1]||process.env.NAS_ID!==process.argv[1])process.exit(1)' "$token"
   mounted
   echo "PASS: Synology media and imports verified. Local database retained. API ready."
   exit 0
 fi
 sleep 2
done
fail "Service not ready. Check docker compose logs --tail 30 live."
