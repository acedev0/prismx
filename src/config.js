const path = require("path");
const fs = require("fs");

const ROOT_DIR = path.resolve(__dirname, "..");

function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

const RECORDINGS_DIR = path.resolve(
  ROOT_DIR,
  process.env.RECORDINGS_DIR || "recordings"
);
const BATCHES_DIR = path.join(RECORDINGS_DIR, "batches");
const DATA_DIR = path.resolve(ROOT_DIR, process.env.DATA_DIR || "data");
const LOGS_DIR = path.resolve(ROOT_DIR, process.env.LOGS_DIR || "logs");
const BIN_DIR = path.resolve(ROOT_DIR, process.env.BIN_DIR || "bin");
const COOKIES_PATH = path.resolve(
  DATA_DIR,
  process.env.COOKIES_FILE || "cookies.txt"
);
const YT_CLIENT_SECRET_PATH = path.resolve(
  DATA_DIR,
  process.env.YT_CLIENT_SECRET_FILE || "youtube_client_secret.json"
);
const YT_TOKEN_PATH = path.resolve(
  DATA_DIR,
  process.env.YT_TOKEN_FILE || "youtube_token.json"
);

for (const dir of [RECORDINGS_DIR, BATCHES_DIR, DATA_DIR, LOGS_DIR, BIN_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

const EXE = process.platform === "win32" ? ".exe" : "";

// Resolve a bundled binary from ./bin (portable install) before falling back to PATH.
function findBin(envValue, baseName) {
  if (envValue) return envValue;
  const candidates = [
    path.join(BIN_DIR, `${baseName}${EXE}`),
    path.join(BIN_DIR, "ffmpeg", "bin", `${baseName}${EXE}`),
    path.join(BIN_DIR, "ffmpeg", `${baseName}${EXE}`),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore unreadable paths
    }
  }
  return `${baseName}${EXE}`;
}

// Mutable at runtime: the binary provisioner updates these after a download.
const bins = {
  ytDlp: findBin(process.env.YT_DLP_BIN, "yt-dlp"),
  ffmpeg: findBin(process.env.FFMPEG_BIN, "ffmpeg"),
  ffprobe: findBin(process.env.FFPROBE_BIN, "ffprobe"),
};

function isBundled(binPath) {
  try {
    return path.resolve(binPath).startsWith(BIN_DIR + path.sep);
  } catch {
    return false;
  }
}

module.exports = {
  ROOT_DIR,
  PORT: Number(process.env.PORT || 8090),
  HOST: process.env.HOST || "127.0.0.1",
  RECORDINGS_DIR,
  BATCHES_DIR,
  DATA_DIR,
  LOGS_DIR,
  BIN_DIR,
  COOKIES_PATH,
  YT_CLIENT_SECRET_PATH,
  YT_TOKEN_PATH,
  bins,
  isBundled,
  NODE_BIN: process.execPath,
  AUTO_INSTALL_BINARIES:
    String(process.env.AUTO_INSTALL_BINARIES || "true").toLowerCase() !== "false",
  WATCH_POLL_INTERVAL_SEC: Math.max(
    15,
    Number(process.env.WATCH_POLL_INTERVAL_SEC || 45)
  ),
  MAX_BATCH_CONCURRENCY: Math.min(
    8,
    Math.max(1, Number(process.env.MAX_BATCH_CONCURRENCY || 2))
  ),
  MAX_BATCH_ITEMS: Math.min(
    2000,
    Math.max(1, Number(process.env.MAX_BATCH_ITEMS || 500))
  ),
  AUTH_USER: process.env.AUTH_USER || "",
  AUTH_PASS: process.env.AUTH_PASS || "",
};
