# GET.live

Single-node GET video library and Studio. Public viewing, search, featured titles, popular sorting, browser-local bookmarks, share links and moderated anonymous comments. Studio supports upload, preview, metadata, publishing, removal, basic view counters and recent actions. Editors can upload and edit drafts. Only admins publish, feature, delete and moderate. Channels and categories are text labels. Staff keys identify roles. Viewer and creator accounts have individual credentials.

## Local deployment

From a fresh checkout with Docker Compose, create .env once. Keep the three random keys in a password manager.

    umask 077
    printf 'ADMIN_KEY=%s\nEDITOR_KEY=%s\nINGEST_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env
    docker compose up -d --build
    docker compose ps

Open http://127.0.0.1:8170/admin on the host. Complete Create Super Admin using ADMIN_KEY, save the recovery code and upload an H.264 MP4 with optional AAC audio, edit the draft and select public. The first frame becomes the poster. Check playback and seeking in a signed-out browser at /. Studio sends files in 64 MiB parts, so a proxy body limit such as Cloudflare's 100 MB does not apply to the whole file. A failed part is retried up to five times. Studio shows a progress bar with megabytes sent, speed and time left, and refuses H.265 (HEVC) or other non-H.264 MP4s before uploading. Each title's encoding state and the worker currently encoding it update in Studio without a reload. A refreshed page starts the upload again. Up to four uploads can be in progress, and an abandoned upload is discarded after an hour. 2 GiB default MAX_BYTES. A single-request POST /upload with the whole file as the body still works for clients that stay under the proxy limit. Adaptive HLS becomes available after encoding. Use fast-start MP4 for quicker playback.

## Hosts and storage

- Mac mini or M4 Pro with a Linux container runtime. Prefer a wired Mac and keep the database volume local. Optionally mount the NAS first, share that directory with the container runtime and set MEDIA_PATH=/Volumes/GetLive in .env before first boot. Confirm the NAS is mounted and writable before each start. A missing mount can lead to writes on local disk.
- DS224+ with Container Manager. Use a Compose project from this checkout with .env in the project directory. Build locally on the NAS. Use named volumes or set MEDIA_PATH=/volume1/GetLive with write access for container UID 1000. Use DSM reverse proxy on the same host to reach loopback. Benchmark disk, upload link and simultaneous viewers before opening access.
- Only run one writer. Stop the service before backing up both volumes together. Restore both to the same point. Changing MEDIA_PATH does not migrate existing files. Never remove the volumes during upgrades.

## Publishing

Set ORIGIN=https://live.getcdn.link without a trailing slash and recreate the container. Map the hostname to the chosen HTTPS proxy or tunnel and route to http://127.0.0.1:8170 on that host. With GET.host, build the Dockerfile, configure the same secrets, persistent /data and /media mounts, and route internally to port 8170. Avoid exposing the port directly. Preserve Origin, Range and cookies. Disable shared caching, especially for authenticated requests. Restrict Studio and write endpoints to trusted staff where possible. Apply rate limits at the edge. The built-in login and comment throttles share a bucket for requests arriving from the same proxy. Test upload size, draft isolation, login and seeking through the actual domain.

## Accounts and programming

Register at /account with a lowercase username and a password of at least 12 characters. Use a separate admin browser session at /admin to promote, demote or block accounts. Changing access signs the account out. Creator uploads are private until a staff administrator publishes them. Channel subscriptions are free and follow the channel label. Use unique, stable channel names. Paid billing is outside this release.

Studio supports movies, shorts, videos and episodes. Set the series name, season and episode number to group episodes. On a watch page choose Subscribe or Add to playlist. Use the same playlist name to add more videos. Continue tracks playback every ten seconds and on pause. Saved is device-local.

## Folder imports and encoding

Set LIBRARY_PATH to an absolute read-only input directory before starting Compose. Keep it separate from MEDIA_PATH. Add finished files by atomic rename. Every five minutes, or when an admin clicks Scan library, the server recursively copies new compatible MP4 files into draft storage. Example filename: City Stories S02E03.mp4. Other names become movies. Only the source path is tracked. To retire an import, move the original outside the input directory before deleting the draft. Modified files at an existing path are skipped. Allow space for the original, the copy and all HLS variants.

The single software FFmpeg worker processes one queued title at a time. The default MAX_HEIGHT=2160 targets 360, 480, 720, 1080, 1440 and 2160 using the shorter source dimension. Set MAX_HEIGHT=720 on slower machines to begin testing. No upscaling. Worker state survives restarts. Refresh Studio to check status and retry failed jobs. The original MP4 remains playable during encoding. This release uses CPU encoding on one host. Do not run multiple instances against the database.

## Self-hosted live broadcast

Generate a unique INGEST_KEY with openssl rand -hex 32 if upgrading. Recreate the service after editing .env. Create a live draft, then copy its ingest path from Studio. Send a continuous H.264/AAC MPEG-TS body by HTTP POST. Example from a trusted encoder with INGEST_KEY exported securely and VIDEO_ID set to the draft UUID:

    ffmpeg -re -i show.mp4 -c:v libx264 -pix_fmt yuv420p -force_key_frames 'expr:gte(t,n_forced*2)' -c:a aac -f mpegts pipe:1 | curl --fail -X POST -H "Authorization: Bearer $INGEST_KEY" -H "Content-Type: video/mp2t" -T - "https://live.getcdn.link/ingest?id=$VIDEO_ID"

Configure the proxy to stream request bodies with buffering disabled, permit long requests and restrict ingest to trusted encoders. The key is shared by all broadcasts. Rotate it after any exposure. Preview after several keyframes and publish when ready. Live HLS uses a rolling eight-segment window and passes through the source quality. Stop the encoder to go offline. Return the listing to draft to hide it. An optional PLAYER_ORIGIN supplies an external fallback at /UUID/. No RTMP endpoint or live recording is included.

## Mobile and TV contract

Use the configured HTTPS origin. Register through the website. Native clients POST JSON {"name":"visitor","password":"your password"} to /v1/session without a browser Origin header. Store the returned token in secure storage. Send Authorization: Bearer TOKEN for authenticated calls. Sessions expire after eight hours or restart. POST /logout to revoke. GET /v1/catalog returns videos, follows, lists and progress. Each video has relative mp4 and hls paths when available. Prefer hls for adaptive playback. Public media requires no credentials. Use GET /poster?id=UUID for video artwork.

POST JSON to these paths with ?id=UUID. Successful writes return HTTP 200. Refresh the catalog after changes.

| Path | Body |
|---|---|
| /follow | {"remove":false} |
| /list | {"list":"Weekend","remove":false} |
| /progress | {"seconds":42.5} |
| /view | {} |
| /comment | {"body":"Great episode"} |

Set remove to true to unsubscribe or remove a playlist entry. Use zero seconds on completion. Native app binaries are separate projects.

## Verification

Node 24, FFmpeg, OpenSSL and a free local port 8170 are required. Run bash test.sh for disposable API tests. Run bash test.sh browser with Python Playwright and its Chromium installed for UI checks. No production data required. Before public rollout, review storage quotas, upload processing isolation, individual credentials, monitoring and recovery. Views are approximate playback events, not unique viewers.

Run node ladder.mjs to encode a synthetic 4K clip and probe all six HLS variants. Run node render.mjs for view template checks. For local non-Docker browser playback install hls.js@1.6.13 in the application directory. The Docker build installs it automatically.

## Studio authentication upgrade

Back up .env and the database volume before upgrading. Keep the same checkout and Docker Compose project. Run git pull --ff-only followed by bash mac-mini.sh. The migration adds tables on startup and retains existing accounts, titles and volumes. Never delete the volumes to reset authentication.

1. Open /admin. The first account requires ADMIN_KEY, a full name, a unique lowercase username, email and a password of 12–128 characters. Use a new username even if you already have a viewer account. Subsequent sign-ins accept username or email. Email is a login identifier only.
2. Save the one-time recovery code securely. Forgot password accepts the username or email and recovery code, resets authenticators, signs out existing sessions and generates a new code. Changing a password also rotates the recovery code. No email service is needed.
3. In Studio use Add staff account for additional admins, editors or moderators. Give each person their credentials privately. Have them change their password to rotate their recovery code. Administrators manage ordinary viewers and creators. Only the owner or emergency key can manage staff. The owner cannot be demoted. Login events appear under Recent activity.
4. Open /account to change passwords or configure account security. For TOTP enter the displayed secret into an authenticator, then confirm a six-digit code. Wait for the next code before signing in. Enabled TOTP applies to both passwords and passkeys. Passkeys require HTTPS, a compatible WebAuthn JSON browser and a valid domain. Enroll on the final domain, not a numeric IP. For native Node deployments install @simplewebauthn/server@13 alongside hls.js.
5. Remember me persists a revocable token for 30 days. Normal sessions last eight hours or until restart. Protect backups because they include authenticator secrets. Keep ADMIN_KEY offline as an emergency credential with full access independent of personal MFA. Keep the legacy EDITOR_KEY private or remove it when no longer needed. Staff can sign in with their credentials using /admin even if the standard viewer form is used elsewhere.
