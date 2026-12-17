# GET.live

Single-node GET video library and Studio. Public viewing, search, featured titles, popular sorting, browser-local bookmarks, share links and moderated anonymous comments. Studio supports upload, preview, metadata, publishing, removal, basic view counters and recent actions. Editors can upload and edit drafts. Only admins publish, feature, delete and moderate. Channels and categories are text labels. Access keys identify roles, not individuals.

## Local deployment

From a fresh checkout with Docker Compose, create .env once. Keep the two random keys in a password manager.

    umask 077
    printf 'ADMIN_KEY=%s\nEDITOR_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env
    docker compose up -d --build
    docker compose ps

Open http://127.0.0.1:8170/admin on the host. Sign in with ADMIN_KEY, upload an H.264 MP4 with optional AAC audio, edit the draft and select public. The first frame becomes the poster. Check playback and seeking in a signed-out browser at /. One upload at a time, 2 GiB default MAX_BYTES. An upstream proxy can impose a smaller limit or shorter timeout. No resumable upload or adaptive transcoding. Use fast-start MP4 for quicker playback.

## Hosts and storage

- Mac mini or M4 Pro with a Linux container runtime. Prefer a wired Mac and keep the database volume local. Optionally mount the NAS first, share that directory with the container runtime and set MEDIA_PATH=/Volumes/GetLive in .env before first boot. Confirm the NAS is mounted and writable before each start. A missing mount can lead to writes on local disk.
- DS224+ with Container Manager. Use a Compose project from this checkout with .env in the project directory. Build locally on the NAS. Use named volumes or set MEDIA_PATH=/volume1/GetLive with write access for container UID 1000. Use DSM reverse proxy on the same host to reach loopback. Benchmark disk, upload link and simultaneous viewers before opening access.
- Only run one writer. Stop the service before backing up both volumes together. Restore both to the same point. Changing MEDIA_PATH does not migrate existing files. Never remove the volumes during upgrades.

## Publishing

Set ORIGIN=https://live.getcdn.link without a trailing slash and recreate the container. Map the hostname to the chosen HTTPS proxy or tunnel and route to http://127.0.0.1:8170 on that host. With GET.host, build the Dockerfile, configure the same secrets, persistent /data and /media mounts, and route internally to port 8170. Avoid exposing the port directly. Preserve Origin, Range and cookies. Disable shared caching, especially for authenticated requests. Restrict Studio and write endpoints to trusted staff where possible. Apply rate limits at the edge. The built-in login and comment throttles share a bucket for requests arriving from the same proxy. Test upload size, draft isolation, login and seeking through the actual domain.

## Optional live player

Set PLAYER_ORIGIN to a trusted HTTPS player origin, e.g. a separately hosted MediaMTX HLS player origin. Create a live title in Studio. Its preview URL contains the UUID. Configure the separate streaming service to serve an embeddable player at /UUID/ and send the encoder feed to that stream path using private publisher credentials. Verify playback before publishing. Return to draft when finished. Draft status only hides the listing. Secure the player and ingest separately. No ingest server, automatic live detection, recording or live chat is bundled.

## Verification

Node 24, FFmpeg, OpenSSL and a free local port 8170 are required. Run bash test.sh for disposable API tests. Run bash test.sh browser with Python Playwright and its Chromium installed for UI checks. No production data required. Before public rollout, review storage quotas, upload processing isolation, individual credentials, monitoring and recovery. Views are approximate playback events, not unique viewers.
