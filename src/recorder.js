const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const EventEmitter = require("events");
const { spawn } = require("child_process");
const config = require("./config");
const store = require("./store");
const ytdlp = require("./ytdlp");
const zipper = require("./zipper");

const events = new EventEmitter();
events.setMaxListeners(100);

// Map<recordingId, { child, workDir, stopRequested, deleteRequested, logStream, timer, lastEmitMs, lastPersistMs, waiters }>
const activeJobs = new Map();
// Set<batchId> for cancellation
const cancelledBatches = new Set();

function sanitizeFilename(name) {
  return (
    String(name || "youtube_media")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/[\s_-]+/g, "_")
      .slice(0, 64) || "youtube_media"
  );
}

function getDirStats(dirPath) {
  if (!fs.existsSync(dirPath)) return { totalBytes: 0, files: [] };
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  let totalBytes = 0;
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(dirPath, entry.name);
    try {
      const st = fs.statSync(full);
      totalBytes += st.size;
      files.push({ name: entry.name, path: full, size: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // Ignore files deleted concurrently
    }
  }
  return { totalBytes, files };
}

function emitUpdate(type, payload) {
  events.emit("message", { type, payload, ts: Date.now() });
}

function appendLog(rec, line, logStream) {
  const clean = String(line || "").trimEnd();
  if (!clean) return;
  const stamped = `[${new Date().toISOString()}] ${clean}`;
  if (!Array.isArray(rec.logsTail)) rec.logsTail = [];
  rec.logsTail.push(stamped);
  if (rec.logsTail.length > 120) {
    rec.logsTail.splice(0, rec.logsTail.length - 120);
  }
  if (logStream && !logStream.destroyed) {
    logStream.write(stamped + "\n");
  }
}

async function runFfmpegMux(args) {
  await ytdlp.execFilePromise(config.bins.ffmpeg, args, 180000);
}

async function finalizeJobOutput(rec, workDir, logStream) {
  const { files } = getDirStats(workDir);
  const mediaFiles = files
    .filter((f) => {
      const lower = f.name.toLowerCase();
      if (
        lower.endsWith(".ytdl") ||
        lower.endsWith(".json") ||
        lower.endsWith(".jpg") ||
        lower.endsWith(".webp") ||
        lower.endsWith(".txt")
      ) {
        return false;
      }
      return f.size > 1024;
    })
    .sort((a, b) => b.size - a.size);

  if (mediaFiles.length === 0) {
    return null;
  }

  const baseName = `${sanitizeFilename(rec.title)}_${rec.id}`;
  const isMp3 = rec.quality === "mp3";
  const isAudioOnly = rec.quality === "audio";

  // Check if yt-dlp already created a clean MP3
  if (isMp3) {
    const mp3File = mediaFiles.find((f) => f.name.toLowerCase().endsWith(".mp3"));
    const outPath = path.join(config.RECORDINGS_DIR, `${baseName}.mp3`);
    if (mp3File) {
      fs.copyFileSync(mp3File.path, outPath);
      appendLog(rec, `Saved MP3: ${path.basename(outPath)}`, logStream);
      return outPath;
    }
    appendLog(rec, `Converting ${mediaFiles[0].name} -> ${path.basename(outPath)}`, logStream);
    await runFfmpegMux([
      "-y",
      "-i",
      mediaFiles[0].path,
      "-vn",
      "-c:a",
      "libmp3lame",
      "-q:a",
      "0",
      outPath,
    ]);
    return outPath;
  }

  // Separate video + audio streams (e.g., interrupted DASH live capture)
  let sourcePrimary = mediaFiles[0];
  let sourceSecondary = null;

  if (!isAudioOnly && mediaFiles.length >= 2) {
    const p1 = await ytdlp.probeMedia(mediaFiles[0].path);
    const p2 = await ytdlp.probeMedia(mediaFiles[1].path);
    if (p1 && p2) {
      const f1HasVideo = Boolean(p1.videoCodec);
      const f1HasAudio = Boolean(p1.audioCodec);
      const f2HasVideo = Boolean(p2.videoCodec);
      const f2HasAudio = Boolean(p2.audioCodec);
      if (f1HasVideo && !f1HasAudio && f2HasAudio && !f2HasVideo) {
        sourcePrimary = mediaFiles[0];
        sourceSecondary = mediaFiles[1];
      } else if (f2HasVideo && !f2HasAudio && f1HasAudio && !f1HasVideo) {
        sourcePrimary = mediaFiles[1];
        sourceSecondary = mediaFiles[0];
      }
    }
  }

  if (isAudioOnly) {
    const outPath = path.join(config.RECORDINGS_DIR, `${baseName}.m4a`);
    try {
      await runFfmpegMux([
        "-y",
        "-i",
        sourcePrimary.path,
        "-vn",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        outPath,
      ]);
      appendLog(rec, `Remuxed audio to ${path.basename(outPath)}`, logStream);
      return outPath;
    } catch {
      await runFfmpegMux([
        "-y",
        "-i",
        sourcePrimary.path,
        "-vn",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        outPath,
      ]);
      appendLog(rec, `Transcoded audio to AAC ${path.basename(outPath)}`, logStream);
      return outPath;
    }
  }

  const mp4Out = path.join(config.RECORDINGS_DIR, `${baseName}.mp4`);
  const mkvOut = path.join(config.RECORDINGS_DIR, `${baseName}.mkv`);

  try {
    if (sourceSecondary) {
      appendLog(
        rec,
        `Muxing separate streams: ${sourcePrimary.name} + ${sourceSecondary.name}`,
        logStream
      );
      await runFfmpegMux([
        "-y",
        "-i",
        sourcePrimary.path,
        "-i",
        sourceSecondary.path,
        "-c",
        "copy",
        "-shortest",
        "-movflags",
        "+faststart",
        mp4Out,
      ]);
    } else {
      appendLog(rec, `Remuxing ${sourcePrimary.name} -> ${path.basename(mp4Out)}`, logStream);
      await runFfmpegMux([
        "-y",
        "-i",
        sourcePrimary.path,
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        mp4Out,
      ]);
    }
    return mp4Out;
  } catch (err) {
    appendLog(
      rec,
      `MP4 stream copy failed (${err.message.slice(0, 120)}), trying AAC audio fallback...`,
      logStream
    );
    try {
      const args = sourceSecondary
        ? [
            "-y",
            "-i",
            sourcePrimary.path,
            "-i",
            sourceSecondary.path,
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-shortest",
            "-movflags",
            "+faststart",
            mp4Out,
          ]
        : [
            "-y",
            "-i",
            sourcePrimary.path,
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            mp4Out,
          ];
      await runFfmpegMux(args);
      return mp4Out;
    } catch (err2) {
      appendLog(rec, `AAC fallback failed, saving raw MKV: ${err2.message.slice(0, 120)}`, logStream);
      fs.copyFileSync(sourcePrimary.path, mkvOut);
      return mkvOut;
    }
  }
}

function parseProgressLine(line) {
  // Matches: [download]  42.5% of ~  25.10MiB at    3.21MiB/s ETA 00:05
  const m = /\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*([\d.]+\w+)(?:\s+at\s+([^\s]+))?(?:\s+ETA\s+([^\s]+))?/i.exec(
    line
  );
  if (!m) return null;
  return {
    progress: Math.min(99, Math.max(0, Math.round(Number(m[1])))),
    speed: m[3] || null,
    eta: m[4] || null,
  };
}

async function startRecording({
  url,
  quality = "best",
  liveFromStart = false,
  waitIfUpcoming = true,
  customTitle = null,
  watcherId = null,
  batchId = null,
  metadata = null,
}) {
  const validUrl = ytdlp.validateYouTubeUrl(url);
  if (!ytdlp.isAllowedQuality(quality)) {
    throw new Error(`Invalid quality preset: ${quality}`);
  }

  const info = metadata || (await ytdlp.inspectUrl(validUrl, { mode: "single" }));
  if (info.mediaKind === "playlist") {
    throw new Error("Playlist URL detected. Use the Playlist or Bulk ZIP tab to download all items.");
  }

  const mediaKind = info.mediaKind || (info.isLive ? "live" : info.isUpcoming ? "upcoming" : "video");
  const isLiveOrUpcoming = mediaKind === "live" || mediaKind === "upcoming";

  const id = `rec_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const workDir = path.join(config.RECORDINGS_DIR, `.work_${id}`);
  fs.mkdirSync(workDir, { recursive: true });

  const logFile = path.join(config.LOGS_DIR, `${id}.log`);
  const logStream = fs.createWriteStream(logFile, { flags: "a" });

  const record = store.addRecording({
    id,
    url: validUrl,
    webpageUrl: info.webpageUrl || validUrl,
    videoId: info.videoId || null,
    title: (customTitle && customTitle.trim()) || info.title || "YouTube Media",
    channel: info.channel || "Unknown Channel",
    thumbnail: info.thumbnail || null,
    mediaKind,
    quality,
    liveFromStart: isLiveOrUpcoming ? Boolean(liveFromStart) : false,
    waitIfUpcoming: isLiveOrUpcoming ? Boolean(waitIfUpcoming) : false,
    liveStatus: info.liveStatus || "not_live",
    status: info.isUpcoming && waitIfUpcoming ? "waiting" : isLiveOrUpcoming ? "recording" : "downloading",
    progress: isLiveOrUpcoming ? null : 0,
    speed: null,
    eta: null,
    watcherId: watcherId || null,
    batchId: batchId || null,
    filePath: null,
    filename: null,
    fileSize: 0,
    durationSec: isLiveOrUpcoming ? 0 : info.duration || 0,
    width: info.width || null,
    height: info.height || null,
    startedAt: new Date().toISOString(),
    endedAt: null,
    pid: null,
    exitCode: null,
    error: null,
    logFile,
    logsTail: [],
  });

  const tempCookies = ytdlp.createTempCookiesCopy(workDir);
  const baseArgs = await ytdlp.getBaseYtDlpArgs(tempCookies ? tempCookies.path : null, false);
  const formatSelector = ytdlp.buildQualityFormat(quality);
  const outputTemplate = path.join(workDir, "capture.%(ext)s");

  const args = [
    ...baseArgs,
    "-f",
    formatSelector,
    "--newline",
    "--no-color",
    "--concurrent-fragments",
    "4",
    "--retries",
    "10",
    "--fragment-retries",
    "10",
  ];

  if (quality === "mp3") {
    args.push("-x", "--audio-format", "mp3", "--audio-quality", "0");
  } else if (quality === "audio") {
    args.push("-x", "--audio-format", "m4a", "--audio-quality", "0");
  } else {
    args.push("--merge-output-format", "mkv");
  }

  if (isLiveOrUpcoming) {
    args.push("--hls-use-mpegts");
    if (liveFromStart) {
      args.push("--live-from-start");
    }
    if (waitIfUpcoming) {
      args.push("--wait-for-video", "15");
    }
  }

  args.push("-o", outputTemplate, validUrl);

  appendLog(record, `Spawning: ${config.bins.ytDlp} ${args.join(" ")}`, logStream);

  const child = spawn(config.bins.ytDlp, args, {
    shell: false,
    cwd: workDir,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  store.updateRecording(id, { pid: child.pid });
  emitUpdate("recording:updated", store.getRecording(id));

  const jobState = {
    child,
    workDir,
    stopRequested: false,
    deleteRequested: false,
    logStream,
    timer: null,
    lastEmitMs: 0,
    lastPersistMs: 0,
    waiters: [],
  };
  activeJobs.set(id, jobState);

  let stdoutBuf = "";
  let stderrBuf = "";

  function processChunk(chunk, isErr) {
    const text = chunk.toString("utf8");
    if (isErr) stderrBuf += text;
    else stdoutBuf += text;

    const buf = isErr ? stderrBuf : stdoutBuf;
    const lines = buf.split(/\r?\n|\r/);
    const rest = lines.pop() || "";
    if (isErr) stderrBuf = rest;
    else stdoutBuf = rest;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      appendLog(record, trimmed, logStream);

      if (trimmed.includes("Waiting for stream") || trimmed.includes("This live event will begin")) {
        if (record.status !== "waiting") {
          store.updateRecording(id, { status: "waiting" });
          emitUpdate("recording:updated", store.getRecording(id));
        }
      } else if (
        isLiveOrUpcoming &&
        (trimmed.includes("[download]") || trimmed.includes("frame=") || trimmed.includes("size="))
      ) {
        if (record.status === "waiting") {
          store.updateRecording(id, { status: "recording" });
          emitUpdate("recording:updated", store.getRecording(id));
        }
      }

      if (!isLiveOrUpcoming) {
        const parsed = parseProgressLine(trimmed);
        if (parsed) {
          Object.assign(record, parsed);
          const now = Date.now();
          if (now - jobState.lastEmitMs >= 900) {
            jobState.lastEmitMs = now;
            emitUpdate("recording:updated", record);
          }
        }
      }
    }
  }

  child.stdout.on("data", (d) => processChunk(d, false));
  child.stderr.on("data", (d) => processChunk(d, true));

  // Periodic stat polling for live file size & elapsed seconds
  jobState.timer = setInterval(() => {
    const current = store.getRecording(id);
    if (!current) return;
    const { totalBytes } = getDirStats(workDir);
    current.fileSize = totalBytes;
    if (isLiveOrUpcoming) {
      current.durationSec = Math.max(
        0,
        Math.round((Date.now() - new Date(current.startedAt).getTime()) / 1000)
      );
    }
    const now = Date.now();
    if (now - jobState.lastPersistMs >= 10000) {
      jobState.lastPersistMs = now;
      store.persist();
    }
    emitUpdate("recording:updated", current);
  }, 2000);

  child.on("error", (err) => {
    appendLog(record, `Process spawn error: ${err.message}`, logStream);
    const updated = store.updateRecording(id, {
      status: "failed",
      error: err.message,
      endedAt: new Date().toISOString(),
      pid: null,
    });
    resolveWaiters(jobState, updated);
    cleanupJob(id);
    emitUpdate("recording:updated", updated);
  });

  child.on("close", async (code, signal) => {
    clearInterval(jobState.timer);
    if (stdoutBuf.trim()) appendLog(record, stdoutBuf.trim(), logStream);
    if (stderrBuf.trim()) appendLog(record, stderrBuf.trim(), logStream);
    appendLog(record, `yt-dlp exited (code=${code}, signal=${signal})`, logStream);

    const current = store.getRecording(id);
    if (!current || jobState.deleteRequested) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      resolveWaiters(jobState, current || null);
      cleanupJob(id);
      return;
    }

    store.updateRecording(id, {
      status: "finalizing",
      progress: current.progress !== null ? 99 : null,
      pid: null,
      exitCode: code,
    });
    emitUpdate("recording:updated", store.getRecording(id));

    let finalRecord = null;
    try {
      const finalPath = await finalizeJobOutput(current, workDir, logStream);
      if (finalPath && fs.existsSync(finalPath)) {
        const st = fs.statSync(finalPath);
        const probed = await ytdlp.probeMedia(finalPath);
        const wallElapsed = Math.max(
          1,
          Math.round((Date.now() - new Date(current.startedAt).getTime()) / 1000)
        );
        finalRecord = store.updateRecording(id, {
          status: "completed",
          progress: 100,
          speed: null,
          eta: null,
          filePath: finalPath,
          filename: path.basename(finalPath),
          fileSize: st.size,
          durationSec: probed?.durationSec || current.durationSec || wallElapsed,
          width: probed?.width || current.width || null,
          height: probed?.height || current.height || null,
          endedAt: new Date().toISOString(),
          error: null,
        });
      } else {
        const lastErr =
          (current.logsTail || []).slice(-8).find((l) => /ERROR:/i.test(l)) ||
          (jobState.stopRequested
            ? "Stopped before any media data was captured"
            : `yt-dlp exited with code ${code} and produced no media file`);
        finalRecord = store.updateRecording(id, {
          status: jobState.stopRequested ? "stopped" : "failed",
          error: lastErr,
          endedAt: new Date().toISOString(),
        });
      }
    } catch (finalErr) {
      appendLog(current, `Finalize error: ${finalErr.message}`, logStream);
      finalRecord = store.updateRecording(id, {
        status: "failed",
        error: finalErr.message,
        endedAt: new Date().toISOString(),
      });
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure
      }
      resolveWaiters(jobState, finalRecord || store.getRecording(id));
      cleanupJob(id);
      emitUpdate("recording:updated", store.getRecording(id));
    }
  });

  return store.getRecording(id);
}

function resolveWaiters(jobState, result) {
  while (jobState.waiters.length > 0) {
    const fn = jobState.waiters.shift();
    try {
      fn(result);
    } catch {
      // ignore
    }
  }
}

function waitForJob(id) {
  const job = activeJobs.get(id);
  if (!job) return Promise.resolve(store.getRecording(id));
  return new Promise((resolve) => {
    job.waiters.push(resolve);
  });
}

function cleanupJob(id) {
  const job = activeJobs.get(id);
  if (!job) return;
  if (job.timer) clearInterval(job.timer);
  if (job.logStream && !job.logStream.destroyed) {
    job.logStream.end();
  }
  activeJobs.delete(id);
}

async function stopRecording(id) {
  const rec = store.getRecording(id);
  if (!rec) throw new Error("Recording not found");
  const job = activeJobs.get(id);
  if (!job) {
    return rec;
  }

  job.stopRequested = true;
  appendLog(rec, "Graceful stop requested (sending SIGINT)...", job.logStream);
  store.updateRecording(id, { status: "stopping" });
  emitUpdate("recording:updated", store.getRecording(id));

  try {
    job.child.kill("SIGINT");
  } catch {
    // ignore
  }

  setTimeout(() => {
    if (activeJobs.has(id)) {
      try {
        appendLog(rec, "Escalating to SIGTERM...", job.logStream);
        job.child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  }, 8000);

  setTimeout(() => {
    if (activeJobs.has(id)) {
      try {
        appendLog(rec, "Force killing with SIGKILL...", job.logStream);
        job.child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }, 13000);

  return store.getRecording(id);
}

async function deleteRecording(id) {
  const job = activeJobs.get(id);
  if (job) {
    job.deleteRequested = true;
    await stopRecording(id);
    const deadline = Date.now() + 15000;
    while (activeJobs.has(id) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  const rec = store.getRecording(id);
  if (!rec) return false;

  if (rec.filePath && fs.existsSync(rec.filePath)) {
    try {
      fs.unlinkSync(rec.filePath);
    } catch {
      // ignore
    }
  }
  const workDir = path.join(config.RECORDINGS_DIR, `.work_${id}`);
  if (fs.existsSync(workDir)) {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
  if (rec.logFile && fs.existsSync(rec.logFile)) {
    try {
      fs.unlinkSync(rec.logFile);
    } catch {
      // ignore
    }
  }
  store.removeRecording(id);
  emitUpdate("recording:deleted", { id });
  return true;
}

// Batch Queue & ZIP Packaging
async function startBatch({
  urls,
  title = "",
  quality = "mp3",
  concurrency = 2,
  createZip = true,
  liveFromStart = false,
}) {
  if (!ytdlp.isAllowedQuality(quality)) {
    throw new Error(`Invalid quality preset: ${quality}`);
  }
  const rawList = Array.isArray(urls) ? urls : ytdlp.parseUrlsFromText(String(urls || ""));
  const cleanUrls = [];
  const seen = new Set();

  for (const raw of rawList) {
    const valid = ytdlp.validateYouTubeUrl(raw);
    if (ytdlp.isPurePlaylistUrl(valid)) {
      const pl = await ytdlp.inspectUrl(valid, { mode: "playlist" });
      if (!title && pl.title) title = pl.title;
      for (const entry of pl.entries || []) {
        if (entry.url && !seen.has(entry.url)) {
          seen.add(entry.url);
          cleanUrls.push({ url: entry.url, title: entry.title || null });
        }
      }
    } else if (!seen.has(valid)) {
      seen.add(valid);
      cleanUrls.push({ url: valid, title: null });
    }
  }

  if (cleanUrls.length === 0) {
    throw new Error("No valid YouTube URLs found to download");
  }
  if (cleanUrls.length > config.MAX_BATCH_ITEMS) {
    throw new Error(
      `This batch expands to ${cleanUrls.length} videos, above the ${config.MAX_BATCH_ITEMS} item limit. Raise MAX_BATCH_ITEMS to allow it.`
    );
  }

  const batchId = `bat_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const workerCount = Math.min(
    config.MAX_BATCH_CONCURRENCY,
    Math.max(1, Number(concurrency) || 2)
  );
  const batchTitle =
    (title && title.trim()) ||
    `Batch_${cleanUrls.length}_items_${quality.toUpperCase()}`;

  const batch = store.addBatch({
    id: batchId,
    title: batchTitle,
    quality,
    createZip: Boolean(createZip),
    concurrency: workerCount,
    status: "running",
    totalCount: cleanUrls.length,
    completedCount: 0,
    failedCount: 0,
    progress: 0,
    zipPath: null,
    zipFilename: null,
    zipSize: 0,
    error: null,
    createdAt: new Date().toISOString(),
    endedAt: null,
    items: cleanUrls.map((item, idx) => ({
      index: idx + 1,
      url: item.url,
      title: item.title || item.url,
      status: "queued",
      recordingId: null,
      filename: null,
      fileSize: 0,
      error: null,
    })),
  });

  emitUpdate("batch:updated", batch);

  // Run worker queue asynchronously
  (async () => {
    let nextIdx = 0;

    const refreshBatchStats = () => {
      const b = store.getBatch(batchId);
      if (!b) return null;
      const completed = b.items.filter((x) => x.status === "completed").length;
      const failed = b.items.filter((x) => x.status === "failed" || x.status === "cancelled").length;
      const done = completed + failed;
      b.completedCount = completed;
      b.failedCount = failed;
      b.progress = Math.round((done / Math.max(1, b.totalCount)) * 100);
      store.persist();
      emitUpdate("batch:updated", b);
      return b;
    };

    const runWorker = async () => {
      while (true) {
        if (cancelledBatches.has(batchId)) break;
        const idx = nextIdx++;
        const b = store.getBatch(batchId);
        if (!b || idx >= b.items.length) break;

        const item = b.items[idx];
        item.status = "downloading";
        store.persist();
        emitUpdate("batch:updated", b);

        try {
          const rec = await startRecording({
            url: item.url,
            quality,
            liveFromStart: Boolean(liveFromStart),
            waitIfUpcoming: false,
            batchId,
          });
          item.recordingId = rec.id;
          item.title = rec.title || item.title;
          store.persist();
          emitUpdate("batch:updated", store.getBatch(batchId));

          const finished = await waitForJob(rec.id);
          if (finished && finished.status === "completed") {
            item.status = "completed";
            item.title = finished.title || item.title;
            item.filename = finished.filename;
            item.fileSize = finished.fileSize || 0;
          } else {
            item.status = cancelledBatches.has(batchId) ? "cancelled" : "failed";
            item.error = finished?.error || "Download did not complete";
          }
        } catch (err) {
          item.status = cancelledBatches.has(batchId) ? "cancelled" : "failed";
          item.error = err.message;
        }
        refreshBatchStats();
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(workerCount, cleanUrls.length); i++) {
      workers.push(runWorker());
    }
    await Promise.all(workers);

    const b = store.getBatch(batchId);
    if (!b) {
      cancelledBatches.delete(batchId);
      return;
    }

    for (const item of b.items) {
      if (item.status === "queued") item.status = "cancelled";
    }
    refreshBatchStats();

    if (cancelledBatches.has(batchId)) {
      store.updateBatch(batchId, {
        status: "cancelled",
        endedAt: new Date().toISOString(),
      });
      cancelledBatches.delete(batchId);
      emitUpdate("batch:updated", store.getBatch(batchId));
      return;
    }

    const completedItems = b.items.filter((i) => i.status === "completed" && i.recordingId);
    if (createZip && completedItems.length > 0) {
      store.updateBatch(batchId, { status: "zipping" });
      emitUpdate("batch:updated", store.getBatch(batchId));
      try {
        const filesToZip = completedItems
          .map((item) => {
            const rec = store.getRecording(item.recordingId);
            if (!rec || !rec.filePath) return null;
            const ext = path.extname(rec.filePath);
            return {
              filePath: rec.filePath,
              archiveName: `${sanitizeFilename(rec.title)}${ext}`,
            };
          })
          .filter(Boolean);

        const zipFilename = `${sanitizeFilename(b.title)}_${batchId}.zip`;
        const zipOutPath = path.join(config.BATCHES_DIR, zipFilename);
        const zipMeta = await zipper.createZipFromFiles(filesToZip, zipOutPath);
        store.updateBatch(batchId, {
          status: "completed",
          zipPath: zipMeta.zipPath,
          zipFilename: zipMeta.zipFilename,
          zipSize: zipMeta.zipSize,
          endedAt: new Date().toISOString(),
        });
      } catch (zipErr) {
        store.updateBatch(batchId, {
          status: "failed",
          error: `ZIP creation failed: ${zipErr.message}`,
          endedAt: new Date().toISOString(),
        });
      }
    } else {
      store.updateBatch(batchId, {
        status: completedItems.length > 0 ? "completed" : "failed",
        error: completedItems.length === 0 ? "All batch items failed" : null,
        endedAt: new Date().toISOString(),
      });
    }

    emitUpdate("batch:updated", store.getBatch(batchId));
  })();

  return store.getBatch(batchId);
}

async function cancelBatch(batchId) {
  const b = store.getBatch(batchId);
  if (!b) throw new Error("Batch not found");
  cancelledBatches.add(batchId);
  for (const item of b.items) {
    if (item.status === "downloading" && item.recordingId && activeJobs.has(item.recordingId)) {
      stopRecording(item.recordingId).catch(() => {});
    }
  }
  return b;
}

async function deleteBatch(batchId) {
  const b = store.getBatch(batchId);
  if (!b) return false;
  if (b.status === "running") {
    await cancelBatch(batchId);
  }
  if (b.zipPath && fs.existsSync(b.zipPath)) {
    try {
      fs.unlinkSync(b.zipPath);
    } catch {
      // ignore
    }
  }
  store.removeBatch(batchId);
  emitUpdate("batch:deleted", { id: batchId });
  return true;
}

async function recoverOrphansOnStartup() {
  const recordings = store.getRecordings();
  for (const rec of recordings) {
    if (["recording", "downloading", "waiting", "stopping", "finalizing"].includes(rec.status)) {
      const workDir = path.join(config.RECORDINGS_DIR, `.work_${rec.id}`);
      let recoveredPath = null;
      if (fs.existsSync(workDir)) {
        try {
          recoveredPath = await finalizeJobOutput(rec, workDir, null);
          fs.rmSync(workDir, { recursive: true, force: true });
        } catch {
          recoveredPath = null;
        }
      }
      if (recoveredPath && fs.existsSync(recoveredPath)) {
        const st = fs.statSync(recoveredPath);
        const probed = await ytdlp.probeMedia(recoveredPath);
        store.updateRecording(rec.id, {
          status: "completed",
          progress: 100,
          filePath: recoveredPath,
          filename: path.basename(recoveredPath),
          fileSize: st.size,
          durationSec: probed?.durationSec || rec.durationSec || 0,
          width: probed?.width || null,
          height: probed?.height || null,
          pid: null,
          endedAt: new Date().toISOString(),
          error: "Recovered after server restart",
        });
      } else {
        store.updateRecording(rec.id, {
          status: "failed",
          pid: null,
          endedAt: new Date().toISOString(),
          error: "Interrupted by server restart",
        });
      }
    }
  }

  const batches = store.getBatches();
  for (const b of batches) {
    if (b.status === "running" || b.status === "zipping") {
      store.updateBatch(b.id, {
        status: "failed",
        error: "Interrupted by server restart",
        endedAt: new Date().toISOString(),
      });
    }
  }
}

// Auto-Watcher Manager
let watcherTimer = null;
const checkingWatchers = new Set();

async function checkWatcher(watcherId) {
  if (checkingWatchers.has(watcherId)) return null;
  const w = store.getWatcher(watcherId);
  if (!w) return null;

  checkingWatchers.add(watcherId);
  try {
    const info = await ytdlp.inspectUrl(w.url, { mode: "single" });
    const patch = {
      lastCheckedAt: new Date().toISOString(),
      lastStatus: info.liveStatus,
      lastError: null,
      label: w.label || info.channel || info.title,
    };

    const alreadyActive =
      w.activeRecordingId && activeJobs.has(w.activeRecordingId);

    if (
      info.isLive &&
      !alreadyActive &&
      info.videoId &&
      w.lastVideoId !== info.videoId
    ) {
      const rec = await startRecording({
        url: info.webpageUrl || w.url,
        quality: w.quality || "best",
        liveFromStart: Boolean(w.liveFromStart),
        waitIfUpcoming: false,
        watcherId: w.id,
        metadata: info,
      });
      patch.lastVideoId = info.videoId;
      patch.activeRecordingId = rec.id;
    }

    store.updateWatcher(watcherId, patch);
    emitUpdate("watcher:updated", store.getWatcher(watcherId));
    return store.getWatcher(watcherId);
  } catch (err) {
    store.updateWatcher(watcherId, {
      lastCheckedAt: new Date().toISOString(),
      lastError: err.message,
    });
    emitUpdate("watcher:updated", store.getWatcher(watcherId));
    return store.getWatcher(watcherId);
  } finally {
    checkingWatchers.delete(watcherId);
  }
}

function startWatcherLoop() {
  if (watcherTimer) return;
  watcherTimer = setInterval(async () => {
    const watchers = store.getWatchers();
    const now = Date.now();
    for (const w of watchers) {
      if (!w.enabled) continue;
      const intervalMs = Math.max(15, w.pollIntervalSec || config.WATCH_POLL_INTERVAL_SEC) * 1000;
      const last = w.lastCheckedAt ? new Date(w.lastCheckedAt).getTime() : 0;
      if (now - last >= intervalMs) {
        checkWatcher(w.id).catch(() => {});
      }
    }
  }, 5000);
}

function getActiveCount() {
  return activeJobs.size;
}

function stopAllJobs() {
  if (watcherTimer) {
    clearInterval(watcherTimer);
    watcherTimer = null;
  }
  for (const [, job] of activeJobs.entries()) {
    job.stopRequested = true;
    try {
      job.child.kill("SIGINT");
    } catch {
      // ignore
    }
  }
}

module.exports = {
  events,
  emitUpdate,
  sanitizeFilename,
  startRecording,
  stopRecording,
  deleteRecording,
  startBatch,
  cancelBatch,
  deleteBatch,
  recoverOrphansOnStartup,
  checkWatcher,
  startWatcherLoop,
  getActiveCount,
  stopAllJobs,
};
