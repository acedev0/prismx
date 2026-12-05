/* =========================================================================
   PrismX — front end
   ========================================================================= */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const state = {
    view: "studio",
    recordings: [],
    batches: [],
    watchers: [],
    health: null,
    inspected: null,
    inspecting: false,
    playlist: null,
    filter: "all",
    query: "",
    selected: new Set(),
    activeLogId: null,
    studioQuality: "1080",
    bulkQuality: "mp3",
    playlistQuality: "mp3",
    binaries: null,
  };

  const VIEW_META = {
    studio: ["Studio", "Paste a link — live, video, short or playlist is detected automatically."],
    bulk: ["Bulk & ZIP", "Paste many links, pick one format, get every file in a single archive."],
    playlist: ["Playlist", "Load a playlist, choose the tracks you want, download them together."],
    library: ["Library", "Everything you have downloaded or recorded, stored on this machine."],
    batches: ["Batches", "Queue progress, failures and ready-to-download ZIP archives."],
    watchers: ["Auto-Watchers", "Scheduled channels that start recording the moment they go live."],
  };

  const QUALITY_PRESETS = [
    { value: "best", title: "Best", badge: "AUTO", sub: "highest available" },
    { value: "2160", title: "2160p", badge: "4K", sub: "ultra HD" },
    { value: "1440", title: "1440p", badge: "2K", sub: "quad HD" },
    { value: "1080", title: "1080p", badge: "FHD", sub: "full HD" },
    { value: "720", title: "720p", badge: "HD", sub: "balanced" },
    { value: "480", title: "480p", badge: "SD", sub: "smaller file" },
    { value: "360", title: "360p", badge: "LOW", sub: "data saver" },
    { value: "mp3", title: "MP3", badge: "AUDIO", sub: "best quality V0" },
    { value: "audio", title: "M4A", badge: "AUDIO", sub: "AAC stream" },
  ];

  const HEIGHT_BADGES = {
    4320: "8K",
    2160: "4K",
    1440: "2K",
    1080: "FHD",
    720: "HD",
    480: "SD",
    360: "LOW",
    240: "MINI",
    144: "MINI",
  };

  /* ------------------------------ helpers ------------------------------ */

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return `${(n / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : idx === 1 ? 0 : 2)} ${units[idx]}`;
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    if (!s) return "—";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function fmtUptime(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d) return `${d}d ${h}h`;
    if (h) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function relTime(iso) {
    if (!iso) return "—";
    const diff = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(diff)) return "—";
    if (diff < 60000) return "just now";
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(iso).toLocaleDateString();
  }

  function toast(message, type = "info") {
    const host = $("#toasts");
    if (!host) return;
    const el = document.createElement("div");
    el.className = `toast is-${type}`;
    el.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(message)}</span>`;
    host.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateX(16px)";
      el.style.transition = "opacity .2s, transform .2s";
      setTimeout(() => el.remove(), 220);
    }, type === "error" ? 7000 : 4200);
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function feedback(el, message, type = "error") {
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.className = `form-feedback${type === "success" ? " is-success" : ""}`;
  }

  function isActiveStatus(status) {
    return ["recording", "downloading", "waiting", "stopping", "finalizing"].includes(status);
  }

  function statusLabel(rec) {
    if (rec.status === "recording") return "live";
    if (rec.status === "downloading" && typeof rec.progress === "number") {
      return `${rec.progress}%`;
    }
    if (rec.status === "finalizing") return "muxing";
    return rec.status || "unknown";
  }

  const PLAY_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>';

  /* ------------------------------- routing ----------------------------- */

  function setView(name, { push = true } = {}) {
    if (!VIEW_META[name]) name = "studio";
    state.view = name;
    $$("[data-view]").forEach((section) => {
      section.classList.toggle("is-active", section.dataset.view === name);
    });
    $$("[data-nav]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.nav === name);
    });
    const [title, subtitle] = VIEW_META[name];
    $("#page-title").textContent = title;
    $("#page-subtitle").textContent = subtitle;
    closeSidebar();
    if (push && location.hash !== `#${name}`) {
      history.replaceState(null, "", `#${name}`);
    }
    renderCurrent();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderCurrent() {
    if (state.view === "studio") {
      renderActive();
      renderRecent();
    } else if (state.view === "library") {
      renderLibrary();
    } else if (state.view === "batches") {
      renderBatches();
    } else if (state.view === "watchers") {
      renderWatchers();
    }
  }

  function openSidebar() {
    $("#sidebar").classList.add("is-open");
    $("#scrim").hidden = false;
  }
  function closeSidebar() {
    $("#sidebar").classList.remove("is-open");
    $("#scrim").hidden = true;
  }

  /* ------------------------------- modals ------------------------------ */

  function openModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    $$(".modal").forEach((m) => {
      if (m !== modal) m.hidden = true;
    });
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    if (id === "settings-modal") refreshSettings();
  }

  function closeModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.hidden = true;
    if (id === "player-modal") stopPlayback();
    if (id === "logs-modal") state.activeLogId = null;
    if (!$$(".modal").some((m) => !m.hidden)) document.body.style.overflow = "";
  }

  function closeAllModals() {
    $$(".modal").forEach((m) => (m.hidden = true));
    stopPlayback();
    document.body.style.overflow = "";
  }

  function stopPlayback() {
    const video = $("#video-player");
    const audio = $("#audio-player");
    if (video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.hidden = true;
    }
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    $("#audio-stage").hidden = true;
  }

  /* ------------------------------- health ------------------------------ */

  function applyBinaries(binaries) {
    state.binaries = binaries;
    const ytOk = Boolean(binaries?.ytDlpVersion);
    const ffOk = Boolean(binaries?.ffmpegVersion);
    const set = (dotId, valueId, ok, text) => {
      const dot = document.getElementById(dotId);
      const value = document.getElementById(valueId);
      if (dot) dot.className = `dot ${ok ? "dot-green" : "dot-red"}`;
      if (value) value.textContent = text;
    };
    set("engine-ytdlp-dot", "engine-ytdlp-value", ytOk, ytOk ? "ready" : "missing");
    set("engine-ffmpeg-dot", "engine-ffmpeg-value", ffOk, ffOk ? "ready" : "missing");
    set("set-ytdlp-dot", "set-ytdlp-version", ytOk, binaries?.ytDlpVersion || "not installed");
    set("set-ffmpeg-dot", "set-ffmpeg-version", ffOk, binaries?.ffmpegVersion ? "available" : "not installed");
    const ytPath = $("#set-ytdlp-path");
    if (ytPath) ytPath.textContent = binaries?.ytDlp || "—";
    const ffPath = $("#set-ffmpeg-path");
    if (ffPath) ffPath.textContent = binaries?.ffmpeg || "—";
    const note = $("#engine-note");
    if (note && binaries?.lastError) {
      note.textContent = binaries.lastError;
    }
  }

  async function refreshHealth() {
    try {
      const data = await api("/api/health");
      state.health = data;
      const active = data.activeRecordings || 0;
      const syncPill = $("#pill-sync");
      if (syncPill) {
        syncPill.innerHTML = `<span class="dot dot-green"></span> engine online`;
      }
      const activePill = $("#pill-active");
      if (activePill) {
        activePill.innerHTML = `<span class="dot ${active ? "dot-live" : "dot-green"}"></span> ${active} active`;
      }
      const diskValue = $("#engine-disk-value");
      if (diskValue) diskValue.textContent = fmtBytes(data.disk?.freeBytes);

      $("#hero-stat-library").textContent = String(data.totalRecordings || 0);
      $("#hero-stat-bytes").textContent = fmtBytes(data.libraryBytes);
      $("#hero-stat-batches").textContent = String(data.totalBatches || 0);
      $("#nav-count-library").textContent = String(data.totalRecordings || 0);
      $("#nav-count-batches").textContent = String(data.totalBatches || 0);

      applyBinaries(data.binaries || {});
      applyHealthToSettings(data);
      renderBinariesStatus(data.binaries);
    } catch {
      const syncPill = $("#pill-sync");
      if (syncPill) syncPill.innerHTML = `<span class="dot dot-red"></span> offline`;
    }
  }

  function renderBinariesStatus(binaries) {
    const banner = $("#binaries-banner");
    if (!banner) return;
    const missing = !binaries?.ytDlpVersion;
    banner.hidden = !missing;
  }

  function applyHealthToSettings(data) {
    if (!data) return;
    const addr = $("#set-address");
    if (addr) addr.textContent = `${location.host}`;
    const up = $("#set-uptime");
    if (up) up.textContent = fmtUptime(data.uptimeSec);
    const active = $("#set-active");
    if (active) active.textContent = String(data.activeRecordings || 0);
    const storage = $("#set-storage");
    if (storage) storage.textContent = fmtBytes(data.libraryBytes);

    const cookies = $("#cookies-status");
    if (cookies) {
      cookies.textContent = data.cookiesConfigured
        ? "Cookies are configured — used for age-restricted or blocked requests."
        : "No cookies configured.";
    }
    const oauth = $("#oauth-status");
    const yt = data.youtubeOAuth || {};
    if (oauth) {
      oauth.textContent = yt.authorized
        ? `Connected${yt.channelTitle ? ` as ${yt.channelTitle}` : ""}. Recordings can be uploaded privately.`
        : "Not connected. Add a Google OAuth client secret to enable private uploads.";
    }
  }

  async function refreshSettings() {
    await refreshHealth();
    try {
      const data = await api("/api/system/binaries");
      applyBinaries(data);
    } catch {
      /* ignore */
    }
    try {
      const cookies = await api("/api/cookies/status");
      const el = $("#cookies-status");
      if (el) {
        el.textContent = cookies.configured
          ? `Cookies active · updated ${relTime(cookies.updatedAt)} · ${fmtBytes(cookies.sizeBytes)}`
          : "No cookies configured.";
      }
    } catch {
      /* ignore */
    }
  }

  /* ------------------------------ quality ------------------------------ */

  function buildQualityOptions(info, compact = false) {
    const options = [];
    if (!info || info.mediaKind === "playlist") {
      return QUALITY_PRESETS.map((p) => ({ ...p }));
    }

    const heights = Array.isArray(info.availableHeights) ? info.availableHeights.slice() : [];
    const audioOnly = info.mediaKind === "live" || info.mediaKind === "upcoming";
    const maxHeights = compact ? 5 : 7;
    const unique = Array.from(new Set(heights.filter((h) => Number(h) >= 144))).sort((a, b) => b - a);

    if (unique.length > 0) {
      options.push({
        value: "best",
        title: "Best",
        badge: "AUTO",
        sub: `${unique[0]}p max`,
      });
      for (const height of unique.slice(0, maxHeights)) {
        const est = info.estimatedByHeight?.[height];
        options.push({
          value: String(height),
          title: `${height}p`,
          badge: HEIGHT_BADGES[height] || (height >= 1440 ? "2K+" : ""),
          sub: est ? `~${fmtBytes(est)}` : audioOnly ? "live" : "video",
        });
      }
    } else {
      const presetValues = ["best", "2160", "1440", "1080", "720", "480", "360"];
      for (const value of presetValues) {
        const preset = QUALITY_PRESETS.find((p) => p.value === value);
        options.push({ ...preset });
      }
    }

    options.push(
      { value: "mp3", title: "MP3", badge: "AUDIO", sub: "320k · V0" },
      { value: "audio", title: "M4A", badge: "AUDIO", sub: "AAC stream" }
    );
    return options;
  }

  function renderQualityGrid(container, options, selected, onPick) {
    if (!container) return;
    container.innerHTML = options
      .map((opt) => {
        const audio = opt.value === "mp3" || opt.value === "audio";
        return `
          <button type="button" role="radio" aria-checked="${opt.value === selected}"
            class="q-card${opt.value === selected ? " is-selected" : ""}${audio ? " q-audio" : ""}"
            data-q="${escapeHtml(opt.value)}">
            <span class="q-top">
              <span class="q-title">${escapeHtml(opt.title)}</span>
              ${opt.badge ? `<span class="q-badge">${escapeHtml(opt.badge)}</span>` : ""}
            </span>
            <span class="q-sub">${escapeHtml(opt.sub || "")}</span>
          </button>`;
      })
      .join("");
    $$(".q-card", container).forEach((btn) => {
      btn.addEventListener("click", () => onPick(btn.dataset.q));
    });
  }

  function renderStudioQualities() {
    const options = buildQualityOptions(state.inspected);
    if (!options.some((o) => o.value === state.studioQuality)) {
      state.studioQuality = options[0]?.value || "1080";
    }
    renderQualityGrid($("#quality-grid"), options, state.studioQuality, (value) => {
      state.studioQuality = value;
      renderStudioQualities();
      updateCaptureButton();
    });
    $("#quality-hint").textContent = state.inspected
      ? `Detected ${options.filter((o) => /^\d+$/.test(o.value)).length} resolutions`
      : "Auto-detected resolutions appear here";
  }

  function updateCaptureButton() {
    const label = $("#btn-record-label");
    if (!label) return;
    const info = state.inspected;
    const kind = info?.mediaKind;
    const q = state.studioQuality;
    if (kind === "live") label.textContent = "Record live";
    else if (kind === "upcoming") label.textContent = "Schedule capture";
    else if (kind === "short") label.textContent = q === "mp3" ? "Download MP3" : "Download short";
    else if (q === "mp3") label.textContent = "Download MP3";
    else if (q === "audio") label.textContent = "Download M4A";
    else label.textContent = "Download";
  }

  /* ---------------------------- studio view ---------------------------- */

  function detectKindFromUrl(url) {
    if (/\/playlist\?/i.test(url) || /[?&]list=/i.test(url)) {
      if (!/[?&]v=/i.test(url)) return "playlist";
    }
    if (/\/shorts\//i.test(url)) return "short";
    if (/\/live\/?(\?|$)/i.test(url)) return "live";
    return null;
  }

  function setDetectChip(kind) {
    const chip = $("#auto-detect-chip");
    if (!chip) return;
    if (!kind) {
      chip.hidden = true;
      chip.textContent = "";
      return;
    }
    const map = {
      live: ["LIVE", "chip-live"],
      upcoming: ["UPCOMING", "chip-upcoming"],
      short: ["SHORT", "chip-short"],
      video: ["VIDEO", "chip-video"],
      playlist: ["PLAYLIST", "chip-playlist"],
      loading: ["CHECKING", "chip-loading"],
    };
    const [text, cls] = map[kind] || map.video;
    chip.hidden = false;
    chip.className = `detect-chip ${cls}`;
    chip.textContent = text;
  }

  function setChecking(on) {
    const box = $("#checking");
    if (box) box.hidden = !on;
    const status = $("#link-status");
    if (status) {
      status.textContent = on
        ? "Checking the link…"
        : "Paste a link — PrismX checks it, then asks what you want.";
    }
  }

  function closeCapture() {
    const modal = $("#capture-modal");
    if (modal && !modal.hidden) closeModal("capture-modal");
  }

  function openCapture(info) {
    if (!info) return;
    const kind = info.mediaKind || "video";
    const known = { live: "live now", upcoming: "upcoming", short: "short", video: info.wasLive ? "past stream" : "video" };
    const chip = $("#cap-chip");
    if (chip) {
      chip.textContent = known[kind] || "video";
      chip.className = `badge ${kind === "live" ? "badge-live" : "badge-violet"}`;
    }

    $("#cap-title").textContent = info.title || "Untitled";
    const meta = [];
    if (info.channel) meta.push(escapeHtml(info.channel));
    if (info.concurrentViewers != null) {
      meta.push(`${Number(info.concurrentViewers).toLocaleString()} watching`);
    } else if (info.duration) {
      meta.push(fmtDuration(info.duration));
    }
    if (info.width && info.height) meta.push(`${info.width}×${info.height}`);
    if (info.uploadDate) meta.push(escapeHtml(String(info.uploadDate).slice(0, 10)));
    $("#cap-meta").innerHTML = meta.map((bit) => `<span>${bit}</span>`).join("<span>·</span>");

    const thumb = $("#cap-thumb");
    thumb.innerHTML = info.thumbnail ? `<img src="${escapeHtml(info.thumbnail)}" alt="" />` : "";

    const source = $("#cap-source");
    const href = info.url || $("#stream-url").value.trim();
    if (source) {
      source.hidden = !href;
      if (href) source.href = href;
    }

    const isLive = kind === "live" || kind === "upcoming";
    $("#cap-heading").textContent = isLive
      ? kind === "upcoming" ? "This stream hasn't started yet" : "This stream is live"
      : kind === "short" ? "Short ready to download" : "Ready to download";

    toggleLiveOnlyOptions(info);
    state.studioQuality = null;
    renderStudioQualities();
    updateCaptureButton();
    openModal("capture-modal");
    setTimeout(() => $(".q-card.is-selected")?.focus({ preventScroll: true }), 60);
  }

  let inspectTimer = null;
  let inspectSeq = 0;

  async function inspect(url, { silent = false } = {}) {
    if (!url) return;
    const seq = ++inspectSeq;
    state.inspecting = true;
    setDetectChip("loading");
    setChecking(true);
    try {
      const data = await api("/api/inspect", {
        method: "POST",
        body: JSON.stringify({ url }),
      });
      if (seq !== inspectSeq) return null;
      state.inspected = data.info;
      setDetectChip(data.info.mediaKind);
      renderStudioQualities();
      updateCaptureButton();
      toggleLiveOnlyOptions(data.info);
      if (data.info.mediaKind === "playlist") {
        setView("playlist");
        $("#playlist-url").value = data.info.url || url;
        renderPlaylist(data.info);
        if (!silent) toast("Playlist loaded — pick the videos you want.", "success");
      } else {
        openCapture(data.info);
        if (!silent) {
          toast(
            data.info.mediaKind === "live" || data.info.mediaKind === "upcoming"
              ? "Live link detected — choose quality and DVR options."
              : "Link checked — choose a quality.",
            "success"
          );
        }
      }
      return data.info;
    } catch (err) {
      if (seq !== inspectSeq) return null;
      state.inspected = null;
      setDetectChip(null);
      closeCapture();
      renderStudioQualities();
      feedback($("#form-feedback"), err.message);
      if (!silent) toast("Could not read that link.", "error");
      return null;
    } finally {
      if (seq === inspectSeq) {
        state.inspecting = false;
        setChecking(false);
      }
    }
  }

  function toggleLiveOnlyOptions(info) {
    const isLive = Boolean(info && ["live", "upcoming"].includes(info.mediaKind));
    const step = $("#cap-live-step");
    if (step) step.hidden = !isLive;
    const num = $("#cap-name-num");
    if (num) num.textContent = isLive ? "3" : "2";
    $("#wrap-from-start")?.classList.toggle("is-dimmed", !isLive);
    $("#wrap-wait-upcoming")?.classList.toggle("is-dimmed", !isLive);
  }

  async function startCapture({ qualityOverride = null } = {}) {
    const url = ($("#stream-url").value || state.inspected?.url || "").trim();
    const out = $("#form-feedback");
    feedback(out, "");
    if (!url) {
      feedback(out, "Paste a YouTube URL first.");
      return;
    }

    const kind = state.inspected?.mediaKind || detectKindFromUrl(url);
    if (kind === "playlist") {
      setView("playlist");
      $("#playlist-url").value = url;
      loadPlaylist(url);
      return;
    }

    const quality = qualityOverride || state.studioQuality;
    const btn = $("#btn-record");
    const label = $("#btn-record-label");
    const previous = label.textContent;
    btn.disabled = true;
    label.textContent = "Starting…";

    try {
      const data = await api("/api/recordings", {
        method: "POST",
        body: JSON.stringify({
          url,
          quality,
          customTitle: $("#custom-title").value.trim() || null,
          liveFromStart: $("#opt-from-start").checked,
          waitIfUpcoming: $("#opt-wait-upcoming").checked,
        }),
      });
      if (!state.recordings.some((r) => r.id === data.recording.id)) {
        state.recordings.unshift(data.recording);
      }
      toast(
        data.recording.mediaKind === "live"
          ? "Recording started — it will finalize when you stop it."
          : `Download started: ${data.recording.title}`,
        "success"
      );
      closeCapture();
      $("#stream-url").value = "";
      $("#custom-title").value = "";
      state.inspected = null;
      setDetectChip(null);
      renderStudioQualities();
      renderActive();
      renderRecent();
      refreshHealth();
    } catch (err) {
      feedback(out, err.message);
    } finally {
      btn.disabled = false;
      label.textContent = previous;
      updateCaptureButton();
    }
  }

  function renderActive() {
    const section = $("#active-section");
    const grid = $("#active-grid");
    if (!section || !grid) return;
    const active = state.recordings.filter((r) => isActiveStatus(r.status));
    section.hidden = active.length === 0;
    $("#active-summary").textContent = `${active.length} job${active.length === 1 ? "" : "s"} running`;
    grid.innerHTML = active
      .map((rec) => {
        const determinate = rec.status === "downloading" && typeof rec.progress === "number";
        return `
          <article class="active-card" data-id="${escapeHtml(rec.id)}">
            <div class="active-head">
              <span class="dot dot-live"></span>
              <span class="active-title" title="${escapeHtml(rec.title)}">${escapeHtml(rec.title)}</span>
              <span class="active-status">${escapeHtml(statusLabel(rec))}</span>
            </div>
            <div class="progress${determinate ? "" : " is-indeterminate"}">
              <div class="progress-fill" style="width:${determinate ? rec.progress : 35}%"></div>
            </div>
            <div class="active-meta">
              <span>${escapeHtml(rec.channel || "")}</span>
              <span>${fmtBytes(rec.fileSize)}</span>
              <span>${fmtDuration(rec.durationSec)}</span>
              ${rec.speed ? `<span>${escapeHtml(rec.speed)}</span>` : ""}
              ${rec.eta ? `<span>ETA ${escapeHtml(rec.eta)}</span>` : ""}
            </div>
            <div class="media-actions">
              ${
                ["stopping", "finalizing"].includes(rec.status)
                  ? ""
                  : `<button class="btn btn-quiet btn-sm" data-action="stop" data-id="${escapeHtml(rec.id)}">
                       ${rec.mediaKind === "live" || rec.mediaKind === "upcoming" ? "Stop &amp; save" : "Cancel"}
                     </button>`
              }
              <button class="btn btn-quiet btn-sm" data-action="logs" data-id="${escapeHtml(rec.id)}">Logs</button>
            </div>
          </article>`;
      })
      .join("");
  }

  function renderRecent() {
    const grid = $("#recent-grid");
    if (!grid) return;
    const recent = state.recordings.filter((r) => r.status === "completed").slice(0, 6);
    if (recent.length === 0) {
      grid.innerHTML = `<div class="empty-card">Nothing downloaded yet. Paste a link above to get started.</div>`;
      return;
    }
    grid.innerHTML = recent
      .map(
        (rec) => `
        <button class="recent-card" type="button" data-play="${escapeHtml(rec.id)}">
          ${rec.thumbnail ? `<img src="${escapeHtml(rec.thumbnail)}" alt="" loading="lazy" />` : `<span style="width:74px;flex:none"></span>`}
          <span class="recent-info">
            <strong title="${escapeHtml(rec.title)}">${escapeHtml(rec.title)}</strong>
            <span>${escapeHtml(rec.channel || "")}</span>
            <span>${fmtDuration(rec.durationSec)} · ${fmtBytes(rec.fileSize)}</span>
          </span>
        </button>`
      )
      .join("");
  }

  /* ----------------------------- library ------------------------------- */

  function matchesFilter(rec) {
    switch (state.filter) {
      case "active":
        return isActiveStatus(rec.status);
      case "live":
        return rec.mediaKind === "live" || rec.mediaKind === "upcoming";
      case "video":
        return rec.mediaKind === "video";
      case "short":
        return rec.mediaKind === "short";
      case "audio":
        return rec.quality === "mp3" || rec.quality === "audio";
      default:
        return true;
    }
  }

  function videoIdOf(rec) {
    if (rec.videoId) return rec.videoId;
    try {
      const url = new URL(rec.url || "");
      if (url.hostname.includes("youtu.be")) return url.pathname.slice(1);
      return url.searchParams.get("v");
    } catch {
      return null;
    }
  }

  function renderLibrary() {
    const grid = $("#recordings-grid");
    if (!grid) return;
    const q = state.query.trim().toLowerCase();
    const list = state.recordings.filter((rec) => {
      if (!matchesFilter(rec)) return false;
      if (!q) return true;
      return `${rec.title || ""} ${rec.channel || ""} ${rec.filename || ""}`
        .toLowerCase()
        .includes(q);
    });

    list.sort((a, b) => {
      const activeDiff = Number(isActiveStatus(b.status)) - Number(isActiveStatus(a.status));
      if (activeDiff) return activeDiff;
      return new Date(b.startedAt || 0) - new Date(a.startedAt || 0);
    });

    const completed = state.recordings.filter((r) => r.status === "completed" && r.filename);
    const filteredIds = new Set(completed.map((r) => r.id));
    for (const id of Array.from(state.selected)) {
      if (!filteredIds.has(id)) state.selected.delete(id);
    }

    if (list.length === 0) {
      grid.innerHTML = `<div class="empty-card">${
        state.recordings.length === 0
          ? "Your library is empty. Download something from the Studio tab."
          : "No items match this filter."
      }</div>`;
      updateSelectionBar();
      return;
    }

    grid.innerHTML = list
      .map((rec) => {
        const active = isActiveStatus(rec.status);
        const isLiveKind = rec.mediaKind === "live" || rec.mediaKind === "upcoming";
        const isAudio = rec.quality === "mp3" || rec.quality === "audio";

        let kind = "video";
        if (isLiveKind) kind = "live";
        else if (rec.mediaKind === "short") kind = "short";
        else if (isAudio) kind = "audio";
        const kindText = isAudio
          ? rec.quality === "mp3"
            ? "MP3"
            : "M4A"
          : kind.toUpperCase();

        const thumb = rec.thumbnail
          ? `<img src="${escapeHtml(rec.thumbnail)}" alt="" loading="lazy" />`
          : `<span class="thumb-fallback">${PLAY_ICON}</span>`;

        const formatLabel =
          rec.quality === "mp3"
            ? "MP3"
            : rec.quality === "audio"
            ? "M4A"
            : rec.height
            ? `${rec.height}p`
            : String(rec.quality || "").toUpperCase();

        const canPlay = rec.status === "completed" && rec.filename;
        const checked = state.selected.has(rec.id);
        const determinate = rec.status === "downloading" && typeof rec.progress === "number";

        return `
          <article class="media-card${checked ? " is-selected" : ""}" data-id="${escapeHtml(rec.id)}">
            <label class="select-box" title="Select for ZIP">
              <input type="checkbox" data-select-id="${escapeHtml(rec.id)}"
                ${canPlay ? "" : "disabled"} ${checked ? "checked" : ""} />
            </label>
            <button class="media-thumb" type="button" ${canPlay ? `data-play="${escapeHtml(rec.id)}"` : 'tabindex="-1"'}>
              ${thumb}
              <span class="kind-badge kind-${kind}">${kindText}</span>
              ${rec.durationSec ? `<span class="dur-tag">${fmtDuration(rec.durationSec)}</span>` : ""}
              ${canPlay ? `<span class="thumb-play"><span>${PLAY_ICON}</span></span>` : ""}
            </button>
            <div class="media-body">
              <div class="media-top">
                <span class="status-badge status-${escapeHtml(rec.status)}">${escapeHtml(statusLabel(rec))}</span>
                <h4 class="media-title" title="${escapeHtml(rec.title)}">${escapeHtml(rec.title)}</h4>
              </div>
              <p class="media-channel">${escapeHtml(rec.channel || "Unknown channel")}</p>
              <div class="meta-row">
                <span class="meta-tag">${escapeHtml(formatLabel)}</span>
                <span class="meta-tag">${fmtBytes(rec.fileSize)}</span>
                ${rec.speed ? `<span class="meta-tag">${escapeHtml(rec.speed)}</span>` : ""}
                <span class="meta-tag">${relTime(rec.startedAt)}</span>
              </div>
              ${
                active
                  ? `<div class="progress${determinate ? "" : " is-indeterminate"}">
                       <div class="progress-fill" style="width:${determinate ? rec.progress : 35}%"></div>
                     </div>`
                  : ""
              }
              ${rec.error ? `<p class="error-note">${escapeHtml(rec.error)}</p>` : ""}
              ${rec.uploadError ? `<p class="error-note">Upload: ${escapeHtml(rec.uploadError)}</p>` : ""}
              <div class="media-actions">
                ${
                  active && !["stopping", "finalizing"].includes(rec.status)
                    ? `<button class="btn btn-quiet btn-sm" data-action="stop" data-id="${escapeHtml(rec.id)}">
                         ${isLiveKind ? "Stop &amp; save" : "Cancel"}
                       </button>`
                    : ""
                }
                ${
                  canPlay
                    ? `<a class="btn btn-quiet btn-sm" href="/api/recordings/${encodeURIComponent(rec.id)}/download" download>Save</a>`
                    : ""
                }
                ${
                  rec.status === "completed" && rec.uploadStatus === "uploading"
                    ? `<span class="status-badge status-finalizing">upload ${rec.uploadProgress || 0}%</span>`
                    : ""
                }
                ${
                  rec.status === "completed" && rec.uploadStatus === "uploaded" && rec.youtubeUrl
                    ? `<a class="btn btn-quiet btn-sm" href="${escapeHtml(rec.youtubeUrl)}" target="_blank" rel="noopener">YouTube ↗</a>`
                    : ""
                }
                ${
                  canPlay && !rec.uploadStatus
                    ? `<button class="btn btn-quiet btn-sm" data-action="upload" data-id="${escapeHtml(rec.id)}">Upload</button>`
                    : ""
                }
                <button class="btn btn-quiet btn-sm" data-action="logs" data-id="${escapeHtml(rec.id)}">Logs</button>
                <button class="btn btn-danger-ghost btn-sm" data-action="delete" data-id="${escapeHtml(rec.id)}">Delete</button>
              </div>
            </div>
          </article>`;
      })
      .join("");

    updateSelectionBar();
  }

  function updateSelectionBar() {
    const bar = $("#selection-bar");
    if (!bar) return;
    const show = state.view === "library" && state.selected.size > 0;
    bar.hidden = !show;
    if (show) $("#selection-count").textContent = String(state.selected.size);
  }

  function openPlayer(id) {
    const rec = state.recordings.find((r) => r.id === id);
    if (!rec || rec.status !== "completed") return;
    const src = `/api/recordings/${encodeURIComponent(rec.id)}/stream`;
    $("#player-title").textContent = rec.title || "Playback";
    $("#player-badge").textContent =
      rec.quality === "mp3" ? "MP3" : rec.quality === "audio" ? "M4A" : rec.height ? `${rec.height}p` : "video";
    const download = $("#player-download");
    download.href = `/api/recordings/${encodeURIComponent(rec.id)}/download`;
    download.setAttribute("download", rec.filename || "media");

    const isAudio = rec.quality === "mp3" || rec.quality === "audio" || !rec.height;
    const video = $("#video-player");
    const audio = $("#audio-player");
    if (isAudio) {
      video.hidden = true;
      $("#audio-stage").hidden = false;
      $("#audio-subtitle").textContent = `${rec.channel || "Audio"} · ${fmtBytes(rec.fileSize)}`;
      audio.src = src;
      openModal("player-modal");
      audio.play().catch(() => {});
    } else {
      $("#audio-stage").hidden = true;
      video.hidden = false;
      video.src = src;
      openModal("player-modal");
      video.play().catch(() => {});
    }
  }

  async function openLogs(id) {
    const rec = state.recordings.find((r) => r.id === id);
    state.activeLogId = id;
    $("#logs-title").textContent = rec?.title || "Capture logs";
    $("#logs-output").textContent = "Loading…";
    openModal("logs-modal");
    await loadLogs(id);
  }

  async function loadLogs(id) {
    try {
      const data = await api(`/api/recordings/${encodeURIComponent(id)}/logs`);
      const out = $("#logs-output");
      out.textContent = (data.lines || []).join("\n") || "No logs yet.";
      out.scrollTop = out.scrollHeight;
    } catch (err) {
      $("#logs-output").textContent = err.message;
    }
  }

  async function deleteRecording(id) {
    const rec = state.recordings.find((r) => r.id === id);
    const label = rec?.title ? `"${rec.title}"` : "this item";
    if (!confirm(`Delete ${label} and its file from disk? This cannot be undone.`)) return;
    try {
      await api(`/api/recordings/${encodeURIComponent(id)}`, { method: "DELETE" });
      state.recordings = state.recordings.filter((r) => r.id !== id);
      state.selected.delete(id);
      renderCurrent();
      refreshHealth();
      toast("Deleted.", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function stopRecording(id) {
    try {
      await api(`/api/recordings/${encodeURIComponent(id)}/stop`, { method: "POST" });
      toast("Stopping — the file will be finalized.", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function uploadRecording(id) {
    try {
      await api(`/api/recordings/${encodeURIComponent(id)}/upload`, {
        method: "POST",
        body: JSON.stringify({ privacyStatus: "private" }),
      });
      toast("Upload queued as a private video.", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function zipSelected() {
    const ids = Array.from(state.selected);
    if (ids.length === 0) return;
    const btn = $("#btn-zip-selected");
    btn.disabled = true;
    const previous = btn.textContent;
    btn.textContent = "Building ZIP…";
    try {
      const res = await fetch("/api/recordings/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "ZIP build failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `prismx_${ids.length}_items.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      toast(`ZIP with ${ids.length} files downloaded.`, "success");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = previous;
    }
  }

  /* ------------------------------- bulk -------------------------------- */

  const LINK_RE = /https?:\/\/[^\s,;"'<>]+/gi;

  function extractLinks(text) {
    const matches = String(text || "").match(LINK_RE) || [];
    const seen = new Set();
    const out = [];
    for (const raw of matches) {
      try {
        const url = new URL(raw.trim());
        if (!/youtube\.com$|youtu\.be$|youtube-nocookie\.com$/i.test(url.hostname.replace(/^www\.|^m\.|^music\./, ""))) {
          continue;
        }
        const normalized = url.toString();
        if (!seen.has(normalized)) {
          seen.add(normalized);
          out.push(normalized);
        }
      } catch {
        /* ignore */
      }
    }
    return out;
  }

  function shortLinkLabel(url) {
    try {
      const parsed = new URL(url);
      if (parsed.searchParams.get("list")) return `playlist · ${parsed.searchParams.get("list").slice(0, 12)}`;
      const id = parsed.searchParams.get("v") || parsed.pathname.split("/").filter(Boolean).pop();
      if (/shorts/.test(parsed.pathname)) return `short · ${id}`;
      return id ? `video · ${id}` : url;
    } catch {
      return url;
    }
  }

  function syncBulkChips() {
    const urls = extractLinks($("#bulk-urls").value);
    $("#bulk-link-count").textContent = `${urls.length} link${urls.length === 1 ? "" : "s"}`;
    const chips = $("#bulk-chips");
    chips.innerHTML = urls
      .map(
        (url, idx) => `
        <span class="chip" title="${escapeHtml(url)}">
          <span class="chip-text">${idx + 1}. ${escapeHtml(shortLinkLabel(url))}</span>
          <button class="chip-x" type="button" data-remove-link="${escapeHtml(url)}" aria-label="Remove">×</button>
        </span>`
      )
      .join("");
    return urls;
  }

  function removeBulkLink(url) {
    const textarea = $("#bulk-urls");
    textarea.value = textarea.value
      .split(/\s+/)
      .filter((token) => token !== url)
      .join("\n");
    syncBulkChips();
  }

  async function startBulk() {
    const out = $("#bulk-feedback");
    feedback(out, "");
    const urls = extractLinks($("#bulk-urls").value);
    if (urls.length === 0) {
      feedback(out, "Paste at least one YouTube link.");
      return;
    }
    const btn = $("#btn-bulk-start");
    btn.disabled = true;
    const previous = btn.textContent;
    btn.textContent = "Queuing…";
    try {
      const data = await api("/api/batches", {
        method: "POST",
        body: JSON.stringify({
          urls,
          title: $("#bulk-title").value.trim(),
          quality: state.bulkQuality,
          concurrency: Number($("#bulk-concurrency").value || 2),
          createZip: $("#bulk-zip").checked,
        }),
      });
      if (!state.batches.some((b) => b.id === data.batch.id)) state.batches.unshift(data.batch);
      $("#bulk-urls").value = "";
      $("#bulk-title").value = "";
      syncBulkChips();
      toast(`Batch started — ${data.batch.totalCount} item(s) queued.`, "success");
      setView("batches");
      renderBatches();
      refreshHealth();
    } catch (err) {
      feedback(out, err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = previous;
    }
  }

  /* ----------------------------- playlist ------------------------------ */

  function renderPlaylist(info) {
    state.playlist = info;
    $("#playlist-browser").hidden = false;
    $("#pl-title").textContent = info.title || "Playlist";
    $("#pl-meta").textContent = `${info.channel || "YouTube"} · ${info.itemCount || 0} videos`;
    $("#pl-count").textContent = `${info.itemCount || 0} videos`;
    const thumb = $("#pl-thumb");
    if (info.thumbnail) {
      thumb.src = info.thumbnail;
      thumb.hidden = false;
    } else {
      thumb.hidden = true;
    }
    (info.entries || []).forEach((entry) => {
      if (entry._selected === undefined) entry._selected = true;
    });
    renderPlaylistQualities();
    renderPlaylistEntries();
  }

  function renderPlaylistQualities() {
    const options = buildQualityOptions(null, true).filter((opt) =>
      ["best", "1080", "720", "480", "mp3", "audio"].includes(opt.value)
    );
    if (!options.some((o) => o.value === state.playlistQuality)) {
      state.playlistQuality = options[options.length - 2]?.value || "mp3";
    }
    renderQualityGrid($("#pl-quality-grid"), options, state.playlistQuality, (value) => {
      state.playlistQuality = value;
      renderPlaylistQualities();
    });
  }

  function renderPlaylistEntries() {
    if (!state.playlist) return;
    const q = $("#pl-filter").value.trim().toLowerCase();
    const entries = (state.playlist.entries || []).filter((entry) => {
      if (!q) return true;
      return `${entry.title || ""} ${entry.channel || ""}`.toLowerCase().includes(q);
    });

    $("#playlist-entries").innerHTML =
      entries
        .map(
          (entry) => `
        <label class="pl-row">
          <input type="checkbox" data-pl-idx="${entry.index}" ${entry._selected !== false ? "checked" : ""} />
          <span class="pl-index">${entry.index}</span>
          <span class="pl-thumb">${entry.thumbnail ? `<img src="${escapeHtml(entry.thumbnail)}" alt="" loading="lazy" />` : ""}</span>
          <span class="pl-info">
            <span class="pl-name">${escapeHtml(entry.title || "Untitled")}</span>
            <span class="pl-sub">${escapeHtml(entry.channel || "")}</span>
          </span>
          <span class="pl-dur">${entry.duration ? fmtDuration(entry.duration) : ""}</span>
        </label>`
        )
        .join("") || `<div class="empty-card" style="border:0">No tracks match this filter.</div>`;

    updatePlaylistCount();
  }

  function selectedPlaylistEntries() {
    return (state.playlist?.entries || []).filter((entry) => entry._selected !== false);
  }

  function updatePlaylistCount() {
    const count = selectedPlaylistEntries().length;
    $("#pl-selected-label").textContent = `${count} selected`;
    const btn = $("#btn-pl-download");
    btn.textContent = `Download ${count}`;
    btn.disabled = count === 0;
  }

  async function loadPlaylist(url) {
    const out = $("#playlist-feedback");
    feedback(out, "");
    const btn = $("#btn-load-playlist");
    btn.disabled = true;
    const previous = btn.textContent;
    btn.textContent = "Loading…";
    try {
      const data = await api("/api/inspect", {
        method: "POST",
        body: JSON.stringify({ url, mode: "playlist" }),
      });
      if (data.info.mediaKind !== "playlist") {
        throw new Error("That URL is not a playlist. Paste a /playlist?list=… link.");
      }
      renderPlaylist(data.info);
      toast(`Loaded ${data.info.itemCount || 0} videos.`, "success");
    } catch (err) {
      feedback(out, err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = previous;
    }
  }

  async function downloadPlaylistSelection() {
    const entries = selectedPlaylistEntries();
    if (entries.length === 0) return;
    const btn = $("#btn-pl-download");
    btn.disabled = true;
    try {
      const data = await api("/api/batches", {
        method: "POST",
        body: JSON.stringify({
          urls: entries.map((e) => e.url),
          title: state.playlist?.title || "Playlist",
          quality: state.playlistQuality,
          concurrency: 2,
          createZip: $("#pl-zip").checked,
        }),
      });
      if (!state.batches.some((b) => b.id === data.batch.id)) state.batches.unshift(data.batch);
      toast(`Playlist batch queued — ${data.batch.totalCount} item(s).`, "success");
      setView("batches");
      renderBatches();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      updatePlaylistCount();
    }
  }

  /* ------------------------------ batches ------------------------------ */

  function renderBatches() {
    const host = $("#batches-list");
    if (!host) return;
    if (state.batches.length === 0) {
      host.innerHTML = `<div class="empty-card">No batches yet. Use <strong>Bulk &amp; ZIP</strong> or a playlist to queue many downloads at once.</div>`;
      return;
    }

    host.innerHTML = state.batches
      .map((batch) => {
        const statusCls = `status-${escapeHtml(batch.status)}`;
        const done = (batch.completedCount || 0) + (batch.failedCount || 0);
        const running = ["running", "zipping"].includes(batch.status);
        return `
        <article class="batch-card card" data-batch-id="${escapeHtml(batch.id)}">
          <div class="batch-head">
            <div class="batch-titlewrap">
              <div style="display:flex;align-items:center;gap:9px;flex-wrap:wrap">
                <span class="status-badge ${statusCls}">${escapeHtml(batch.status)}</span>
                <h3>${escapeHtml(batch.title || "Batch")}</h3>
              </div>
              <div class="batch-stats">
                <span>${escapeHtml(String(batch.quality || "").toUpperCase())}</span>
                <span>·</span>
                <span>${done}/${batch.totalCount}</span>
                <span>·</span>
                <span>${batch.progress || 0}%</span>
                ${batch.failedCount ? `<span style="color:#fca5a5">· ${batch.failedCount} failed</span>` : ""}
                ${batch.zipSize ? `<span>· ZIP ${fmtBytes(batch.zipSize)}</span>` : ""}
                <span>· ${relTime(batch.createdAt)}</span>
              </div>
            </div>
            <div class="batch-actions">
              ${
                running
                  ? `<button class="btn btn-quiet btn-sm" data-batch-action="cancel" data-id="${escapeHtml(batch.id)}">Cancel</button>`
                  : ""
              }
              ${
                batch.zipFilename
                  ? `<a class="btn btn-accent btn-sm" href="/api/batches/${encodeURIComponent(batch.id)}/zip" download>Download ZIP</a>`
                  : ""
              }
              <button class="btn btn-danger-ghost btn-sm" data-batch-action="delete" data-id="${escapeHtml(batch.id)}">Delete</button>
            </div>
          </div>
          <div class="progress${running ? "" : ""}">
            <div class="progress-fill" style="width:${batch.progress || 0}%"></div>
          </div>
          ${batch.error ? `<p class="error-note" style="margin-top:10px">${escapeHtml(batch.error)}</p>` : ""}
          <div class="batch-items">
            ${(batch.items || [])
              .map(
                (item) => `
                <div class="batch-item" title="${escapeHtml(item.error || item.title || item.url)}">
                  <span class="bi-index">${String(item.index).padStart(2, "0")}</span>
                  <span class="bi-title">${escapeHtml(item.title || shortLinkLabel(item.url))}</span>
                  <span class="status-badge status-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span>
                </div>`
              )
              .join("")}
          </div>
        </article>`;
      })
      .join("");
  }

  /* ------------------------------ watchers ----------------------------- */

  function renderWatchers() {
    const host = $("#watchers-list");
    if (!host) return;
    if (state.watchers.length === 0) {
      host.innerHTML = `<div class="empty-card">No auto-watchers yet. Add a channel <code>/live</code> URL and PrismX records automatically when it goes live.</div>`;
      return;
    }
    host.innerHTML = state.watchers
      .map(
        (watcher) => `
        <article class="watcher-card" data-id="${escapeHtml(watcher.id)}">
          <div class="watcher-main">
            <div class="watcher-name">
              <span class="status-badge ${watcher.enabled ? "status-completed" : "status-paused"}">
                ${watcher.enabled ? "watching" : "paused"}
              </span>
              ${escapeHtml(watcher.label || watcher.url)}
            </div>
            <span class="watcher-url">${escapeHtml(watcher.url)}</span>
            <div class="batch-stats">
              <span>${escapeHtml(watcher.quality)}</span>
              <span>· every ${watcher.pollIntervalSec}s</span>
              <span>· checked ${relTime(watcher.lastCheckedAt)}</span>
              <span>· ${escapeHtml(watcher.lastStatus || "pending")}</span>
            </div>
            ${watcher.lastError ? `<p class="error-note">${escapeHtml(watcher.lastError)}</p>` : ""}
          </div>
          <div class="batch-actions">
            <button class="btn btn-quiet btn-sm" data-watcher-action="check" data-id="${escapeHtml(watcher.id)}">Check now</button>
            <button class="btn btn-quiet btn-sm" data-watcher-action="toggle" data-id="${escapeHtml(watcher.id)}">
              ${watcher.enabled ? "Pause" : "Resume"}
            </button>
            <button class="btn btn-danger-ghost btn-sm" data-watcher-action="delete" data-id="${escapeHtml(watcher.id)}">Delete</button>
          </div>
        </article>`
      )
      .join("");
  }

  async function addWatcher(e) {
    e.preventDefault();
    const out = $("#watcher-feedback");
    feedback(out, "");
    const url = $("#watcher-url").value.trim();
    if (!url) {
      feedback(out, "Enter a channel live URL.");
      return;
    }
    try {
      const data = await api("/api/watchers", {
        method: "POST",
        body: JSON.stringify({
          url,
          label: $("#watcher-label").value.trim(),
          quality: $("#watcher-quality").value,
          pollIntervalSec: Number($("#watcher-interval").value || 45),
        }),
      });
      state.watchers.unshift(data.watcher);
      $("#watcher-url").value = "";
      $("#watcher-label").value = "";
      renderWatchers();
      toast("Watcher added.", "success");
    } catch (err) {
      feedback(out, err.message);
    }
  }

  /* -------------------------------- SSE -------------------------------- */

  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderCurrent();
      if (!$("#selection-bar").hidden) updateSelectionBar();
    });
  }

  function connectEvents() {
    const source = new EventSource("/api/events");
    source.onopen = () => {
      const pill = $("#pill-sync");
      if (pill) pill.innerHTML = `<span class="dot dot-green"></span> live sync`;
    };
    source.onerror = () => {
      const pill = $("#pill-sync");
      if (pill) pill.innerHTML = `<span class="dot dot-amber"></span> reconnecting`;
    };
    source.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      const { type, payload } = message || {};
      if (type === "recording:updated" && payload) {
        const idx = state.recordings.findIndex((r) => r.id === payload.id);
        if (idx === -1) state.recordings.unshift(payload);
        else state.recordings[idx] = payload;
        scheduleRender();
        if (state.activeLogId === payload.id && !$("#logs-modal").hidden) {
          const out = $("#logs-output");
          out.textContent = (payload.logsTail || []).join("\n") || "No logs yet.";
          out.scrollTop = out.scrollHeight;
        }
        if (["completed", "failed", "stopped"].includes(payload.status)) {
          refreshHealth();
        }
      } else if (type === "recording:deleted" && payload) {
        state.recordings = state.recordings.filter((r) => r.id !== payload.id);
        state.selected.delete(payload.id);
        scheduleRender();
      } else if (type === "batch:updated" && payload) {
        const idx = state.batches.findIndex((b) => b.id === payload.id);
        if (idx === -1) state.batches.unshift(payload);
        else state.batches[idx] = payload;
        if (state.view === "batches") scheduleRender();
        $("#nav-count-batches").textContent = String(state.batches.length);
      } else if (type === "batch:deleted" && payload) {
        state.batches = state.batches.filter((b) => b.id !== payload.id);
        if (state.view === "batches") scheduleRender();
      } else if (type === "watcher:updated" && payload) {
        const idx = state.watchers.findIndex((w) => w.id === payload.id);
        if (idx === -1) state.watchers.unshift(payload);
        else state.watchers[idx] = payload;
        if (state.view === "watchers") scheduleRender();
      } else if (type === "binaries:updated" && payload) {
        applyBinaries(payload || {});
        toast("Media engine updated.", "success");
      }
    };
  }

  /* ------------------------------ settings ----------------------------- */

  async function saveCookies() {
    const content = $("#cookies-input").value.trim();
    if (!content) {
      toast("Paste cookies.txt content first.", "error");
      return;
    }
    try {
      await api("/api/cookies", { method: "POST", body: JSON.stringify({ content }) });
      $("#cookies-input").value = "";
      toast("Cookies saved.", "success");
      refreshSettings();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function clearCookies() {
    try {
      await api("/api/cookies", { method: "DELETE" });
      toast("Cookies removed.", "success");
      refreshSettings();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function installBinaries() {
    const btn = $("#btn-install-binaries");
    btn.disabled = true;
    btn.textContent = "Installing…";
    try {
      await api("/api/system/binaries/install", { method: "POST", body: "{}" });
      toast("Downloading yt-dlp and ffmpeg into ./bin — this can take a minute.", "success");
      const timer = setInterval(async () => {
        try {
          const status = await api("/api/system/binaries");
          applyBinaries(status);
          if (!status.installing) {
            clearInterval(timer);
            btn.disabled = false;
            btn.textContent = "Install / repair";
            renderBinariesStatus(status);
            refreshHealth();
          }
        } catch {
          clearInterval(timer);
          btn.disabled = false;
          btn.textContent = "Install / repair";
        }
      }, 3000);
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
      btn.textContent = "Install / repair";
    }
  }

  async function oauthGetLink() {
    try {
      const data = await api("/api/youtube/auth-url?redirectUri=http://localhost");
      window.open(data.url, "_blank", "noopener");
      toast("Authorize in the new tab, then paste the redirected URL below.");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function oauthExchange() {
    const code = $("#oauth-code").value.trim();
    if (!code) {
      toast("Paste the redirected URL or authorization code.", "error");
      return;
    }
    try {
      await api("/api/youtube/exchange", {
        method: "POST",
        body: JSON.stringify({ code, redirectUri: "http://localhost" }),
      });
      $("#oauth-code").value = "";
      toast("YouTube connected.", "success");
      refreshSettings();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function oauthDisconnect() {
    try {
      await api("/api/youtube/token", { method: "DELETE" });
      toast("YouTube disconnected.", "success");
      refreshSettings();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  /* ------------------------------- events ------------------------------ */

  function bind() {
    $$("[data-nav]").forEach((el) =>
      el.addEventListener("click", (event) => {
        event.preventDefault();
        setView(el.dataset.nav);
      })
    );

    $("#btn-menu")?.addEventListener("click", () =>
      $("#sidebar").classList.contains("is-open") ? closeSidebar() : openSidebar()
    );
    $("#scrim")?.addEventListener("click", closeSidebar);

    $("#btn-top-settings")?.addEventListener("click", () => openModal("settings-modal"));
    $("#btn-open-settings")?.addEventListener("click", () => openModal("settings-modal"));
    $$("[data-close]").forEach((btn) =>
      btn.addEventListener("click", () => closeModal(btn.dataset.close))
    );
    $$(".modal").forEach((modal) => {
      modal.addEventListener("click", (event) => {
        if (event.target === modal) closeModal(modal.id);
      });
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeAllModals();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setView("studio");
        $("#stream-url").focus();
      }
    });

    // studio
    $("#capture-form").addEventListener("submit", (event) => {
      event.preventDefault();
      startCapture();
    });
    $("#link-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const url = $("#stream-url").value.trim();
      if (!url) {
        feedback($("#form-feedback"), "Paste a YouTube link first.");
        return;
      }
      feedback($("#form-feedback"), "");
      inspect(url);
    });

    document.addEventListener("paste", (event) => {
      const el = document.activeElement;
      if (el && /^(input|textarea)$/i.test(el.tagName)) return;
      const text = (event.clipboardData?.getData("text") || "").trim();
      if (!/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(text)) return;
      event.preventDefault();
      setView("studio");
      $("#stream-url").value = text;
      inspect(text);
    });
    $("#btn-save-mp3").addEventListener("click", () => {
      state.studioQuality = "mp3";
      renderStudioQualities();
      startCapture({ qualityOverride: "mp3" });
    });

    let debounce = null;
    $("#stream-url").addEventListener("input", () => {
      const value = $("#stream-url").value.trim();
      clearTimeout(debounce);
      feedback($("#form-feedback"), "");
      if (!value) {
        state.inspected = null;
        setDetectChip(null);
        closeCapture();
        renderStudioQualities();
        return;
      }
      if (state.inspected && !$("#capture-modal").hidden) closeCapture();
      const hinted = detectKindFromUrl(value);
      if (hinted) setDetectChip(hinted);
      if (/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(value)) {
        debounce = setTimeout(() => {
          if ($("#stream-url").value.trim() === value) inspect(value, { silent: true });
        }, 650);
      }
    });

    // bulk
    $("#bulk-urls").addEventListener("input", syncBulkChips);
    $("#bulk-urls").addEventListener("paste", () => setTimeout(syncBulkChips, 30));
    $("#btn-bulk-clear").addEventListener("click", () => {
      $("#bulk-urls").value = "";
      syncBulkChips();
    });
    $("#btn-bulk-paste").addEventListener("click", async () => {
      try {
        const text = await navigator.clipboard.readText();
        const textarea = $("#bulk-urls");
        textarea.value = textarea.value.trim() ? `${textarea.value.trim()}\n${text}` : text;
        syncBulkChips();
      } catch {
        toast("Clipboard access was blocked — paste manually.", "error");
      }
    });
    $("#bulk-chips").addEventListener("click", (event) => {
      const btn = event.target.closest("[data-remove-link]");
      if (btn) removeBulkLink(btn.dataset.removeLink);
    });
    $("#bulk-form").addEventListener("submit", (event) => {
      event.preventDefault();
      startBulk();
    });

    // playlist
    $("#playlist-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const url = $("#playlist-url").value.trim();
      if (url) loadPlaylist(url);
    });
    $("#pl-filter").addEventListener("input", renderPlaylistEntries);
    $("#playlist-entries").addEventListener("change", (event) => {
      const cb = event.target.closest("[data-pl-idx]");
      if (!cb || !state.playlist) return;
      const entry = state.playlist.entries.find((e) => e.index === Number(cb.dataset.plIdx));
      if (entry) entry._selected = cb.checked;
      updatePlaylistCount();
    });
    $("#btn-pl-all").addEventListener("click", () => {
      state.playlist?.entries.forEach((e) => (e._selected = true));
      renderPlaylistEntries();
    });
    $("#btn-pl-none").addEventListener("click", () => {
      state.playlist?.entries.forEach((e) => (e._selected = false));
      renderPlaylistEntries();
    });
    $("#btn-pl-download").addEventListener("click", downloadPlaylistSelection);

    // library
    $("#library-search").addEventListener("input", (event) => {
      state.query = event.target.value;
      renderLibrary();
    });
    $("#library-filters").addEventListener("click", (event) => {
      const btn = event.target.closest("[data-filter]");
      if (!btn) return;
      state.filter = btn.dataset.filter;
      $$("#library-filters .chip").forEach((chip) =>
        chip.classList.toggle("is-active", chip === btn)
      );
      renderLibrary();
    });
    $("#recordings-grid").addEventListener("change", (event) => {
      const cb = event.target.closest("[data-select-id]");
      if (!cb) return;
      if (cb.checked) state.selected.add(cb.dataset.selectId);
      else state.selected.delete(cb.dataset.selectId);
      cb.closest(".media-card")?.classList.toggle("is-selected", cb.checked);
      updateSelectionBar();
    });
    $("#recordings-grid").addEventListener("click", (event) => {
      const play = event.target.closest("[data-play]");
      if (play) {
        openPlayer(play.dataset.play);
        return;
      }
      const actionBtn = event.target.closest("[data-action]");
      if (!actionBtn) return;
      const id = actionBtn.dataset.id;
      if (actionBtn.dataset.action === "stop") stopRecording(id);
      else if (actionBtn.dataset.action === "logs") openLogs(id);
      else if (actionBtn.dataset.action === "delete") deleteRecording(id);
      else if (actionBtn.dataset.action === "upload") uploadRecording(id);
    });
    $("#recent-grid").addEventListener("click", (event) => {
      const card = event.target.closest("[data-play]");
      if (card) openPlayer(card.dataset.play);
    });
    $("#active-grid").addEventListener("click", (event) => {
      const btn = event.target.closest("[data-action]");
      if (!btn) return;
      if (btn.dataset.action === "stop") stopRecording(btn.dataset.id);
      if (btn.dataset.action === "logs") openLogs(btn.dataset.id);
    });
    $("#btn-select-completed").addEventListener("click", () => {
      state.recordings
        .filter((r) => r.status === "completed" && r.filename)
        .forEach((r) => state.selected.add(r.id));
      renderLibrary();
    });
    $("#btn-clear-selection").addEventListener("click", () => {
      state.selected.clear();
      renderLibrary();
    });
    $("#btn-zip-selected").addEventListener("click", zipSelected);
    $("#btn-delete-selected").addEventListener("click", async () => {
      const ids = Array.from(state.selected);
      if (ids.length === 0) return;
      if (!confirm(`Delete ${ids.length} item(s) and their files from disk?`)) return;
      for (const id of ids) {
        try {
          await api(`/api/recordings/${encodeURIComponent(id)}`, { method: "DELETE" });
        } catch {
          /* keep going */
        }
      }
      state.recordings = state.recordings.filter((r) => !state.selected.has(r.id));
      state.selected.clear();
      renderLibrary();
      refreshHealth();
      toast("Selected items deleted.", "success");
    });

    // batches
    $("#batches-list").addEventListener("click", async (event) => {
      const btn = event.target.closest("[data-batch-action]");
      if (!btn) return;
      const id = btn.dataset.id;
      try {
        if (btn.dataset.batchAction === "cancel") {
          await api(`/api/batches/${encodeURIComponent(id)}/cancel`, { method: "POST" });
          toast("Cancelling batch…");
        } else if (btn.dataset.batchAction === "delete") {
          if (!confirm("Delete this batch? Files it produced stay in the library.")) return;
          await api(`/api/batches/${encodeURIComponent(id)}`, { method: "DELETE" });
          state.batches = state.batches.filter((b) => b.id !== id);
          renderBatches();
        }
      } catch (err) {
        toast(err.message, "error");
      }
    });

    // watchers
    $("#watcher-form").addEventListener("submit", addWatcher);
    $("#watchers-list").addEventListener("click", async (event) => {
      const btn = event.target.closest("[data-watcher-action]");
      if (!btn) return;
      const id = btn.dataset.id;
      const watcher = state.watchers.find((w) => w.id === id);
      try {
        if (btn.dataset.watcherAction === "check") {
          await api(`/api/watchers/${encodeURIComponent(id)}/check`, { method: "POST" });
          toast("Checked.");
        } else if (btn.dataset.watcherAction === "toggle" && watcher) {
          const data = await api(`/api/watchers/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify({ enabled: !watcher.enabled }),
          });
          Object.assign(watcher, data.watcher);
          renderWatchers();
        } else if (btn.dataset.watcherAction === "delete") {
          if (!confirm("Remove this watcher?")) return;
          await api(`/api/watchers/${encodeURIComponent(id)}`, { method: "DELETE" });
          state.watchers = state.watchers.filter((w) => w.id !== id);
          renderWatchers();
        }
      } catch (err) {
        toast(err.message, "error");
      }
    });

    // settings actions
    $("#btn-save-cookies").addEventListener("click", saveCookies);
    $("#btn-clear-cookies").addEventListener("click", clearCookies);
    $("#btn-install-binaries").addEventListener("click", installBinaries);
    $("#btn-oauth-link").addEventListener("click", oauthGetLink);
    $("#btn-oauth-exchange").addEventListener("click", oauthExchange);
    $("#btn-oauth-disconnect").addEventListener("click", oauthDisconnect);
    $("#cookies-file").addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      $("#cookies-input").value = await file.text();
    });
    $("#btn-refresh-logs").addEventListener("click", () => {
      if (state.activeLogId) loadLogs(state.activeLogId);
    });
  }

  function renderBulkQualities() {
    renderQualityGrid($("#bulk-quality-grid"), QUALITY_PRESETS, state.bulkQuality, (value) => {
      state.bulkQuality = value;
      renderBulkQualities();
    });
  }

  /* -------------------------------- boot ------------------------------- */

  async function loadInitial() {
    try {
      const [recRes, batchRes, watcherRes] = await Promise.all([
        api("/api/recordings"),
        api("/api/batches"),
        api("/api/watchers"),
      ]);
      state.recordings = recRes.recordings || [];
      state.batches = batchRes.batches || [];
      state.watchers = watcherRes.watchers || [];
    } catch (err) {
      toast(`Could not load data: ${err.message}`, "error");
    }
    renderStudioQualities();
    renderBulkQualities();
    renderPlaylistQualities();
    renderCurrent();
    renderBatches();
    renderWatchers();
    refreshHealth();
    setInterval(refreshHealth, 20000);
    connectEvents();
  }

  bind();
  const initialView = (location.hash || "").replace("#", "");
  setView(VIEW_META[initialView] ? initialView : "studio", { push: false });
  loadInitial();
})();
