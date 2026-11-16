#!/usr/bin/env node
/* One-shot portable setup: downloads yt-dlp and ffmpeg/ffprobe into ./bin. */
const path = require("path");
const config = require("../src/config");
const binaries = require("../src/binaries");

(async () => {
  console.log("PrismX — portable media engine setup");
  console.log(`Platform: ${process.platform}-${process.arch}`);
  console.log(`Target:   ${config.BIN_DIR}\n`);

  const status = await binaries.ensureBinaries({ includeFfmpeg: true });
  console.log("");
  console.log(`yt-dlp : ${status.ytDlpVersion || "MISSING"}`);
  console.log(`ffmpeg : ${status.ffmpegVersion ? "available" : "MISSING"}`);
  console.log(`path   : ${path.dirname(status.ytDlp || "")}`);
  if (!status.ytDlpVersion) {
    console.error(
      "\nyt-dlp could not be installed automatically. Download it from https://github.com/yt-dlp/yt-dlp/releases and place it in ./bin."
    );
    process.exit(1);
  }
  console.log("\nReady. Start the studio with: npm start");
})().catch((err) => {
  console.error("Setup failed:", err.message);
  process.exit(1);
});
