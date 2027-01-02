# GET.live Mac operations

## Before installation

Run from the MacBook with working SSH host entries mini (M6), mini2 and mini3 (two separate Apple silicon Macs). For shell-only aliases use the actual SSH hosts via PRIMARY, SECOND and THIRD. Confirm the host keys. Each Mac needs a logged-in graphical user, Homebrew and access to smb://192.168.68.25/GETLIVE. Connect once using Finder, remember the SMB password in Keychain and allow network volume access for the tools if prompted. Keep the machines awake and set the correct time. Keep FileVault enabled. After a cold boot, unlock and sign in on each host. LaunchAgents run in the signed-in user's GUI session.

Keep the M6 checkout at ~/get.live. Finish the Synology migration and create the Super Admin first. Make sure /Volumes/GETLIVE/backups is private to the database administrator. Backups contain password hashes, MFA seeds and account details. Enable NAS encryption and protect the backup share with access controls. The workers require read/write access to media only. Use trusted workers and restrict the .workers queue and media tree to those machines. Keep a separate private copy of .env. Do not commit credentials.

## Installation

Run on the MacBook. This installs Homebrew dependencies as needed and briefly recreates the M6 service. It also grants the trusted main branch automated deployment rights on the M6. Protect main and restrict write access before enabling it.

    ssh mini 'cd ~/get.live && git pull --ff-only && cat macbook.sh' 

Use the command above only to review. For execution use a file with no Git console output mixed in.

    ssh mini 'cd ~/get.live && git pull --ff-only >&2 && cat macbook.sh' > ~/getlive-install.sh && bash ~/getlive-install.sh

The worker copy uses git archive and does not include .env or Cloudflare credentials. Re-run to update worker code after a protocol change. The final step prompts for Cloudflare authorization on first use. Select getcdn.link. Never share the login link, certificate or tunnel credentials. Do not authorize an unrelated zone. A dedicated getlive-m6 tunnel and a single DNS route for live.getcdn.link are created. Existing DNS records are not overwritten. The public route serves the website, media, API and Studio. Setup requires a provisioned Super Admin. Protect the emergency key, enable MFA and apply edge rate limits. Confirm the applicable Cloudflare video delivery plan before streaming. A successful public API check does not establish video entitlement or upload limits. Configure bypass caching for private content.

## Operation

- The M6 supervisor checks the SMB mount and marker and the catalog once a minute. It attempts a Keychain mount, starts OrbStack and recovers the container when needed. Login prompts, stale SMB mounts, locked Keychain, sleep and OS access controls can require intervention. Verify recovery with a controlled login test.
- The supervisor makes an immediate verified SQLite backup at install, daily after 03:00 local time and before automatic releases. It verifies integrity and compares the NAS copy with the local snapshot. No retention purge. Monitor free space. Originals, video output and .env require separate backups.
- On the M6 the supervisor polls GitHub main every five minutes with noninteractive Git authentication. It refuses diverged history or tracked edits. No webhook or public runner is required. A failed build leaves the existing service running. A failed health check after deployment needs investigation. No automatic database downgrade. A deployment can interrupt streams. Check ~/.getlive-ops/supervise.log for authentication and build failures.
- The M4s use native Node and CPU libx264. Each processes one VOD title at a time. The M6 handles overflow, live streams and all database updates. Workers send signed check-ins to https://live.getcdn.link/worker/beat, with one small heartbeat file each on the NAS as a fallback. Heartbeats expire after 60 seconds. Unfinished leases are requeued on restart or worker loss. Staging folders use unique IDs on the NAS. Monitor for abandoned staging files after crashes. Upload two MP4 drafts together and refresh Studio to verify both workers. This is video-level parallelism, not splitting one title across machines.
- Use bash operations.sh status on the M6. Run bash operations.sh backup to make an extra snapshot. Retry publication alone with bash operations.sh publish. After publication sign in at https://live.getcdn.link/admin because ORIGIN changes. Use the same hostname for passkeys. Check ~/.getlive-ops/tunnel.log and the corresponding m4-1.log or m4-2.log on each worker.

## Recovery

Stop a job on its host using launchctl bootout "gui/$(id -u)/link.getcdn.live.supervise" and replace supervise with tunnel, m4-1 or m4-2 as appropriate. Remove the corresponding plist from ~/Library/LaunchAgents to keep it disabled at login. Removing the public route in Cloudflare and stopping the tunnel prevents public access. Restore the previous ORIGIN and run docker compose up -d live to return to local use.

For a database restore stop the supervisor and the live service. Verify the chosen snapshot with sqlite3 FILE 'PRAGMA integrity_check;' and recover to a separate Docker volume first. Use a matching app version and media snapshot. Keep the original volume intact until the restored data has been checked. Never use docker compose down -v for an upgrade.

## Running on the Synology

GET.live and its Cloudflare tunnel can run in Container Manager on the NAS, with media as a local folder. The NAS converts videos itself, slowly, so no Mac needs the SMB login. To have videos wait for the M4 workers instead, run prepare with LOCAL_ENCODE=0 and keep those workers installed. A video that fails twice is then marked failed. Reserve the NAS address in the router. A second device using it makes GET.live drop out.

Needs: Container Manager, SSH turned on in DSM (LAN or Tailscale only, never forwarded from the internet), and a DSM administrator with read and write access to GETLIVE and docker. On the M6, in ~/get.live:

    NAS=kabeer@192.168.68.25 bash move-to-nas.sh prepare
    NAS=kabeer@192.168.68.25 bash move-to-nas.sh switch

prepare builds and tests the NAS copy without touching the live site. switch takes the site offline for a minute or two, copies the database, checks it, and returns to the M6 by itself if anything fails. The same tunnel is reused, so DNS does not change. back returns to the M6 later with the database as it was at the switch. Anything added after the switch stays only in the NAS copy and its backup.

After the switch, do not run operations.sh install, recover or publish on the M6, or macbook.sh. They would start the M6 copy again. Updates are no longer automatic. To install the latest main, run this on any Mac that can reach the NAS and GitHub. It needs no files from the M6:

    cd ~/get.live && bash update-nas.sh

It backs up the database, builds the new version, and returns to the previous one if the new one does not answer. Settings, database and videos on the NAS are not replaced. NAS=user@192.168.68.25 selects another login.

In DSM, Control Panel, Task Scheduler, add two tasks that run as root:

    every 5 minutes   bash /volume1/docker/getlive/app/nas.sh check
    daily at 03:00    bash /volume1/docker/getlive/app/nas.sh backup

The database and its backups are then on the same NAS. Copy GETLIVE/backups and /volume1/docker/getlive/env somewhere else as well. Both hold secrets.

nas.sh tidy counts old worker check-in files and nas.sh tidy delete removes them.
