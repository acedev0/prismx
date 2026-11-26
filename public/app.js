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

  function renderInspectPreview(info) {
    const host = $("#inspect-preview");
    if (!host) return;
    if (!info) {
      host.hidden = true;
      host.innerHTML = "";
      return;
    }
    host.hidden = false;

    if (info.mediaKind === "playlist") {
      host.innerHTML = `
        ${info.thumbnail ? `<img class="inspect-thumb" src="${escapeHtml(info.thumbnail)}" alt="" />` : ""}
        <div class="inspect-body">
          <div class="inspect-badges">
            <span class="badge badge-violet">playlist</span>
            <span>${escapeHtml(info.itemCount || 0)} videos</span>
            <span>·</span>
            <span>${escapeHtml(info.channel || "YouTube")}</span>
          </div>
          <h3>${escapeHtml(info.title || "Playlist")}</h3>
          <div class="inspect-actions">
            <button class="btn btn-primary btn-sm" type="button" id="btn-open-playlist">Choose videos</button>
            <button class="btn btn-quiet btn-sm" type="button" id="btn-playlist-bulk">Download all as ZIP</button>
          </div>
        </div>`;
      $("#btn-open-playlist")?.addEventListener("click", () => {
        setView("playlist");
        $("#playlist-url").value = info.url || $("#stream-url").value;
        renderPlaylist(info);
      });
      $("#btn-playlist-bulk")?.addEventListener("click", () => {
        setView("bulk");
        $("#bulk-urls").value = info.url || $("#stream-url").value;
        syncBulkChips();
      });
      return;
    }

    const kind = info.mediaKind || "video";
    const badgeMap = {
      live: ["live now", "chip-live"],
      upcoming: ["upcoming", "chip-upcoming"],
      short: ["short", "chip-short"],
      video: [info.wasLive ? "past stream" : "video", "chip-video"],
    };
    const [badgeText, badgeCls] = badgeMap[kind] || badgeMap.video;
    const bits = [];
    if (info.channel) bits.push(escapeHtml(info.channel));
    if (info.concurrentViewers != null) bits.push(`${Number(info.concurrentViewers).toLocaleString()} watching`);
    if (info.duration) bits.push(fmtDuration(info.duration));
    if (info.width && info.height) bits.push(`${info.width}×${info.height}`);

    host.innerHTML = `
      ${info.thumbnail ? `<img class="inspect-thumb" src="${escapeHtml(info.thumbnail)}" alt="" />` : ""}
      <div class="inspect-body">
        <div class="inspect-badges">
          <span class="detect-chip ${badgeCls}" style="animation:none">${badgeText}</span>
          ${bits.map((b) => `<span>${b}</span>`).join("<span>·</span>")}
        </div>
        <h3>${escapeHtml(info.title || "Untitled")}</h3>
        <div class="inspect-actions">
          ${
            info.playlistUrl
              ? `<button class="btn btn-quiet btn-sm" type="button" id="btn-parent-playlist">Part of a playlist →</button>`
              : ""
          }
        </div>
      </div>`;

    $("#btn-parent-playlist")?.addEventListener("click", () => {
      setView("playlist");
      $("#playlist-url").value = info.playlistUrl;
      loadPlaylist(info.playlistUrl);
    });
  }

  let inspectTimer = null;
  let inspectSeq = 0;

  async function inspect(url, { silent = false } = {}) {
    if (!url) return;
    const seq = ++inspectSeq;
    state.inspecting = true;
    setDetectChip("loading");
    try {
      const data = await api("/api/inspect", {
        method: "POST",
        body: JSON.stringify({ url }),
      });
      if (seq !== inspectSeq) return null;
      state.inspected = data.info;
      setDetectChip(data.info.mediaKind);
      renderInspectPreview(data.info);
      renderStudioQualities();
      updateCaptureButton();
      toggleLiveOnlyOptions(data.info);
      if (!silent) toast("Inspected — pick a quality and download.", "success");
      return data.info;
    } catch (err) {
      if (seq !== inspectSeq) return null;
      state.inspected = null;
      setDetectChip(null);
      renderInspectPreview(null);
      renderStudioQualities();
      if (!silent) feedback($("#form-feedback"), err.message);
      return null;
    } finally {
      if (seq === inspectSeq) state.inspecting = false;
    }
  }

  function toggleLiveOnlyOptions(info) {
    const isLive = info && ["live", "upcoming"].includes(info.mediaKind);
    $("#wrap-from-start")?.classList.toggle("is-dimmed", !isLive);
    $("#wrap-wait-upcoming")?.classList.toggle("is-dimmed", !isLive);
  }

  async function startCapture({ qualityOverride = null } = {}) {
    const url = $("#stream-url").value.trim();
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
      $("#stream-url").value = "";
      $("#custom-title").value = "";
      state.inspected = null;
      setDetectChip(null);
      renderInspectPreview(null);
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
