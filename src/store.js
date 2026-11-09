const fs = require("fs");
const path = require("path");
const { DATA_DIR } = require("./config");

const DB_PATH = path.join(DATA_DIR, "db.json");
const TMP_PATH = path.join(DATA_DIR, "db.json.tmp");

const DEFAULT_DB = {
  recordings: [],
  watchers: [],
  batches: [],
};

let state = loadFromDisk();

function loadFromDisk() {
  try {
    if (!fs.existsSync(DB_PATH)) {
      fs.writeFileSync(DB_PATH, JSON.stringify(DEFAULT_DB, null, 2));
      return structuredClone(DEFAULT_DB);
    }
    const raw = fs.readFileSync(DB_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return {
      recordings: Array.isArray(parsed.recordings) ? parsed.recordings : [],
      watchers: Array.isArray(parsed.watchers) ? parsed.watchers : [],
      batches: Array.isArray(parsed.batches) ? parsed.batches : [],
    };
  } catch (err) {
    console.error("[store] Failed to load db.json, resetting:", err);
    return structuredClone(DEFAULT_DB);
  }
}

function persist() {
  const payload = JSON.stringify(state, null, 2);
  fs.writeFileSync(TMP_PATH, payload, "utf8");
  fs.renameSync(TMP_PATH, DB_PATH);
}

function getRecordings() {
  return state.recordings;
}

function getRecording(id) {
  return state.recordings.find((r) => r.id === id) || null;
}

function addRecording(record) {
  state.recordings.unshift(record);
  persist();
  return record;
}

function updateRecording(id, patch) {
  const rec = getRecording(id);
  if (!rec) return null;
  Object.assign(rec, patch);
  persist();
  return rec;
}

function removeRecording(id) {
  const idx = state.recordings.findIndex((r) => r.id === id);
  if (idx === -1) return false;
  state.recordings.splice(idx, 1);
  persist();
  return true;
}

function getWatchers() {
  return state.watchers;
}

function getWatcher(id) {
  return state.watchers.find((w) => w.id === id) || null;
}

function addWatcher(watcher) {
  state.watchers.unshift(watcher);
  persist();
  return watcher;
}

function updateWatcher(id, patch) {
  const w = getWatcher(id);
  if (!w) return null;
  Object.assign(w, patch);
  persist();
  return w;
}

function removeWatcher(id) {
  const idx = state.watchers.findIndex((w) => w.id === id);
  if (idx === -1) return false;
  state.watchers.splice(idx, 1);
  persist();
  return true;
}

function getBatches() {
  return state.batches;
}

function getBatch(id) {
  return state.batches.find((b) => b.id === id) || null;
}

function addBatch(batch) {
  state.batches.unshift(batch);
  persist();
  return batch;
}

function updateBatch(id, patch) {
  const b = getBatch(id);
  if (!b) return null;
  Object.assign(b, patch);
  persist();
  return b;
}

function removeBatch(id) {
  const idx = state.batches.findIndex((b) => b.id === id);
  if (idx === -1) return false;
  state.batches.splice(idx, 1);
  persist();
  return true;
}

module.exports = {
  getRecordings,
  getRecording,
  addRecording,
  updateRecording,
  removeRecording,
  getWatchers,
  getWatcher,
  addWatcher,
  updateWatcher,
  removeWatcher,
  getBatches,
  getBatch,
  addBatch,
  updateBatch,
  removeBatch,
  persist,
};
