#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
fail(){ echo "$*" >&2; exit 1; }
[ "$(uname -s)" = Darwin ] || fail "Run this script in Terminal on your Mac mini."
command -v docker >/dev/null || fail "Install and open Docker Desktop or OrbStack, then rerun."
docker compose version >/dev/null || fail "Docker Compose v2 is required."
case "${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}" in
  unix://*) ;;
  *) fail "Select your local Docker context before installing." ;;
esac
docker info >/dev/null 2>&1 || fail "Start your Docker engine and wait for it to be ready."
[ -f compose.yaml ] && [ -f server.mjs ] || fail "Run from a complete get.live checkout."
umask 077
[ ! -L .env ] || fail "Refusing a symlink for .env."
if [ ! -e .env ]; then
  tmp=$(mktemp ./.env.XXXXXX)
  trap 'rm -f "$tmp"' EXIT
  for key in ADMIN_KEY EDITOR_KEY INGEST_KEY; do
    secret=$(openssl rand -hex 32)
    printf '%s=%s\n' "$key" "$secret" >> "$tmp"
  done
  printf 'MAX_HEIGHT=1080\nORIGIN=http://127.0.0.1:8170\n' >> "$tmp"
  ln "$tmp" .env
  rm "$tmp"
  trap - EXIT
  echo "Created private .env. Keep this file backed up."
else
  echo "Keeping existing .env."
fi
compose(){ docker compose -f compose.yaml --env-file .env "$@"; }
compose config --quiet
if [ -z "$(compose ps -q live)" ] && /usr/sbin/lsof -nP -iTCP:8170 -sTCP:LISTEN >/dev/null 2>&1; then
  fail "Port 8170 is busy. No services were stopped."
fi
compose up -d --build
base=http://127.0.0.1:8170
ready=no
for i in {1..60}; do
  if curl -fsS --max-time 3 "$base/v1/catalog" >/dev/null 2>&1; then ready=yes; break; fi
  sleep 2
done
[ "$ready" = yes ] || fail "Startup timed out. Check docker compose logs --tail 50 live"
compose exec -T live node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import {accessSync,constants} from 'node:fs'
import {execFileSync} from 'node:child_process'
const base='http://127.0.0.1:8170'
const origin=process.env.ORIGIN
for(const folder of [process.env.MEDIA,process.env.DATA])accessSync(folder,constants.W_OK)
execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=s=320x180','-frames:v','1','-c:v','libx264','-f','null','-'])
assert((await (await fetch(base+'/hls.js')).text()).length>10000,'Missing HLS browser player')
const headers={origin}
const login=await fetch(base+'/login',{method:'POST',headers,body:JSON.stringify({key:process.env.ADMIN_KEY})})
assert(login.ok,'Studio authentication failed')
headers.cookie=login.headers.get('set-cookie').split(';')[0]
try{
  const api=await (await fetch(base+'/api',{headers})).json()
  assert.equal(api.role,'admin')
}finally{await fetch(base+'/logout',{method:'POST',headers})}
console.log('PASS: storage, FFmpeg, HLS player and Studio authentication.')
JS
compose ps
origin=$(compose exec -T live printenv ORIGIN)
if [ "$origin" = "$base" ]; then
  echo "GET.live is ready at $base/admin"
  echo "Copy the Studio key locally with: docker compose exec -T live printenv ADMIN_KEY | tr -d '\\n' | pbcopy"
  open "$base/admin"
else
  echo "Existing ORIGIN preserved. Verify Studio through your configured reverse proxy."
fi
