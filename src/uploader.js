const fs = require("fs");
const path = require("path");
const config = require("./config");
const store = require("./store");

const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB (must be multiple of 256 KiB for Google resumable upload)
const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];

const activeUploads = new Set();

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function getClientConfig() {
  const raw = readJsonSafe(config.YT_CLIENT_SECRET_PATH);
  if (!raw) return null;
  const cfg = raw.installed || raw.web || raw;
  if (!cfg.client_id || !cfg.client_secret) return null;
  return {
    clientId: cfg.client_id,
    clientSecret: cfg.client_secret,
    authUri: cfg.auth_uri || "https://accounts.google.com/o/oauth2/auth",
    tokenUri: cfg.token_uri || "https://oauth2.googleapis.com/token",
    redirectUris: cfg.redirect_uris || ["http://localhost"],
  };
}

function getToken() {
  return readJsonSafe(config.YT_TOKEN_PATH);
}

function saveClientSecret(raw) {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  const cfg = parsed?.installed || parsed?.web || parsed;
  if (!cfg?.client_id || !cfg?.client_secret) {
    throw new Error("Invalid Google OAuth client_secret JSON (missing client_id/client_secret)");
  }
  fs.writeFileSync(
    config.YT_CLIENT_SECRET_PATH,
    JSON.stringify(parsed, null, 2) + "\n",
    { mode: 0o600 }
  );
  return getClientConfig();
}

function saveToken(tokenObj) {
  const parsed = typeof tokenObj === "string" ? JSON.parse(tokenObj) : tokenObj;
  if (!parsed?.access_token && !parsed?.refresh_token) {
    throw new Error("Invalid OAuth token JSON");
  }
  const existing = getToken() || {};
  const merged = {
    ...existing,
    ...parsed,
    refresh_token: parsed.refresh_token || existing.refresh_token,
    updated_at: new Date().toISOString(),
  };
  fs.writeFileSync(
    config.YT_TOKEN_PATH,
    JSON.stringify(merged, null, 2) + "\n",
    { mode: 0o600 }
  );
  return merged;
}

function clearToken() {
  if (fs.existsSync(config.YT_TOKEN_PATH)) {
    fs.unlinkSync(config.YT_TOKEN_PATH);
  }
}

function isAuthorized() {
  const cfg = getClientConfig();
  const tok = getToken();
  return Boolean(cfg && tok && (tok.refresh_token || tok.access_token));
}

function getStatus() {
  const cfg = getClientConfig();
  const tok = getToken();
  return {
    hasClientSecret: Boolean(cfg),
    authorized: Boolean(cfg && tok && (tok.refresh_token || tok.access_token)),
    hasRefreshToken: Boolean(tok?.refresh_token),
    channelTitle: tok?.channel_title || null,
    channelId: tok?.channel_id || null,
  };
}

function buildAuthUrl(redirectUri = "http://localhost") {
  const cfg = getClientConfig();
  if (!cfg) {
    throw new Error("Google OAuth client_secret.json is not configured");
  }
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
  });
  return `${cfg.authUri}?${params.toString()}`;
}

async function fetchChannelInfo(accessToken) {
  try {
    const res = await fetch(
      "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (!res.ok) return {};
    const data = await res.json();
    const ch = data?.items?.[0];
    if (!ch) return {};
    return {
      channel_id: ch.id,
      channel_title: ch.snippet?.title || null,
    };
  } catch {
    return {};
  }
}

async function exchangeCode(code, redirectUri = "http://localhost") {
  const cfg = getClientConfig();
  if (!cfg) {
    throw new Error("Google OAuth client_secret.json is not configured");
  }
  const body = new URLSearchParams({
    code: String(code).trim(),
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  const res = await fetch(cfg.tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(data.error_description || data.error || `Token exchange failed (${res.status})`);
  }
  const expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  const channelInfo = await fetchChannelInfo(data.access_token);
  return saveToken({
    ...data,
    expires_at: expiresAt,
    ...channelInfo,
  });
}

async function getValidAccessToken() {
  const cfg = getClientConfig();
  const tok = getToken();
  if (!cfg || !tok) {
    throw new Error("YouTube OAuth is not authorized yet");
  }
  if (tok.access_token && tok.expires_at && Date.now() < tok.expires_at - 60000) {
    return tok.access_token;
  }
  if (!tok.refresh_token) {
    if (tok.access_token) return tok.access_token;
    throw new Error("Missing OAuth refresh_token; please re-authorize");
  }

  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    refresh_token: tok.refresh_token,
    grant_type: "refresh_token",
  });
  const res = await fetch(cfg.tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(data.error_description || data.error || `Token refresh failed (${res.status})`);
  }
  const updated = saveToken({
    access_token: data.access_token,
    expires_at: Date.now() + Number(data.expires_in || 3600) * 1000,
    scope: data.scope || tok.scope,
    token_type: data.token_type || tok.token_type,
  });
  return updated.access_token;
}

function mimeForFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".mkv") return "video/x-matroska";
  if (ext === ".webm") return "video/webm";
  return "application/octet-stream";
}

async function startUpload(recId, options = {}, emitUpdate) {
  const rec = store.getRecording(recId);
  if (!rec) throw new Error("Recording not found");
  if (rec.status !== "completed" || !rec.filePath || !fs.existsSync(rec.filePath)) {
    throw new Error("Recording must be completed before uploading");
  }
  if (activeUploads.has(recId)) {
    throw new Error("Upload already in progress for this recording");
  }
  if (!isAuthorized()) {
    throw new Error("YouTube OAuth is not configured/authorized");
  }

  const allowedPrivacy = new Set(["private", "unlisted", "public"]);
  const privacyStatus = allowedPrivacy.has(options.privacyStatus)
    ? options.privacyStatus
    : "private";
  const title = (options.title && String(options.title).trim()) || rec.title || "Recorded Live Stream";
  const description =
    options.description !== undefined
      ? String(options.description)
      : `Recorded from ${rec.webpageUrl || rec.url} via YT Live Studio`;

  activeUploads.add(recId);
  store.updateRecording(recId, {
    uploadStatus: "uploading",
    uploadProgress: 0,
    uploadPrivacy: privacyStatus,
    uploadError: null,
  });
  if (emitUpdate) emitUpdate("recording:updated", store.getRecording(recId));

  // Run upload in background
  (async () => {
    let fd = null;
    try {
      const accessToken = await getValidAccessToken();
      const stat = fs.statSync(rec.filePath);
      const totalBytes = stat.size;
      const mimeType = mimeForFile(rec.filePath);

      const initRes = await fetch(
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Length": String(totalBytes),
            "X-Upload-Content-Type": mimeType,
          },
          body: JSON.stringify({
            snippet: {
              title: title.slice(0, 100),
              description: description.slice(0, 5000),
              categoryId: "22",
            },
            status: {
              privacyStatus,
              selfDeclaredMadeForKids: false,
            },
          }),
        }
      );

      if (!initRes.ok) {
        const errBody = await initRes.text();
        throw new Error(`Upload init failed (${initRes.status}): ${errBody.slice(0, 300)}`);
      }
      const uploadUrl = initRes.headers.get("location");
      if (!uploadUrl) {
        throw new Error("YouTube did not return a resumable upload Location header");
      }

      fd = fs.openSync(rec.filePath, "r");
      let offset = 0;
      let uploadedVideo = null;

      while (offset < totalBytes) {
        const len = Math.min(CHUNK_SIZE, totalBytes - offset);
        const buf = Buffer.allocUnsafe(len);
        const bytesRead = fs.readSync(fd, buf, 0, len, offset);
        if (bytesRead <= 0) break;

        const chunk = bytesRead === len ? buf : buf.subarray(0, bytesRead);
        const end = offset + bytesRead - 1;

        let attempt = 0;
        let chunkDone = false;
        while (!chunkDone) {
          attempt++;
          try {
            const putRes = await fetch(uploadUrl, {
              method: "PUT",
              headers: {
                "Content-Length": String(bytesRead),
                "Content-Range": `bytes ${offset}-${end}/${totalBytes}`,
                "Content-Type": mimeType,
              },
              body: chunk,
            });

            if (putRes.status === 200 || putRes.status === 201) {
              uploadedVideo = await putRes.json();
              offset = totalBytes;
              chunkDone = true;
            } else if (putRes.status === 308) {
              const rangeHdr = putRes.headers.get("range");
              if (rangeHdr) {
                const m = /bytes=0-(\d+)/i.exec(rangeHdr);
                offset = m ? Number(m[1]) + 1 : end + 1;
              } else {
                offset = end + 1;
              }
              chunkDone = true;
            } else if (putRes.status >= 500 && attempt < 4) {
              await new Promise((r) => setTimeout(r, attempt * 2000));
            } else {
              const errText = await putRes.text();
              throw new Error(`Upload chunk failed (${putRes.status}): ${errText.slice(0, 300)}`);
            }
          } catch (netErr) {
            if (attempt < 4) {
              await new Promise((r) => setTimeout(r, attempt * 2000));
            } else {
              throw netErr;
            }
          }
        }

        const pct = Math.min(100, Math.round((offset / totalBytes) * 100));
        store.updateRecording(recId, {
          uploadProgress: pct,
          uploadBytes: offset,
        });
        if (emitUpdate) emitUpdate("recording:updated", store.getRecording(recId));
      }

      const ytId = uploadedVideo?.id || null;
      store.updateRecording(recId, {
        uploadStatus: "uploaded",
        uploadProgress: 100,
        youtubeVideoId: ytId,
        youtubeUrl: ytId ? `https://youtu.be/${ytId}` : null,
        uploadedAt: new Date().toISOString(),
        uploadError: null,
      });
      if (emitUpdate) emitUpdate("recording:updated", store.getRecording(recId));
    } catch (err) {
      store.updateRecording(recId, {
        uploadStatus: "failed",
        uploadError: err.message,
      });
      if (emitUpdate) emitUpdate("recording:updated", store.getRecording(recId));
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      activeUploads.delete(recId);
    }
  })();

  return store.getRecording(recId);
}

module.exports = {
  getStatus,
  isAuthorized,
  saveClientSecret,
  saveToken,
  clearToken,
  buildAuthUrl,
  exchangeCode,
  startUpload,
};
