set -eu
export EDITOR_KEY=$(openssl rand -hex 32)
export ADMIN_KEY=$(openssl rand -hex 32) ORIGIN=http://127.0.0.1:8170 DATA=$(mktemp -d) MEDIA=$(mktemp -d)
ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=640x360:rate=24 -t 2 -c:v libx264 /tmp/test.mp4
export LIBRARY=$(mktemp -d) INGEST_KEY=$(openssl rand -hex 32)
if [ "${1:-}" != browser ]; then cp /tmp/test.mp4 "$LIBRARY/Library S01E03.mp4"; fi
node server.mjs &
pid=$!
trap 'kill "$pid"' EXIT
sleep 1
if [ "${1:-}" = browser ]; then python smoke.py; else node test.mjs; node extended.mjs; node studio-test.mjs; node chunk-test.mjs; node pulse-test.mjs; node pool-test.mjs; fi
if [ "${1:-}" != browser ]; then
  kill "$pid"
  wait "$pid" || true
  node server.mjs &
  pid=$!
  sleep 1
  node --input-type=module <<'JS'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const cookie=readFileSync(process.env.DATA+'/test-cookie','utf8')
const data=await (await fetch(process.env.ORIGIN+'/api',{headers:{cookie}})).json()
assert.equal(data.setupRequired,false)
assert.equal(data.name,'manager')
assert.equal(data.role,'admin')
console.log('Studio persistence after restart PASS')
JS
fi
