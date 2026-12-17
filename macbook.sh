#!/bin/bash
# Run on the MacBook. Optional: bash macbook.sh m4-2 user@host
set -euo pipefail
primary=${PRIMARY:-mini}
mode=${1:-all}
case "$mode" in
 all) ssh "$primary" 'cd ~/get.live && git pull --ff-only && bash operations.sh install' ;;
 m4-1|m4-2) ;;
 *) echo 'Expected all, m4-1 or m4-2' >&2; exit 2 ;;
esac
pending=0
for pair in "m4-1:${SECOND:-mini2}" "m4-2:${THIRD:-mini3}"; do
 name=${pair%%:*}
 host=${pair#*:}
 if [ "$mode" != all ]; then
   [ "$mode" = "$name" ] || continue
   host=${2:-$host}
 fi
 echo "Checking $name on $host"
 if ! ssh -o ConnectTimeout=8 "$host" 'hostname && test "$(uname)" = Darwin'; then
   echo "Pending: $name. Check SSH hostname $host." >&2
   pending=1
   continue
 fi
 echo "Setting up $name. Complete the GETLIVE mount in Finder on $host if prompted."
 if ! ssh "$primary" 'cd ~/get.live && git archive HEAD operations.sh pool.mjs streams.mjs worker.mjs' |
   ssh "$host" "mkdir -p ~/.getlive-worker && cd ~/.getlive-worker && tar -xf - && bash operations.sh install-worker $name"; then
   echo "Pending: $name installation failed on $host." >&2
   pending=1
 fi
done
ssh "$primary" 'cd ~/get.live && bash operations.sh status'
if [ "$mode" = all ]; then
 ssh -t "$primary" 'cd ~/get.live && bash operations.sh publish'
fi
if [ "$pending" = 1 ]; then
 echo "Incomplete workers can be retried separately with bash ~/getlive-install.sh m4-2 user@host (or m4-1)." >&2
 exit 1
fi
