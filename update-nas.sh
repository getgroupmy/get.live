#!/bin/bash
# Installs the latest main on the Synology. Run on any Mac, in a get.live checkout.
# NAS=user@192.168.68.25 selects the login. The default is the ssh host "nas".
set -euo pipefail
cd "$(dirname "$0")"
fail(){ echo "$*" >&2; exit 1; }
nas="${NAS:-nas}" root=/volume1/docker/getlive
[ "$(git branch --show-current)" = main ] || fail 'Switch to the main branch first'
git diff --quiet HEAD || fail 'Commit or discard local changes first'
before=$(git rev-parse HEAD)
git pull -q --ff-only origin main
# The pull may have changed this script. Start again with the new one.
if [ "$(git rev-parse HEAD)" != "$before" ] && [ -z "${UPDATED:-}" ]; then UPDATED=1 exec bash update-nas.sh; fi
# One login is shared by both steps.
dir=$(mktemp -d /tmp/getlive.XXXXXX)
share=(-o ControlMaster=auto -o "ControlPath=$dir/s" -o ControlPersist=60)
trap 'ssh "${share[@]}" -O exit "$nas" 2>/dev/null || true; rm -rf "$dir"' EXIT
echo "Sending $(git log -1 --format='%h %s')"
git archive HEAD | ssh "${share[@]}" "$nas" "umask 077; test -s $root/env && rm -rf $root/app.new && mkdir $root/app.new && tar xf - -C $root/app.new"
ssh "${share[@]}" -t "$nas" "sudo bash $root/app.new/nas.sh update"
for i in {1..15}; do
 if curl -fsS --max-time 8 https://live.getcdn.link/v1/catalog 2>/dev/null | grep -F '"setupRequired":false' >/dev/null; then echo 'PASS: https://live.getcdn.link is answering'; exit 0; fi
 sleep 4
done
fail 'Updated, but the public site is not answering yet. Check the tunnel: sudo bash nas.sh status'
