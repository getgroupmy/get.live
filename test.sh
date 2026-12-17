set -eu
export EDITOR_KEY=$(openssl rand -hex 32)
export ADMIN_KEY=$(openssl rand -hex 32) ORIGIN=http://127.0.0.1:8170 DATA=$(mktemp -d) MEDIA=$(mktemp -d)
node server.mjs &
pid=$!
trap 'kill $pid' EXIT
ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=640x360:rate=24 -t 2 -c:v libx264 /tmp/test.mp4
if [ "${1:-}" = browser ]; then python smoke.py; else node test.mjs; fi
