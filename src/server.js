const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const express = require("express");
const config = require("./config");
const binaries = require("./binaries");
const store = require("./store");
const ytdlp = require("./ytdlp");
const recorder = require("./recorder");
const uploader = require("./uploader");
const zipper = require("./zipper");

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "4mb" }));

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (req.path.startsWith("/api/")) {
      res.setHeader("Cache-Control", "no-store");
    }
    next();
  });

  // Optional HTTP Basic Auth when AUTH_USER and AUTH_PASS are set
  if (config.AUTH_USER && config.AUTH_PASS) {
    app.use((req, res, next) => {
      if (req.path === "/api/health") return next();
      const hdr = req.headers.authorization || "";
      if (hdr.startsWith("Basic ")) {
        const decoded = Buffer.from(hdr.slice(6), "base64").toString("utf8");
        const colon = decoded.indexOf(":");
        if (colon !== -1) {
          const user = decoded.slice(0, colon);
          const pass = decoded.slice(colon + 1);
          if (user === config.AUTH_USER && pass === config.AUTH_PASS) {
            return next();
          }
        }
      }
      res.setHeader("WWW-Authenticate", 'Basic realm="PrismX"');
      return res.status(401).send("Authentication required");
    });
  }

  app.use(express.static(path.join(__dirname, "..", "public")));

  function getDiskUsage(targetDir) {
    try {
      const stats = fs.statfsSync(targetDir);
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      return Promise.resolve({
        totalBytes,
        usedBytes: Math.max(0, totalBytes - freeBytes),
        freeBytes,
      });
    } catch {
      return new Promise((resolve) => {
        execFile("df", ["-B1", targetDir], (err, stdout) => {
          if (err || !stdout) {
            return resolve({ totalBytes: 0, usedBytes: 0, freeBytes: 0 });
          }
          const lines = stdout.trim().split(/\r?\n/);
          const parts = (lines[1] || "").trim().split(/\s+/);
          if (parts.length >= 4) {
            resolve({
              totalBytes: Number(parts[1]) || 0,
              usedBytes: Number(parts[2]) || 0,
              freeBytes: Number(parts[3]) || 0,
            });
          } else {
            resolve({ totalBytes: 0, usedBytes: 0, freeBytes: 0 });
          }
        });
      });
    }
  }

  // Health & system telemetry
  app.get("/api/health", async (req, res) => {
    const [caps, disk, binStatus] = await Promise.all([
      ytdlp.detectCapabilities(),
      getDiskUsage(config.RECORDINGS_DIR),
      binaries.inspectBinaries({ probe: true }),
    ]);
    const storageBytes = store
      .getRecordings()
      .reduce((sum, rec) => sum + (Number(rec.fileSize) || 0), 0);
    res.json({
      ok: true,
      name: "PrismX",
      port: config.PORT,
      uptimeSec: Math.round(process.uptime()),
      activeRecordings: recorder.getActiveCount(),
      totalRecordings: store.getRecordings().length,
      totalBatches: store.getBatches().length,
      totalWatchers: store.getWatchers().length,
      libraryBytes: storageBytes,
      cookiesConfigured: ytdlp.hasCookiesFile(),
      youtubeOAuth: uploader.getStatus(),
      capabilities: caps,
      binaries: binStatus,
      maxConcurrency: config.MAX_BATCH_CONCURRENCY,
      disk,
    });
  });

  // Portable binary provisioning (yt-dlp + ffmpeg) triggered from the UI
  app.post("/api/system/binaries/install", async (req, res) => {
    if (binaries.state.installing) {
      return res.status(202).json({ ok: true, installing: true, binaries: await binaries.inspectBinaries() });
    }
    binaries
      .ensureBinaries({ includeFfmpeg: true })
      .then((status) => {
        ytdlp.resetCapabilities();
        recorder.emitUpdate("binaries:updated", status);
      })
      .catch(() => {});
    res.status(202).json({ ok: true, installing: true });
  });

  app.get("/api/system/binaries", async (req, res) => {
    res.json({ ok: true, ...(await binaries.inspectBinaries({ probe: true })) });
  });

  // YouTube OAuth 2.0 & Upload API
  app.get("/api/youtube/status", (req, res) => {
    res.json({ ok: true, ...uploader.getStatus() });
  });

  app.post("/api/youtube/client-secret", (req, res) => {
    try {
      uploader.saveClientSecret(req.body?.content ?? req.body);
      res.json({ ok: true, ...uploader.getStatus() });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post("/api/youtube/token", (req, res) => {
    try {
      uploader.saveToken(req.body?.token ?? req.body);
      res.json({ ok: true, ...uploader.getStatus() });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.get("/api/youtube/auth-url", (req, res) => {
    try {
      const redirectUri = req.query.redirectUri || "http://localhost";
      const url = uploader.buildAuthUrl(String(redirectUri));
      res.json({ ok: true, url });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post("/api/youtube/exchange", async (req, res) => {
    try {
      let code = String(req.body?.code || "").trim();
      const redirectUri = String(req.body?.redirectUri || "http://localhost").trim();
      if (code.startsWith("http://") || code.startsWith("https://")) {
        const parsed = new URL(code);
        code = parsed.searchParams.get("code") || "";
      }
      if (!code) {
        return res.status(400).json({ ok: false, error: "Authorization code is required" });
      }
      await uploader.exchangeCode(code, redirectUri);
      res.json({ ok: true, ...uploader.getStatus() });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.delete("/api/youtube/token", (req, res) => {
    uploader.clearToken();
    res.json({ ok: true, ...uploader.getStatus() });
  });

  app.post("/api/recordings/:id/upload", async (req, res) => {
    try {
      const { privacyStatus = "private", title, description } = req.body || {};
      const rec = await uploader.startUpload(
        req.params.id,
        { privacyStatus, title, description },
        recorder.emitUpdate
      );
      res.json({ ok: true, recording: rec });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // YouTube Cookies Management
  app.get("/api/cookies/status", (req, res) => {
    const configured = ytdlp.hasCookiesFile();
    let updatedAt = null;
    let sizeBytes = 0;
    if (configured) {
      const st = fs.statSync(config.COOKIES_PATH);
      updatedAt = st.mtime.toISOString();
      sizeBytes = st.size;
    }
    res.json({ ok: true, configured, updatedAt, sizeBytes });
  });

  app.post("/api/cookies", (req, res) => {
    const raw = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (!raw || raw.length < 20) {
      return res.status(400).json({ ok: false, error: "Cookies content is empty or invalid" });
    }
    if (!raw.includes("youtube.com") && !raw.includes("google.com")) {
      return res.status(400).json({
        ok: false,
        error: "Provided text does not look like a Netscape YouTube cookies.txt file",
      });
    }
    fs.writeFileSync(config.COOKIES_PATH, raw + "\n", { mode: 0o600 });
    res.json({ ok: true, configured: true });
  });

  app.delete("/api/cookies", (req, res) => {
    if (fs.existsSync(config.COOKIES_PATH)) {
      fs.unlinkSync(config.COOKIES_PATH);
    }
    res.json({ ok: true, configured: false });
  });

  // Inspect YouTube URL (auto-detects live, upcoming, short, video, playlist)
  app.post("/api/inspect", async (req, res) => {
    try {
      const { url, mode = "auto" } = req.body || {};
      const info = await ytdlp.inspectUrl(url, { mode });
      res.json({ ok: true, info });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // Parse bulk pasted links cleanly
  app.post("/api/parse-links", (req, res) => {
    const text = String(req.body?.text || "");
    const urls = ytdlp.parseUrlsFromText(text);
    res.json({ ok: true, urls, count: urls.length });
  });

  // Recordings & Downloads CRUD
  app.get("/api/recordings", (req, res) => {
    res.json({ ok: true, recordings: store.getRecordings() });
  });

  app.post("/api/recordings", async (req, res) => {
    try {
      const {
        url,
        quality = "best",
        liveFromStart = false,
        waitIfUpcoming = true,
        customTitle = null,
      } = req.body || {};
      if (!ytdlp.isAllowedQuality(quality)) {
        return res.status(400).json({ ok: false, error: "Invalid quality preset" });
      }
      const rec = await recorder.startRecording({
        url,
        quality,
        liveFromStart: Boolean(liveFromStart),
        waitIfUpcoming: Boolean(waitIfUpcoming),
        customTitle,
      });
      res.status(201).json({ ok: true, recording: rec });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // On-demand ZIP download for selected completed recordings
  app.post("/api/recordings/zip", async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
      if (ids.length === 0) {
        return res.status(400).json({ ok: false, error: "Select at least one completed item" });
      }
      const files = [];
      for (const id of ids) {
        const rec = store.getRecording(id);
        if (rec && rec.status === "completed" && rec.filePath && fs.existsSync(rec.filePath)) {
          const ext = path.extname(rec.filePath);
          files.push({
            filePath: rec.filePath,
            archiveName: `${recorder.sanitizeFilename(rec.title)}${ext}`,
          });
        }
      }
      if (files.length === 0) {
        return res.status(400).json({ ok: false, error: "No valid completed files selected" });
      }
      const zipName = `media_bundle_${crypto.randomBytes(3).toString("hex")}.zip`;
      const zipPath = path.join(config.BATCHES_DIR, zipName);
      await zipper.createZipFromFiles(files, zipPath);
      res.download(zipPath, zipName, () => {
        // Clean up temporary selection zip after streaming finishes
        setTimeout(() => {
          try {
            if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
          } catch {
            // ignore
          }
        }, 10000);
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post("/api/recordings/:id/stop", async (req, res) => {
    try {
      const rec = await recorder.stopRecording(req.params.id);
      res.json({ ok: true, recording: rec });
    } catch (err) {
      res.status(404).json({ ok: false, error: err.message });
    }
  });

  app.delete("/api/recordings/:id", async (req, res) => {
    try {
      const deleted = await recorder.deleteRecording(req.params.id);
      if (!deleted) {
        return res.status(404).json({ ok: false, error: "Recording not found" });
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.get("/api/recordings/:id/logs", (req, res) => {
    const rec = store.getRecording(req.params.id);
    if (!rec) {
      return res.status(404).json({ ok: false, error: "Recording not found" });
    }
    let lines = rec.logsTail || [];
    if (rec.logFile && fs.existsSync(rec.logFile)) {
      try {
        const content = fs.readFileSync(rec.logFile, "utf8");
        lines = content.split(/\r?\n/).filter(Boolean).slice(-300);
      } catch {
        // fallback to logsTail
      }
    }
    res.json({ ok: true, lines });
  });

  function resolveContentType(filename) {
    const ext = path.extname(filename).toLowerCase();
    switch (ext) {
      case ".mp4":
        return "video/mp4";
      case ".mkv":
        return "video/x-matroska";
      case ".webm":
        return "video/webm";
      case ".m4a":
        return "audio/mp4";
      case ".mp3":
        return "audio/mpeg";
      default:
        return "application/octet-stream";
    }
  }

  app.get("/api/recordings/:id/stream", (req, res) => {
    const rec = store.getRecording(req.params.id);
    if (!rec || !rec.filePath || !fs.existsSync(rec.filePath)) {
      return res.status(404).json({ ok: false, error: "Media file not available" });
    }
    const stat = fs.statSync(rec.filePath);
    const fileSize = stat.size;
    const contentType = resolveContentType(rec.filename || rec.filePath);
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      if (isNaN(start) || isNaN(end) || start > end || end >= fileSize) {
        res.status(416).set("Content-Range", `bytes */${fileSize}`).end();
        return;
      }
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunkSize,
        "Content-Type": contentType,
      });
      fs.createReadStream(rec.filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        "Content-Length": fileSize,
        "Accept-Ranges": "bytes",
        "Content-Type": contentType,
      });
      fs.createReadStream(rec.filePath).pipe(res);
    }
  });

  app.get("/api/recordings/:id/download", (req, res) => {
    const rec = store.getRecording(req.params.id);
    if (!rec || !rec.filePath || !fs.existsSync(rec.filePath)) {
      return res.status(404).json({ ok: false, error: "Media file not available" });
    }
    res.download(rec.filePath, rec.filename || path.basename(rec.filePath));
  });

  // Bulk Batches & ZIP API
  app.get("/api/batches", (req, res) => {
    res.json({ ok: true, batches: store.getBatches() });
  });

  app.post("/api/batches", async (req, res) => {
    try {
      const {
        urls,
        title = "",
        quality = "mp3",
        concurrency = 2,
        createZip = true,
        liveFromStart = false,
      } = req.body || {};
      const batch = await recorder.startBatch({
        urls,
        title,
        quality,
        concurrency,
        createZip,
        liveFromStart,
      });
      res.status(201).json({ ok: true, batch });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post("/api/batches/:id/cancel", async (req, res) => {
    try {
      const batch = await recorder.cancelBatch(req.params.id);
      res.json({ ok: true, batch });
    } catch (err) {
      res.status(404).json({ ok: false, error: err.message });
    }
  });

  app.delete("/api/batches/:id", async (req, res) => {
    try {
      const ok = await recorder.deleteBatch(req.params.id);
      if (!ok) return res.status(404).json({ ok: false, error: "Batch not found" });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.get("/api/batches/:id/zip", (req, res) => {
    const b = store.getBatch(req.params.id);
    if (!b || !b.zipPath || !fs.existsSync(b.zipPath)) {
      return res.status(404).json({ ok: false, error: "ZIP archive not ready or missing" });
    }
    res.download(b.zipPath, b.zipFilename || path.basename(b.zipPath));
  });

  // Auto-Watchers API
  app.get("/api/watchers", (req, res) => {
    res.json({ ok: true, watchers: store.getWatchers() });
  });

  app.post("/api/watchers", async (req, res) => {
    try {
      const {
        url,
        label = "",
        quality = "best",
        liveFromStart = false,
        pollIntervalSec = config.WATCH_POLL_INTERVAL_SEC,
      } = req.body || {};
      const validUrl = ytdlp.validateYouTubeUrl(url);
      const id = `wat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const watcher = store.addWatcher({
        id,
        url: validUrl,
        label: String(label || "").trim(),
        quality,
        liveFromStart: Boolean(liveFromStart),
        enabled: true,
        pollIntervalSec: Math.max(15, Number(pollIntervalSec) || 45),
        lastCheckedAt: null,
        lastStatus: "pending",
        lastVideoId: null,
        activeRecordingId: null,
        lastError: null,
        createdAt: new Date().toISOString(),
      });
      recorder.checkWatcher(id).catch(() => {});
      res.status(201).json({ ok: true, watcher });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.patch("/api/watchers/:id", (req, res) => {
    const w = store.getWatcher(req.params.id);
    if (!w) return res.status(404).json({ ok: false, error: "Watcher not found" });
    const patch = {};
    if (typeof req.body?.enabled === "boolean") patch.enabled = req.body.enabled;
    if (typeof req.body?.label === "string") patch.label = req.body.label.trim();
    if (typeof req.body?.quality === "string") patch.quality = req.body.quality;
    if (typeof req.body?.liveFromStart === "boolean") {
      patch.liveFromStart = req.body.liveFromStart;
    }
    if (typeof req.body?.pollIntervalSec === "number") {
      patch.pollIntervalSec = Math.max(15, req.body.pollIntervalSec);
    }
    const updated = store.updateWatcher(req.params.id, patch);
    res.json({ ok: true, watcher: updated });
  });

  app.post("/api/watchers/:id/check", async (req, res) => {
    const w = store.getWatcher(req.params.id);
    if (!w) return res.status(404).json({ ok: false, error: "Watcher not found" });
    const updated = await recorder.checkWatcher(req.params.id);
    res.json({ ok: true, watcher: updated });
  });

  app.delete("/api/watchers/:id", (req, res) => {
    const ok = store.removeWatcher(req.params.id);
    if (!ok) return res.status(404).json({ ok: false, error: "Watcher not found" });
    res.json({ ok: true });
  });

  // Real-time Server-Sent Events stream
  app.get("/api/events", (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(`data: ${JSON.stringify({ type: "connected", ts: Date.now() })}\n\n`);

    const onMessage = (msg) => {
      res.write(`data: ${JSON.stringify(msg)}\n\n`);
    };
    recorder.events.on("message", onMessage);

    const keepAlive = setInterval(() => {
      res.write(": ping\n\n");
    }, 20000);

    req.on("close", () => {
      clearInterval(keepAlive);
      recorder.events.off("message", onMessage);
    });
  });

  return app;
}

async function bootstrap() {
  console.log("[prismx] Checking media engine binaries...");
  const status = await binaries.ensureBinaries({ includeFfmpeg: true });
  console.log(
    `[prismx] yt-dlp: ${status.ytDlpVersion || "MISSING"} | ffmpeg: ${
      status.ffmpegVersion ? "available" : "MISSING"
    }`
  );

  await recorder.recoverOrphansOnStartup();
  recorder.startWatcherLoop();

  const app = createApp();
  const server = app.listen(config.PORT, config.HOST, () => {
    console.log(
      `[prismx] Listening on http://${config.HOST}:${config.PORT}`
    );
  });

  const shutdown = () => {
    console.log("[prismx] Shutting down gracefully...");
    recorder.stopAllJobs();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}

module.exports = { createApp };
