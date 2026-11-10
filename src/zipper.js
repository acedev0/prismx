const fs = require("fs");
const path = require("path");
const archiver = require("archiver");

function makeUniqueName(desiredName, usedNames) {
  const ext = path.extname(desiredName);
  const base = path.basename(desiredName, ext);
  let candidate = desiredName;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${base}_${counter}${ext}`;
    counter++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function createZipFromFiles(files, outZipPath) {
  return new Promise((resolve, reject) => {
    const validFiles = (files || []).filter(
      (f) => f && f.filePath && fs.existsSync(f.filePath)
    );
    if (validFiles.length === 0) {
      return reject(new Error("No completed media files available to archive"));
    }

    fs.mkdirSync(path.dirname(outZipPath), { recursive: true });
    const tmpZipPath = `${outZipPath}.tmp`;
    const output = fs.createWriteStream(tmpZipPath);
    // Media files (MP4/MP3/M4A) are already compressed; STORE (level 0) archives at disk speed
    const archive = archiver("zip", { zlib: { level: 0 } });

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        if (fs.existsSync(tmpZipPath)) fs.unlinkSync(tmpZipPath);
      } catch {
        // ignore
      }
      reject(err);
    };

    output.on("close", () => {
      if (settled) return;
      settled = true;
      try {
        fs.renameSync(tmpZipPath, outZipPath);
        const st = fs.statSync(outZipPath);
        resolve({
          zipPath: outZipPath,
          zipFilename: path.basename(outZipPath),
          zipSize: st.size,
          fileCount: validFiles.length,
        });
      } catch (err) {
        reject(err);
      }
    });

    output.on("error", fail);
    archive.on("error", fail);

    archive.pipe(output);

    const usedNames = new Set();
    for (const item of validFiles) {
      const rawName = item.archiveName || path.basename(item.filePath);
      const entryName = makeUniqueName(rawName, usedNames);
      archive.file(item.filePath, { name: entryName });
    }

    archive.finalize();
  });
}

module.exports = {
  createZipFromFiles,
  makeUniqueName,
};
