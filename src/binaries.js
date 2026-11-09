const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");
const config = require("./config");
const { execFilePromise } = require("./procs");

const IS_WIN = process.platform === "win32";
const EXE = IS_WIN ? ".exe" : "";

const YTDLP_URLS = {
  win32: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
  linux: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux",
  darwin: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos",
};

const FFMPEG_URLS = {
  win32:
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
  linux:
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz",
};

const FFMPEG_MACOS = {
  ffmpeg: "https://evermeet.cx/ffmpeg/getrelease/zip",
  ffprobe: "https://evermeet.cx/ffprobe/getrelease/zip",
};

const state = {
  installing: false,
  lastError: null,
  progress: "",
  lastCheck: null,
};

function log(message) {
  state.progress = message;
  console.log(`[binaries] ${message}`);
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (HTTP ${res.status}) for ${url}`);
  }
  const total = Number(res.headers.get("content-length") || 0);
  const tmpPath = `${destPath}.download`;
  const out = fs.createWriteStream(tmpPath);
  let received = 0;

  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (!out.write(Buffer.from(value))) {
        await new Promise((resolve) => out.once("drain", resolve));
      }
    }
  } finally {
    await new Promise((resolve) => out.end(resolve));
  }

  if (total > 0 && received < total * 0.9) {
    fs.rmSync(tmpPath, { force: true });
    throw new Error(`Incomplete download (${received}/${total} bytes)`);
  }
  fs.renameSync(tmpPath, destPath);
  try {
    fs.chmodSync(destPath, 0o755);
  } catch {
    // ignore on Windows
  }
  return received;
}

async function canRun(bin, args = ["--version"]) {
  try {
    const { stdout } = await execFilePromise(bin, args, 12000);
    return String(stdout || "").trim();
  } catch {
    return null;
  }
}

function extractArchive(archivePath, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  const result = spawnSync("tar", ["-xf", archivePath, "-C", targetDir], {
    stdio: "ignore",
  });
  if (result.status !== 0) {
    throw new Error(
      `Could not extract ${path.basename(archivePath)}. Install "tar" or install ffmpeg manually.`
    );
  }
}

function findFileRecursive(root, fileName) {
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name.toLowerCase() === fileName.toLowerCase()) return full;
    }
  }
  return null;
}

async function installYtDlp() {
  const url = YTDLP_URLS[process.platform] || YTDLP_URLS.linux;
  const dest = path.join(config.BIN_DIR, `yt-dlp${EXE}`);
  log("Downloading yt-dlp (portable binary)...");
  const bytes = await downloadFile(url, dest);
  log(`yt-dlp ready (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
  config.bins.ytDlp = dest;
  return dest;
}

async function installFfmpegUnixLike() {
  const tmpArchive = path.join(
    config.BIN_DIR,
    `ffmpeg-download${IS_WIN ? ".zip" : ".tar.xz"}`
  );
  try {
    if (IS_WIN) {
      log("Downloading ffmpeg + ffprobe (~80 MB, one time)...");
      await downloadFile(FFMPEG_URLS.win32, tmpArchive);
      const extracted = path.join(config.BIN_DIR, "ffmpeg-extract");
      extractArchive(tmpArchive, extracted);
      for (const name of ["ffmpeg.exe", "ffprobe.exe"]) {
        const found = findFileRecursive(extracted, name);
        if (!found) throw new Error(`${name} missing from ffmpeg archive`);
        fs.copyFileSync(found, path.join(config.BIN_DIR, name));
        try {
          fs.chmodSync(path.join(config.BIN_DIR, name), 0o755);
        } catch {
          // ignore
        }
      }
      fs.rmSync(extracted, { recursive: true, force: true });
    } else {
      log("Downloading ffmpeg + ffprobe (~40 MB, one time)...");
      await downloadFile(FFMPEG_URLS.linux, tmpArchive);
      const extracted = path.join(config.BIN_DIR, "ffmpeg-extract");
      extractArchive(tmpArchive, extracted);
      for (const name of ["ffmpeg", "ffprobe"]) {
        const found = findFileRecursive(extracted, name);
        if (!found) throw new Error(`${name} missing from ffmpeg archive`);
        const target = path.join(config.BIN_DIR, name);
        fs.copyFileSync(found, target);
        fs.chmodSync(target, 0o755);
      }
      fs.rmSync(extracted, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpArchive, { force: true });
    fs.rmSync(path.join(config.BIN_DIR, "ffmpeg-extract"), {
      recursive: true,
      force: true,
    });
  }

  config.bins.ffmpeg = path.join(config.BIN_DIR, `ffmpeg${EXE}`);
  config.bins.ffprobe = path.join(config.BIN_DIR, `ffprobe${EXE}`);
}

async function installFfmpegMac() {
  for (const [name, url] of Object.entries(FFMPEG_MACOS)) {
    log(`Downloading ${name} (macOS)...`);
    const archive = path.join(config.BIN_DIR, `${name}.zip`);
    await downloadFile(url, archive);
    const extracted = path.join(config.BIN_DIR, `${name}-extract`);
    extractArchive(archive, extracted);
    const found = findFileRecursive(extracted, name);
    if (!found) throw new Error(`${name} missing from archive`);
    fs.copyFileSync(found, path.join(config.BIN_DIR, name));
    fs.chmodSync(path.join(config.BIN_DIR, name), 0o755);
    fs.rmSync(archive, { force: true });
    fs.rmSync(extracted, { recursive: true, force: true });
  }
  config.bins.ffmpeg = path.join(config.BIN_DIR, "ffmpeg");
  config.bins.ffprobe = path.join(config.BIN_DIR, "ffprobe");
}

async function installFfmpeg() {
  if (process.platform === "darwin") return installFfmpegMac();
  return installFfmpegUnixLike();
}

/**
 * Returns a status snapshot without downloading anything.
 */
async function inspectBinaries({ probe = false } = {}) {
  const snapshot = {
    ytDlp: config.bins.ytDlp,
    ffmpeg: config.bins.ffmpeg,
    ffprobe: config.bins.ffprobe,
    bundled: {
      ytDlp: config.isBundled(config.bins.ytDlp),
      ffmpeg: config.isBundled(config.bins.ffmpeg),
    },
    ytDlpVersion: null,
    ffmpegVersion: null,
    installing: state.installing,
    progress: state.progress,
    lastError: state.lastError,
    platform: `${process.platform}-${process.arch}`,
    canDownload: false,
    canConvert: false,
  };
  if (probe) {
    snapshot.ytDlpVersion = await canRun(config.bins.ytDlp, ["--version"]);
    const ff = await canRun(config.bins.ffmpeg, ["-version"]);
    snapshot.ffmpegVersion = ff ? (ff.split(/\r?\n/)[0] || "").trim() : null;
    state.lastCheck = new Date().toISOString();
  }
  snapshot.canDownload = Boolean(snapshot.ytDlpVersion);
  snapshot.canConvert = Boolean(snapshot.ffmpegVersion);
  return snapshot;
}

/**
 * Ensures yt-dlp and ffmpeg/ffprobe are available, downloading portable
 * builds into ./bin when they are missing and auto-install is enabled.
 */
async function ensureBinaries({ force = false, includeFfmpeg = true } = {}) {
  if (state.installing) return inspectBinaries({ probe: true });
  state.installing = true;
  state.lastError = null;
  try {
    let status = await inspectBinaries({ probe: true });

    if (!status.ytDlpVersion || force) {
      // Prefer a bundled copy when the PATH one is missing entirely.
      try {
        await installYtDlp();
      } catch (err) {
        // A stale bundled file may be the failure; try a clean download once.
        state.lastError = `yt-dlp install failed: ${err.message}`;
        log(state.lastError);
      }
    }

    status = await inspectBinaries({ probe: true });
    if (includeFfmpeg && !status.ffmpegVersion) {
      try {
        await installFfmpeg();
      } catch (err) {
        state.lastError = `ffmpeg install failed: ${err.message}`;
        log(state.lastError);
      }
    }

    status = await inspectBinaries({ probe: true });
    if (!status.ytDlpVersion) {
      log("yt-dlp is unavailable. Downloads are disabled until it is installed.");
    }
    if (!status.ffmpegVersion) {
      log("ffmpeg is unavailable. MP3 conversion and stream muxing are disabled.");
    }
    return status;
  } finally {
    state.installing = false;
  }
}

function bundledPath(name) {
  return path.join(config.BIN_DIR, `${name}${EXE}`);
}

module.exports = {
  ensureBinaries,
  inspectBinaries,
  installYtDlp,
  installFfmpeg,
  bundledPath,
  state,
  YTDLP_URLS,
  FFMPEG_URLS,
  platformLabel: `${os.platform()}-${os.arch()}`,
};
