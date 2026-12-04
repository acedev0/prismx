# Security Policy

## Reporting a vulnerability

Please do not open a public issue for security problems.

Email **Acedevmc@gmail.com** with:

- what you found and where (file, endpoint, or setting)
- steps to reproduce, or a proof-of-concept
- the version/commit you tested

You will get a reply within a few days. Please give a reasonable window to ship a fix before disclosing publicly.

## What PrismX assumes

PrismX spawns `yt-dlp` and `ffmpeg` with arguments built from validated YouTube URLs only — user text is never passed to a shell. Still, treat these as trust boundaries:

- **The dashboard is admin-level access.** Anyone who can reach the port can download media, read your library and change settings. If the instance is public, always set `AUTH_USER` / `AUTH_PASS` and put it behind TLS (Caddy, nginx, Cloudflare Tunnel).
- **`data/` holds secrets** — `cookies.txt`, OAuth tokens, and `db.json`. Keep it out of backups you share, and never commit it. The app writes cookies with `0600` permissions.
- **`recordings/` is your media.** It is served through the API; deleting a job deletes the file.
- **Do not run the service as root.** The installer creates a normal `systemd` unit, but the process itself should own only `data/`, `recordings/`, `logs/` and `bin/`.

## Supported versions

Fixes land on `main`; only the latest release is supported.
