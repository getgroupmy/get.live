#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
repo=$PWD
export PATH="/opt/homebrew/bin:/usr/local/bin:/Applications/OrbStack.app/Contents/MacOS/bin:/Applications/OrbStack.app/Contents/MacOS/xbin:$PATH"
state="$HOME/.getlive-ops"
mkdir -p "$state"
chmod 700 "$state"
nas=/Volumes/GETLIVE
base=http://127.0.0.1:8170
fail(){ echo "$*" >&2; exit 1; }
mounted(){ /sbin/mount | grep -F '@192.168.68.25/GETLIVE on /Volumes/GETLIVE (smbfs,' >/dev/null; }
ensure(){
 if ! mounted; then
  echo "$(date) Waiting for Synology GETLIVE"
  for attempt in {1..20}; do
   mounted && break
   if /usr/bin/nc -z -G 2 192.168.68.25 445 >/dev/null 2>&1; then
    /usr/bin/open -g 'smb://192.168.68.25/GETLIVE' || true
    break
   fi
   sleep 2
  done
  for attempt in {1..20}; do mounted && break; sleep 2; done
 fi
 mounted || fail "GETLIVE SMB unavailable. Open smb://192.168.68.25/GETLIVE and save the login in Keychain."
 local marker
 [ ! -L "$nas/media" ] || fail "Unexpected media symlink"
 marker=$(cat "$nas/media/.getlive-id") || fail "Cannot read media identity. Check Network Volumes access and SMB permissions."
 [ "$marker" = "$NAS_ID" ] || fail "Wrong media share"
}
mainhost(){
 NAS_ID=$(sed -n 's/^NAS_ID=//p' .env)
 [[ "$NAS_ID" =~ ^[a-f0-9]{32}$ ]] || fail "Complete synology.sh first"
 grep -Fxq "MEDIA_PATH=$nas/media" .env && grep -Fxq "LIBRARY_PATH=$nas/imports" .env || fail 'Unexpected storage paths'
 ensure
 [ "$(cat "$nas/imports/.getlive-id")" = "$NAS_ID" ] || fail "Wrong imports share"
 if ! docker info >/dev/null 2>&1; then
  echo "$(date) Waiting for OrbStack"
  /usr/bin/open -g -a OrbStack || true
  for attempt in {1..30}; do
   if [ "$attempt" -eq 5 ]; then orb start || true; fi
   if docker info >/dev/null 2>&1; then return 0; fi
   sleep 2
  done
  fail "OrbStack unavailable. Check its desktop startup and Docker context."
 fi
}
healthy(){
 local result rc=0
 result=$(curl -s --max-time 5 -o /dev/null -w 'HTTP %{http_code} in %{time_total}s' "$base/v1/catalog") || rc=$?
 if [ "$rc" -eq 0 ] && [[ "$result" == "HTTP 200 "* ]]; then return 0; fi
 echo "$(date) Local catalog failed: curl=$rc $result" >&2
 return 1
}
waitready(){
 for i in {1..45}; do if healthy; then return 0; fi; sleep 2; done
 return 1
}
backup(){
 local target="$nas/backups" tmp final
 ensure
 [ -d "$target" ] && [ ! -L "$target" ] || fail "Invalid backups directory"
 tmp=$(mktemp "$state/snapshot.XXXXXX")
 final="$target/getlive-$(date +%Y%m%d-%H%M%S)-$(openssl rand -hex 4).db"
 if ! docker compose exec -T live node --input-type=module < snapshot.mjs > "$tmp"; then rm -f "$tmp"; fail "SQLite snapshot failed"; fi
 [ -s "$tmp" ] && [ "$(sqlite3 "$tmp" 'PRAGMA integrity_check;')" = ok ] || fail "Invalid backup"
 ensure
 cp "$tmp" "$final.partial"
 cmp "$tmp" "$final.partial"
 mv "$final.partial" "$final"
 rm "$tmp"
 date +%F > "$state/last-backup"
 echo "Verified backup: $final"
}
service_app(){
 local app="$1" role="$2" title="GET.live Worker" purpose="Read and encode GET.live media and write worker status on Synology GETLIVE."
 if [ "$role" = supervise ]; then
  title="GET.live Supervisor"
  purpose="Verify Synology GETLIVE storage and save database backups before deployment and on schedule."
 fi
 if [ -x "$app/Contents/MacOS/GetLiveWorker" ] && /usr/bin/codesign --verify "$app"; then return 0; fi
 mkdir -p "$app/Contents/MacOS"
 cat > "$app/Contents/Info.plist" <<INFO
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>link.getcdn.live.worker.$role</string>
<key>CFBundleExecutable</key><string>GetLiveWorker</string>
<key>CFBundleName</key><string>$title</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
<key>NSNetworkVolumesUsageDescription</key><string>$purpose</string>
</dict></plist>
INFO
 /usr/bin/xcrun clang -fobjc-arc -framework Cocoa -x objective-c -o "$app/Contents/MacOS/GetLiveWorker" - <<'OBJC'
#import <Cocoa/Cocoa.h>
int main(void) {
 @autoreleasepool {
  [NSApplication sharedApplication];
  NSString *role = NSBundle.mainBundle.bundleIdentifier.pathExtension;
  NSString *home = NSHomeDirectory();
  NSString *path = [home stringByAppendingFormat:@"/.getlive-ops/%@.log", role];
  NSFileHandle *logFile = [NSFileHandle fileHandleForWritingAtPath:path];
  if (!logFile) return 1;
  [logFile seekToEndOfFile];
  NSTask *task = [NSTask new];
  task.executableURL = [NSURL fileURLWithPath:@"/bin/bash"];
  NSString *script = [role isEqualToString:@"supervise"] ? @"/get.live/operations.sh" : @"/.getlive-worker/operations.sh";
  task.arguments = @[[home stringByAppendingString:script], role];
  task.standardOutput = logFile;
  task.standardError = logFile;
  task.standardInput = [NSFileHandle fileHandleWithNullDevice];
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT,0), ^{
   // Request access as the app. The script still validates the mount and ID.
   [[NSFileHandle fileHandleForReadingAtPath:@"/Volumes/GETLIVE/media/.getlive-id"] closeFile];
   NSError *err = nil;
   if ([task launchAndReturnError:&err]) [task waitUntilExit];
   else [logFile writeData:[err.description dataUsingEncoding:NSUTF8StringEncoding]];
   dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
  });
  [NSApp run];
 }
 return 0;
}
OBJC
 /usr/bin/codesign --force --sign - "$app"
}
agent(){
 local label="link.getcdn.live.$1" file="$HOME/Library/LaunchAgents/link.getcdn.live.$1.plist"
 mkdir -p "$HOME/Library/LaunchAgents"
 [[ "$repo$state" != *'&'* && "$repo$state" != *'<'* ]] || fail 'Unsupported path'
 local args="<string>/bin/bash</string><string>$repo/operations.sh</string><string>$1</string>"
 if [[ "$1" = m4-[12] || "$1" = supervise ]]; then
  local app="$state/GET.live Worker $1.app"
  if [ "$1" = supervise ]; then
   [ "$repo" -ef "$HOME/get.live" ] || fail 'Run supervisor from ~/get.live'
   app="$state/GET.live Supervisor.app"
  fi
  touch "$state/$1.log"
  service_app "$app" "$1"
  args="<string>/usr/bin/open</string><string>-W</string><string>$app</string>"
  echo "Approve GET.live network access on this Mac's desktop if prompted."
 fi
 cat > "$file" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array>$args</array>
<key>RunAtLoad</key><true/><key>StartInterval</key><integer>60</integer>
<key>StandardOutPath</key><string>$state/$1.log</string>
<key>StandardErrorPath</key><string>$state/$1.log</string>
</dict></plist>
PLIST
 plutil -lint "$file"
 local domain="gui/$(id -u)"
 launchctl print "$domain" >/dev/null || fail "Sign in to the Mac desktop first"
 launchctl bootout "$domain/$label" 2>/dev/null || true
 launchctl bootstrap "$domain" "$file"
}
workers(){
 export NAS_ID=$(cat "$state/id")
 [[ "$NAS_ID" =~ ^[a-f0-9]{32}$ ]] || fail 'Missing NAS identity'
 ensure
 [ -d "$nas/media/.workers" ] || fail 'Start the M6 first'
 exec node worker.mjs "$1"
}
deploy(){
 export GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes'
 [[ "$(git branch --show-current)" = main ]] || fail 'Expected main branch'
 case "$(git remote get-url origin)" in
   https://github.com/getgroupmy/get.live|https://github.com/getgroupmy/get.live.git|git@github.com:getgroupmy/get.live.git) ;;
   *) fail 'Check the getgroupmy/get.live Git remote' ;;
 esac
 git diff --quiet && git diff --cached --quiet || fail 'Tracked changes present. Skipping automatic update.'
 git fetch -q origin main
 local rev=$(git rev-parse FETCH_HEAD)
 git merge-base --is-ancestor HEAD "$rev" || fail 'Non-fast-forward refused'
 if [ "$(cat "$state/deployed" 2>/dev/null || true)" = "$rev" ]; then return; fi
 backup
 git merge --ff-only "$rev"
 docker compose build live
 ensure
 docker compose up -d --no-build live
 waitready || fail 'New version failed health check. Inspect docker compose logs live.'
 echo "$rev" > "$state/deployed"
 echo "Deployed $rev"
}
recover_local(){
 if healthy; then return 0; fi
 if docker compose ps --status running --services | grep -Fxq live; then
  for retry in 1 2; do
   sleep 3
   if healthy; then
    echo "$(date) Catalog recovered without container changes"
    return 0
   fi
  done
  echo "$(date) Container running but catalog unavailable. Waiting for recovery."
  if waitready; then return 0; fi
 else
  echo "$(date) Starting GET.live"
  if docker compose up -d --no-build live && waitready; then return 0; fi
 fi
 mainhost
 healthy && return 0
 echo "$(date) Restoring container with verified NAS mounts"
 docker compose up -d --no-build --force-recreate live
 waitready || fail 'GET.live unavailable. Check docker compose logs live.'
}
ensure_tunnel(){
 [ -s "$state/tunnel-id" ] && [ -s "$state/tunnel.yml" ] || return 0
 local service="gui/$(id -u)/link.getcdn.live.tunnel"
 if ! launchctl print "$service" >/dev/null 2>&1; then
  agent tunnel
 elif ! launchctl print "$service" | grep -E '^[[:space:]]*state = running' >/dev/null; then
  launchctl kickstart "$service" || echo 'Check tunnel.log' >&2
 fi
}
case "${1:-}" in
 recover)
  launchctl print "gui/$(id -u)" >/dev/null 2>&1 || fail 'Sign in at the M6 desktop first, then retry.'
  mainhost
  recover_local
  echo 'PASS local API and Synology'
  ensure_tunnel
  agent supervise
  if [ -s "$state/tunnel-id" ]; then
   for attempt in {1..12}; do
    if curl -fsS --max-time 5 https://live.getcdn.link/v1/catalog 2>/dev/null | grep -F '"setupRequired":false' >/dev/null; then
     echo 'PASS public catalog'
     exit 0
    fi
    sleep 3
   done
   fail 'Local API recovered. Public catalog unavailable. Inspect tunnel.log.'
  fi
  ;;

 install)
  mainhost
  healthy || fail 'Start GET.live before installing automation'
  backup
  if grep -q '^WORKER_POOL=' .env; then sed -i '' 's/^WORKER_POOL=.*/WORKER_POOL=1/' .env; else printf '\nWORKER_POOL=1\n' >> .env; fi
  docker compose up -d --build live
  waitready || fail 'Service did not become ready'
  git rev-parse HEAD > "$state/deployed"
  agent supervise
  echo "M6 automation installed"
  ;;
 repair-supervisor)
  mainhost
  recover_local
  rm -f "$state/supervisor-ok"
  touch "$state/check-backup"
  echo 0 > "$state/poll"
  stamp=$(mktemp "$state/check.XXXXXX")
  trap 'rm -f "$stamp"' EXIT
  agent supervise
  for i in {1..120}; do
   if [ "$state/supervisor-ok" -nt "$stamp" ]; then
    echo "PASS: Background NAS access, backup and Git update check succeeded"
    exit 0
   fi
   sleep 2
  done
  fail "Supervisor unverified. Check $state/supervise.log"
  ;;
 supervise)
  mainhost
  recover_local
  ensure_tunnel
  if [ "$(date +%H)" -ge 3 ] && [ "$(cat "$state/last-backup" 2>/dev/null || true)" != "$(date +%F)" ]; then backup; fi
  if [ -f "$state/check-backup" ]; then
   backup
   rm -f "$state/check-backup"
  fi
  now=$(date +%s)
  if [ $((now-$(cat "$state/poll" 2>/dev/null || echo 0))) -ge 300 ]; then
   echo "$now" > "$state/poll"
   deploy
   touch "$state/supervisor-ok"
  fi
  ;;
 pulses)
  mainhost
  docker compose exec -T live node -e '
   const fs=require("fs"),beat=require("./pool.mjs").heartbeat, last={}
   let count=0
   function sample(){
    for(const name of ["m4-1","m4-2"]){
     try{
      const {at,key}=(beat?beat("/media/.workers",name):JSON.parse(fs.readFileSync("/media/.workers/"+name+".heartbeat")))
      const age=Math.round((Date.now()-at)/1000)
      console.log(name,"age",age+"s",count?(at>last[name]?"advanced":"unchanged"):"baseline",key?"busy":"idle")
      last[name]=at
     }catch(e){console.log(name,e.code||"invalid heartbeat")}
    }
    if(++count<7)setTimeout(sample,15000)
   }
   sample()'
  ;;
 status)
  mainhost
  docker compose ps
  docker compose exec -T live node -e 'const fs=require("fs"),beat=require("./pool.mjs").heartbeat;for(const name of ["m4-1","m4-2"]){try{const x=(beat?beat("/media/.workers",name):JSON.parse(fs.readFileSync("/media/.workers/"+name+".heartbeat")));console.log(name,Math.abs(Date.now()-x.at)<60000?"online":"stale")}catch{console.log(name,"no heartbeat")}}'
  echo "Last verified snapshot date: $(cat "$state/last-backup" 2>/dev/null || echo none)"
  ;;
 backup) mainhost; backup ;;
 install-worker)
  case "$2" in m4-1|m4-2) ;; *) fail 'Choose m4-1 or m4-2';; esac
  command -v brew >/dev/null || fail 'Install Homebrew on this Mac first'
  command -v node >/dev/null || brew install node
  command -v ffmpeg >/dev/null || brew install ffmpeg
  node -e 'if(+process.versions.node.split(".")[0]<20)process.exit(1)'
  ffmpeg -hide_banner -encoders 2>/dev/null | grep ' libx264 ' >/dev/null || fail 'Need FFmpeg with libx264'
  if ! mounted; then open smb://192.168.68.25/GETLIVE; fi
  for i in {1..60}; do if mounted; then break; fi; sleep 2; done
  mounted || fail 'Mount GETLIVE in Finder and retry'
  NAS_ID=$(cat "$nas/media/.getlive-id")
  [[ "$NAS_ID" =~ ^[a-f0-9]{32}$ ]] || fail 'Unexpected NAS identity'
  ensure
  [ -w "$nas/media/.workers" ] || fail 'Missing queue access'
  printf '%s' "$NAS_ID" > "$state/id"
  # open -W may leave a previous app instance running after bootout.
  # Only replace this user's idle GET.live process for the selected slot.
  if pgrep -u "$(id -u)" -f "(^|/)node worker[.]mjs $2$" >/dev/null; then
   pid=$(pgrep -u "$(id -u)" -f "(^|/)node worker[.]mjs $2$")
   [[ "$pid" =~ ^[0-9]+$ ]] || fail "Multiple worker processes. Inspect before updating."
   /usr/sbin/lsof -a -p "$pid" -d cwd -Fn | grep -Fx "n$repo" >/dev/null || fail "Could not verify worker directory"
   [ ! -e "$nas/media/.workers/$2.job" ] || fail 'Worker assigned a job. Retry when idle.'
   launchctl bootout "gui/$(id -u)/link.getcdn.live.$2" 2>/dev/null || true
   kill -TERM "$pid" 2>/dev/null || true
   sleep 3
  fi
  agent "$2"
  for i in {1..90}; do
   if node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1]));process.exit(Math.abs(Date.now()-b.at)<15000?0:1)' "$nas/media/.workers/$2.heartbeat" 2>/dev/null; then
    echo "PASS: $2 online"
    exit 0
   fi
   sleep 2
  done
  fail "No worker heartbeat. Check $state/$2.log"
  ;;
 m4-1|m4-2) workers "$1" ;;
 tunnel) exec cloudflared tunnel --config "$state/tunnel.yml" run "$(cat "$state/tunnel-id")" ;;
 publish) source ./publish.sh ;;
 *) fail 'Use install, backup, install-worker m4-1, install-worker m4-2 or publish' ;;
esac
