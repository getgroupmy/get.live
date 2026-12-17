#!/bin/bash
# Run on the MacBook with SSH config entries for all three hosts.
set -euo pipefail
primary=${PRIMARY:-mini}
for host in "$primary" "${SECOND:-mini2}" "${THIRD:-mini3}"; do
 ssh "$host" 'hostname; test "$(uname)" = Darwin'
done
ssh "$primary" 'cd ~/get.live && git pull --ff-only && bash operations.sh install'
for pair in "m4-1:${SECOND:-mini2}" "m4-2:${THIRD:-mini3}"; do
 host=${pair#*:}
 name=${pair%%:*}
 echo "Setting up $name on $host. Complete the GETLIVE mount in Finder on that Mac if prompted."
 ssh "$primary" 'cd ~/get.live && git archive HEAD operations.sh pool.mjs streams.mjs worker.mjs' |
 ssh "$host" "mkdir -p ~/.getlive-worker && cd ~/.getlive-worker && tar -xf - && bash operations.sh install-worker $name"
done
ssh "$primary" 'cd ~/get.live && bash operations.sh status'
ssh -t "$primary" 'cd ~/get.live && bash operations.sh publish'
