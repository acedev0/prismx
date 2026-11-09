const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const config = require("./config");
const { execFilePromise } = require("./procs");
const { NODE_BIN, COOKIES_PATH } = config;

const YT_DLP_BIN = () => config.bins.ytDlp;
const FFMPEG_BIN = () => config.bins.ffmpeg;
const FFPROBE_BIN = () => config.bins.ffprobe;

const ALLOWED_YT_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "music.youtube.com",
  "studio.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

const PRESET_QUALITIES = ["best", "2160", "1440", "1080", "720", "480", "360", "240", "mp3", "audio"];
const ALLOWED_QUALITIES = new Set(PRESET_QUALITIES);

// Any explicit height between 144p and 4320p is accepted so the UI can offer
// exactly the resolutions a given video exposes.
function isAllowedQuality(quality) {
  const value = String(quality || "");
  if (ALLOWED_QUALITIES.has(value)) return true;
  if (!/^\d{3,4}$/.test(value)) return false;
  const height = Number(value);
  return Number.isFinite(height) && height >= 144 && height <= 4320;
}

let cachedCapabilities = null;

function resetCapabilities() {
  cachedCapabilities = null;
}


function validateYouTubeUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    throw new Error("URL is required");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("URL cannot be empty");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only http/https URLs are supported");
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YT_HOSTS.has(host)) {
    throw new Error(
      `Unsupported host "${host}". Please provide a YouTube URL (youtube.com or youtu.be).`
    );
  }
  return parsed.toString();
}

function parseUrlsFromText(rawText) {
  if (typeof rawText !== "string") return [];
  const tokens = rawText
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const seen = new Set();
  const valid = [];
  for (const token of tokens) {
    try {
      const normalized = validateYouTubeUrl(token);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        valid.push(normalized);
      }
    } catch {
      // ignore non-YouTube tokens in pasted text
    }
  }
  return valid;
}

function isPurePlaylistUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const listId = parsed.searchParams.get("list");
    const videoId = parsed.searchParams.get("v");
    if (parsed.pathname.startsWith("/playlist") && listId) return true;
    if (listId && !videoId && parsed.hostname !== "youtu.be") return true;
    return false;
  } catch {
    return false;
  }
}

function extractPlaylistInfo(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const listId = parsed.searchParams.get("list");
    if (!listId) return null;
    return {
      playlistId: listId,
      playlistUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`,
    };
  } catch {
    return null;
  }
}

function detectMediaKind(url, info) {
  if (!info) return "video";
  if (info._type === "playlist" || Array.isArray(info.entries)) {
    return "playlist";
  }
  const liveStatus =
    info.live_status ||
    (info.is_live ? "is_live" : info.was_live ? "was_live" : "not_live");
  if (info.is_live || liveStatus === "is_live") {
    return "live";
  }
  if (liveStatus === "is_upcoming") {
    return "upcoming";
  }
  const webUrl = String(info.webpage_url || url || "");
  if (/\/shorts\//i.test(webUrl)) {
    return "short";
  }
  const w = Number(info.width || 0);
  const h = Number(info.height || 0);
  const dur = Number(info.duration || 0);
  if (h > 0 && w > 0 && h > w && dur > 0 && dur <= 185) {
    return "short";
  }
  return "video";
}

async function detectCapabilities() {
  if (cachedCapabilities) return cachedCapabilities;

  const caps = {
    ytDlpVersion: null,
    ffmpegVersion: null,
    supportsJsRuntimes: false,
    nodeVersion: process.version,
  };

  try {
    const { stdout } = await execFilePromise(YT_DLP_BIN(), ["--version"], 8000);
    caps.ytDlpVersion = stdout.trim();
  } catch {
    caps.ytDlpVersion = null;
  }

  try {
    const { stdout } = await execFilePromise(YT_DLP_BIN(), ["--help"], 8000);
    caps.supportsJsRuntimes = stdout.includes("--js-runtimes");
  } catch {
    caps.supportsJsRuntimes = false;
  }

  try {
    const { stdout } = await execFilePromise(FFMPEG_BIN(), ["-version"], 8000);
    const firstLine = stdout.split(/\r?\n/)[0] || "";
    caps.ffmpegVersion = firstLine.trim();
  } catch {
    caps.ffmpegVersion = null;
  }

  cachedCapabilities = caps;
  return caps;
}

function hasCookiesFile() {
  try {
    return fs.existsSync(COOKIES_PATH) && fs.statSync(COOKIES_PATH).size > 20;
  } catch {
    return false;
  }
}

// yt-dlp overwrites the --cookies file on exit; always give each run its own temp copy
function createTempCookiesCopy(targetDir) {
  if (!hasCookiesFile()) return null;
  const dir = targetDir || os.tmpdir();
  const tmpPath = path.join(
    dir,
    `yt_cookies_${process.pid}_${crypto.randomBytes(4).toString("hex")}.txt`
  );
  fs.copyFileSync(COOKIES_PATH, tmpPath);
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {
    // ignore on Windows
  }
  return {
    path: tmpPath,
    cleanup() {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    },
  };
}

async function getBaseYtDlpArgs(cookiesPathOverride = null, allowPlaylist = false) {
  const caps = await detectCapabilities();
  const args = allowPlaylist ? [] : ["--no-playlist"];
  if (caps.supportsJsRuntimes && NODE_BIN) {
    args.push("--js-runtimes", `node:${NODE_BIN}`);
  }
  if (cookiesPathOverride) {
    args.push("--cookies", cookiesPathOverride);
  } else if (hasCookiesFile()) {
    args.push("--cookies", COOKIES_PATH);
  }
  if (config.isBundled(config.bins.ffmpeg)) {
    args.push("--ffmpeg-location", path.dirname(config.bins.ffmpeg));
  }
  return args;
}

function buildQualityFormat(quality) {
  if (/^\d{3,4}$/.test(String(quality))) {
    return `bestvideo[height<=${quality}]+bestaudio/best[height<=${quality}]/best`;
  }
  switch (quality) {
    case "2160":
      return "bestvideo[height<=2160]+bestaudio/best[height<=2160]/best";
    case "1440":
      return "bestvideo[height<=1440]+bestaudio/best[height<=1440]/best";
    case "1080":
      return "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best";
    case "720":
      return "bestvideo[height<=720]+bestaudio/best[height<=720]/best";
    case "480":
      return "bestvideo[height<=480]+bestaudio/best[height<=480]/best";
    case "360":
      return "bestvideo[height<=360]+bestaudio/best[height<=360]/best";
    case "mp3":
    case "audio":
      return "bestaudio/best";
    case "best":
    default:
      return "bestvideo+bestaudio/best";
  }
}

function mapYtDlpError(err) {
  const msg = String(err.stderr || err.message || "");
  if (/cookies are no longer valid/i.test(msg)) {
    return new Error(
      "Your uploaded YouTube cookies expired (rotated by YouTube). Open an Incognito browser, sign in to YouTube, export fresh cookies.txt, close Incognito without logging out, and re-upload via Cookies."
    );
  }
  if (/not a bot/i.test(msg)) {
    return new Error(
      hasCookiesFile()
        ? "YouTube rejected the current cookies on this VPS IP. Export fresh cookies from a New Incognito window (close Incognito after exporting without logging out) and update Cookies."
        : "YouTube requested sign-in verification on this VPS IP. Click 'Cookies' in the top bar and paste a Netscape cookies.txt file."
    );
  }
  return err;
}

async function inspectUrl(rawUrl, options = {}) {
  const url = validateYouTubeUrl(rawUrl);
  const wantPlaylist =
    options.mode === "playlist" ||
    (options.mode !== "single" && isPurePlaylistUrl(url));

  const tempCookies = createTempCookiesCopy();
  try {
    const baseArgs = await getBaseYtDlpArgs(
      tempCookies ? tempCookies.path : null,
      wantPlaylist
    );

    const args = wantPlaylist
      ? [
          ...baseArgs,
          "--flat-playlist",
          "--dump-single-json",
          "--skip-download",
          extractPlaylistInfo(url)?.playlistUrl || url,
        ]
      : [...baseArgs, "--dump-single-json", "--skip-download", url];

    let stdout;
    try {
      ({ stdout } = await execFilePromise(YT_DLP_BIN(), args, 45000));
    } catch (err) {
      throw mapYtDlpError(err);
    }

    const info = JSON.parse(stdout);
    const mediaKind = detectMediaKind(url, info);

    if (mediaKind === "playlist") {
      const entries = (info.entries || [])
        .filter((e) => e && (e.id || e.url))
        .map((e, idx) => {
          const vidId = e.id || null;
          const entryUrl =
            e.webpage_url ||
            (e.url && String(e.url).startsWith("http")
              ? e.url
              : vidId
              ? `https://www.youtube.com/watch?v=${vidId}`
              : null);
          const thumb =
            (Array.isArray(e.thumbnails) && e.thumbnails[e.thumbnails.length - 1]?.url) ||
            (vidId ? `https://i.ytimg.com/vi/${vidId}/mqdefault.jpg` : null);
          return {
            index: idx + 1,
            videoId: vidId,
            url: entryUrl,
            title: e.title || `Track ${idx + 1}`,
            channel: e.channel || e.uploader || info.channel || info.uploader || "",
            duration: typeof e.duration === "number" ? e.duration : null,
            thumbnail: thumb,
            liveStatus: e.live_status || null,
          };
        })
        .filter((e) => Boolean(e.url));

      return {
        mediaKind: "playlist",
        url: info.webpage_url || url,
        playlistId: info.id || extractPlaylistInfo(url)?.playlistId || null,
        title: info.title || "YouTube Playlist",
        channel: info.channel || info.uploader || "YouTube",
        thumbnail: entries[0]?.thumbnail || null,
        itemCount: entries.length,
        entries,
      };
    }

    const heights = new Set();
    const estimatedByHeight = {};
    let bestAudioSize = 0;

    if (Array.isArray(info.formats)) {
      for (const f of info.formats) {
        if (!f) continue;
        const size = Number(f.filesize || f.filesize_approx || 0);
        if (f.vcodec === "none" && f.acodec && f.acodec !== "none") {
          if (size > bestAudioSize) bestAudioSize = size;
        }
        if (typeof f.height === "number" && f.height > 0) {
          heights.add(f.height);
          if (size > 0) {
            estimatedByHeight[f.height] = Math.max(
              estimatedByHeight[f.height] || 0,
              size
            );
          }
        }
      }
    }

    const sortedHeights = Array.from(heights).sort((a, b) => b - a);
    const liveStatus =
      info.live_status ||
      (info.is_live ? "is_live" : info.was_live ? "was_live" : "not_live");
    const pl = extractPlaylistInfo(url);

    return {
      mediaKind,
      url,
      webpageUrl: info.webpage_url || url,
      videoId: info.id || null,
      title: info.title || info.fulltitle || "Untitled Video",
      channel: info.channel || info.uploader || info.uploader_id || "Unknown Channel",
      channelUrl: info.channel_url || info.uploader_url || null,
      thumbnail: info.thumbnail || null,
      isLive: Boolean(info.is_live || liveStatus === "is_live"),
      isUpcoming: liveStatus === "is_upcoming",
      wasLive: Boolean(info.was_live || liveStatus === "was_live"),
      liveStatus,
      concurrentViewers:
        typeof info.concurrent_view_count === "number"
          ? info.concurrent_view_count
          : null,
      duration: typeof info.duration === "number" ? info.duration : null,
      width: typeof info.width === "number" ? info.width : null,
      height: typeof info.height === "number" ? info.height : null,
      availableHeights: sortedHeights,
      estimatedByHeight,
      estimatedAudioSize: bestAudioSize || null,
      releaseTimestamp: info.release_timestamp || null,
      playlistId: pl?.playlistId || null,
      playlistUrl: pl?.playlistUrl || null,
    };
  } finally {
    if (tempCookies) tempCookies.cleanup();
  }
}

async function probeMedia(filePath) {
  try {
    const { stdout } = await execFilePromise(
      FFPROBE_BIN(),
      [
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        filePath,
      ],
      15000
    );
    const data = JSON.parse(stdout);
    const duration = Number(data?.format?.duration || 0);
    const videoStream = (data?.streams || []).find(
      (s) => s.codec_type === "video"
    );
    const audioStream = (data?.streams || []).find(
      (s) => s.codec_type === "audio"
    );
    return {
      durationSec: Number.isFinite(duration) ? Math.round(duration) : 0,
      width: videoStream?.width || null,
      height: videoStream?.height || null,
      videoCodec: videoStream?.codec_name || null,
      audioCodec: audioStream?.codec_name || null,
    };
  } catch {
    return null;
  }
}

module.exports = {
  ALLOWED_QUALITIES,
  PRESET_QUALITIES,
  isAllowedQuality,
  validateYouTubeUrl,
  parseUrlsFromText,
  isPurePlaylistUrl,
  extractPlaylistInfo,
  detectMediaKind,
  detectCapabilities,
  resetCapabilities,
  hasCookiesFile,
  createTempCookiesCopy,
  getBaseYtDlpArgs,
  buildQualityFormat,
  inspectUrl,
  probeMedia,
  execFilePromise,
};
