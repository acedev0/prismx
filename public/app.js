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
