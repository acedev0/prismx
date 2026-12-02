# PrismX — production image
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8090 \
    RECORDINGS_DIR=/data/recordings \
    DATA_DIR=/data/data \
    LOGS_DIR=/data/logs \
    BIN_DIR=/app/bin \
    AUTO_INSTALL_BINARIES=true

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg python3 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY src ./src
COPY public ./public
COPY scripts ./scripts

# Best-effort yt-dlp provisioning at build time (falls back to runtime download).
RUN mkdir -p /app/bin \
  && curl -fsSL -o /app/bin/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
  && chmod +x /app/bin/yt-dlp || true

RUN mkdir -p /data/recordings /data/data /data/logs

VOLUME ["/data"]
EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD curl -fsS http://127.0.0.1:8090/api/health > /dev/null || exit 1

CMD ["node", "src/server.js"]
