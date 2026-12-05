# Contributing to PrismX

Thanks for taking a look. Small, focused pull requests are the easiest to review.

## Getting set up

```bash
git clone https://github.com/acedev0/prismx.git
cd prismx
npm install
npm start          # http://127.0.0.1:8090
```

The first start downloads `yt-dlp` and `ffmpeg` into `./bin`. Set `AUTO_INSTALL_BINARIES=false` if you already have them on `PATH`.

## Please keep

- **No build step for the frontend.** `public/` is plain HTML, CSS and JS served statically. If you change an element ID used by `public/app.js`, update both files in the same commit.
- **One API contract.** Existing endpoints are consumed by the dashboard; add fields instead of renaming them.
- **`config.bins.*` stays runtime-mutable.** Other modules read binary paths at call time so a provisioned binary works without a restart.
- **Streamed media stays Range-capable.** Playback and seeking depend on `206 Partial Content`.
- **No shell strings.** Arguments go through `execFile`-style arrays, never a shell.

## Before opening a PR

```bash
npm run check      # node --check across src and public/app.js
bash -n install.sh # if you touched the installer
```

Describe what changed and how you tested it — which URL types (video, Short, live, playlist), which quality presets, and whether you exercised bulk ZIP and watchers. Live-stream and datacenter-IP behaviour is the hardest to verify, so mention what you could not test.

## Reporting bugs

Use the issue template. Include your OS, Node version, `yt-dlp` version (shown in **Engine & settings**), the exact URL shape that failed, and the job log tail. Remove cookies and tokens from logs before posting.

For security issues, follow [SECURITY.md](SECURITY.md) instead.
