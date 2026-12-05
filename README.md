<p align="center">
  <img src="assets/prismx-logo.svg" width="120" alt="PrismX logo">
</p>

<h1 align="center">PrismX</h1>

<p align="center">
  A self-hosted YouTube studio for your own VPS.<br>
  Download anything at any resolution, rip MP3-only, expand playlists, paste a hundred links<br>
  and collect one ZIP — and record live streams automatically.
</p>

<p align="center">
  <img alt="Release" src="https://img.shields.io/badge/Release-v3.0.0-7c5cff?style=flat-square">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=node.js&logoColor=white">
  <img alt="Express" src="https://img.shields.io/badge/Express-4-000000?style=flat-square&logo=express&logoColor=white">
  <img alt="yt-dlp" src="https://img.shields.io/badge/yt--dlp-auto--provisioned-ff385f?style=flat-square&logo=youtube&logoColor=white">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-ready-2496ED?style=flat-square&logo=docker&logoColor=white">
  <img alt="Platform" src="https://img.shields.io/badge/Platform-Ubuntu%20%7C%20Debian%20%7C%20AlmaLinux%20%7C%20Rocky-FCC624?style=flat-square&logo=linux&logoColor=black">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-42c98b?style=flat-square">
</p>

<p align="center">
  <strong>Made by Ace</strong> · <a href="https://t.me/Aceddev">@Aceddev</a> · <a href="mailto:Acedevmc@gmail.com">Acedevmc@gmail.com</a>
</p>

<p align="center">
  <img src="assets/prismx-banner.svg" alt="PrismX — any quality, MP3, playlists, bulk ZIP, live recording" width="100%">
</p>

<p align="center">
  <a href="#one-line-vps-install"><img alt="Install on a VPS" src="https://img.shields.io/badge/Install_on-VPS-42d39b?style=for-the-badge&logo=linux&logoColor=white"></a>
  <a href="#docker"><img alt="Run with Docker" src="https://img.shields.io/badge/Run_with-Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white"></a>
  <a href="https://github.com/acedev0/prismx/archive/refs/heads/main.zip"><img alt="Download ZIP" src="https://img.shields.io/badge/Download-ZIP-43a3ff?style=for-the-badge&logo=github&logoColor=white"></a>
  <a href="https://github.com/acedev0/prismx/fork"><img alt="Fork PrismX" src="https://img.shields.io/badge/Fork-PrismX-b277ff?style=for-the-badge&logo=github&logoColor=white"></a>
</p>

PrismX turns any VPS into a private download station with a live dashboard. Paste a link and it detects what it is — live stream, scheduled premiere, normal video, Short or playlist — then lists exactly the resolutions that video exposes. Everything is written to your own disk, streamed back to your browser, and can be bundled into a ZIP. No accounts, no cloud, no telemetry.

> [!IMPORTANT]
> Use PrismX only for media you own or are explicitly allowed to store. It does not bypass memberships, purchases, DRM or copyright, and it is not affiliated with YouTube.

## One-line VPS install

Run as `root` on Ubuntu, Debian, AlmaLinux, Rocky Linux, CentOS or Fedora:

```bash
bash <(curl -Ls https://raw.githubusercontent.com/acedev0/prismx/main/install.sh)
```

The script detects the OS, installs git, ffmpeg and Node.js 20+, asks for a port (it refuses one already in use), an optional dashboard login, and a bind address, then creates an auto-restarting `systemd` service named `prismx` and prints the URL.

```text
 ──────────────────────────────────────────────────────────────
   PrismX // VPS SETUP
 ──────────────────────────────────────────────────────────────
  ▸ Detected Ubuntu 24.04.5 LTS (apt)
  ✓ Port 8137 is free
  ✓ Node v22.23.5 · ffmpeg version 6.1.1
  ✓ Wrote /opt/prismx/.env
  ✓ Service prismx is running

   Dashboard : http://203.0.113.10:8137
   Service   : systemctl status|restart|stop prismx
   Logs      : journalctl -u prismx -f
 ──────────────────────────────────────────────────────────────
```

Day-two operations: `systemctl restart prismx`, `journalctl -u prismx -f`, state in `/opt/prismx/data`, media in `/opt/prismx/recordings`.

## Why PrismX

| Experience | What PrismX does |
| --- | --- |
| 🎚️ Any quality | Best available up to **4320p**, plus every height the video actually exposes, with estimated sizes before you commit |
| 🎵 MP3 only | One preset for `MP3` V0 (~245 kbps VBR); M4A/AAC also available |
| 🔎 Auto-detect | Live, upcoming, video, Short and playlist are recognised while you type — the record button changes with the type |
| 🔴 Live recording | Records to disk, optionally `--live-from-start` for DVR rewind, waits for premieres, finalizes into a faststart MP4 on stop |
| 📦 Bulk → ZIP | Paste 100+ links, pick one format for all of them, parallel workers download everything, one ZIP comes out in **Batches** |
| 📃 Playlists | Load a playlist, filter, untick what you don't want, download the rest as files or as a ZIP |
| 🤖 Auto-watchers | Point at a channel `/live` URL; it polls and starts recording the moment that channel goes live |
| 📚 Library | Search, filter, in-browser playback with HTTP Range seeking, multi-select ZIP, delete |
| ⚡ Live UI | Server-Sent Events stream progress, speed, ETA, log tails and queue state into the dashboard |
| 🧳 Portable | `yt-dlp` and `ffmpeg` are provisioned into `./bin` on first run — nothing to install by hand |

## Interface

<p align="center">
  <img src="screenshots/prismx-dashboard.png" alt="PrismX capture dialog after pasting a link: quality grid, file name and download" width="100%">
</p>

- Resolution cards only show what the video exposes — no dead options
- Bulk chips with validation, one format applied to everything, ZIP on completion
- Playlist picker with per-item selection and running totals
- Player modal with Range streaming for finished files, plus a live log tail per job
- Engine panel: binary versions, disk space, cookies, OAuth, install/repair

## Quick start (local)

```bash
git clone https://github.com/acedev0/prismx.git
cd prismx
npm install
npm start
# → http://127.0.0.1:8090
```

First launch provisions the media engine into `./bin`: yt-dlp (~20 MB), then ffmpeg + ffprobe (~80 MB). Repair or re-run any time from **Engine & settings → Install / repair**, or with `npm run setup`. If `yt-dlp` and `ffmpeg` are already on `PATH`, set `AUTO_INSTALL_BINARIES=false` and they are used instead.

### Docker

```bash
docker compose up -d --build
# → http://localhost:8090
```

The image ships `ffmpeg` and `yt-dlp`; `./data`, `./recordings` and `./logs` are bind-mounted.

## Usage

### Single download

1. Paste a URL into **Studio** — the chip tells you whether it is live, upcoming, video, Short or playlist.
2. Pick a resolution card (sizes are estimates from the format list).
3. **Download**. For a live stream the button becomes **Record live**; press **Stop & save** and the file is finalized as a seekable MP4.

### Bulk → ZIP

1. **Bulk & ZIP** → paste as many links as you like, one per line or space separated. Each valid link becomes a chip; `×` removes it.
2. Choose a single format for everything.
3. **Download all** — playlist URLs expand into their videos, jobs run N at a time, and one ZIP appears in **Batches**.

### Playlists

**Playlist** → paste `playlist?list=…` → filter → untick → choose format → download as files or ZIP.

### Auto-watchers

**Auto-Watchers** → paste `https://www.youtube.com/@channel/live`, choose quality and poll interval. Each new live video is recorded once, then it waits for the next.

## Configuration

Copy `.env.example` to `.env`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8090` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` for public/VPS) |
| `RECORDINGS_DIR` | `./recordings` | Finished media |
| `DATA_DIR` | `./data` | `db.json`, cookies, OAuth token |
| `BIN_DIR` | `./bin` | Portable binaries |
| `AUTO_INSTALL_BINARIES` | `true` | Provision yt-dlp/ffmpeg automatically |
| `MAX_BATCH_CONCURRENCY` | `2` | Parallel downloads per batch (1–8) |
| `MAX_BATCH_ITEMS` | `500` | Safety cap on expanded batch size |
| `WATCH_POLL_INTERVAL_SEC` | `45` | Default watcher poll interval |
| `AUTH_USER` / `AUTH_PASS` | – | Enable HTTP Basic Auth on the dashboard |

### Cookies

Datacenter IPs (Linode, Hetzner, AWS…) are usually asked to *"sign in to confirm you're not a bot"*. Export a Netscape `cookies.txt` from a fresh incognito window signed into YouTube, then paste it into **Engine & settings → YouTube cookies**. PrismX stores it `0600` in `data/` and gives every job a private temp copy so concurrent downloads never race.

## How it works

```mermaid
flowchart TD
    U["Browser dashboard"] -->|"POST /api/recordings"| A["Express app"]
    A -->|"inspect / download"| Y["yt-dlp"]
    Y -->|"mux + convert"| F["ffmpeg"]
    Y -->|"media"| W["per-job work dir"]
    F --> M["recordings/"]
    W --> M
    A -->|"SSE /api/events"| U
    A -->|"atomic JSON"| D[("data/db.json")]
    U -->|"HTTP Range"| A
    A -->|"stream file"| M
```

A job spawns `yt-dlp` with a temp copy of the cookies file, writes into its own work directory, then remuxes into `recordings/` and deletes the work directory. Batches expand playlist URLs first, then run jobs through a bounded pool. Watchers are polled by the same job engine, so they inherit finalization and logging.

```
src/
  server.js      Express API + SSE + static dashboard
  recorder.js    yt-dlp orchestration, finalization, batches, watchers
  ytdlp.js       URL validation, inspection, formats, error mapping
  binaries.js    portable yt-dlp / ffmpeg provisioning
  store.js       atomic JSON persistence
  zipper.js      ZIP packaging (store-only, disk speed)
  uploader.js    optional YouTube OAuth upload
  config.js      env loading + path resolution
public/          dashboard (vanilla JS, no build step)
```

### API surface

```
GET    /api/health                      engine, disk, library, binary status
POST   /api/system/binaries/install     provision/repair yt-dlp + ffmpeg
GET    /api/system/binaries             binary detail
POST   /api/inspect                     detect live/video/short/playlist + formats
POST   /api/parse-links                 extract YouTube URLs from pasted text
GET    /api/recordings                  list jobs
POST   /api/recordings                  start a download / recording
POST   /api/recordings/:id/stop         graceful stop + finalize
GET    /api/recordings/:id/stream       Range-capable playback
GET    /api/recordings/:id/download     file download
GET    /api/recordings/:id/logs         yt-dlp log tail
POST   /api/recordings/zip              ZIP a selection of finished files
GET    /api/batches                     list batches
POST   /api/batches                     queue many URLs (playlists expand)
POST   /api/batches/:id/cancel          cancel a batch
GET    /api/batches/:id/zip             download the batch archive
GET    /api/watchers                    list auto-watchers
POST   /api/watchers                    add an auto-watcher
GET    /api/events                      Server-Sent Events stream
```

## Requirements

- Node.js **20+**
- Windows, macOS or Linux
- `tar` on `PATH` for the one-time ffmpeg extraction (present on Windows 10+, macOS and virtually every Linux distribution)
- `ffmpeg` is used from `PATH` when present, otherwise provisioned

## Legal

PrismX is a general-purpose tool. Downloading or recording content may violate YouTube's Terms of Service and/or copyright law depending on where you live and what you download. Only use it for content you own or have permission to store. The authors take no responsibility for misuse.

## License

MIT — see [LICENSE](LICENSE).
