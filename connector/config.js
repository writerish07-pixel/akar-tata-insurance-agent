import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { DEFAULT_RAILWAY_URL, configPath, dataDir } from "./paths.js";

function emptyConfig() {
  return {
    railwayUrl: DEFAULT_RAILWAY_URL,
    uploadKey: "",
    fromDate: "",
    toDate: "",
  };
}

export function loadConfig() {
  mkdirSync(dataDir(), { recursive: true });
  if (!existsSync(configPath())) return emptyConfig();
  try {
    const parsed = JSON.parse(readFileSync(configPath(), "utf8"));
    return {
      ...emptyConfig(),
      railwayUrl: String(parsed.railwayUrl || DEFAULT_RAILWAY_URL).replace(/\/$/, ""),
      uploadKey: String(parsed.uploadKey || ""),
      fromDate: String(parsed.fromDate || ""),
      toDate: String(parsed.toDate || ""),
    };
  } catch {
    return emptyConfig();
  }
}

export function saveConfig(next) {
  mkdirSync(dataDir(), { recursive: true });
  const current = loadConfig();
  const merged = {
    railwayUrl: String(next.railwayUrl != null ? next.railwayUrl : current.railwayUrl)
      .trim()
      .replace(/\/$/, "") || DEFAULT_RAILWAY_URL,
    uploadKey: next.uploadKey != null && String(next.uploadKey).trim() ? String(next.uploadKey).trim() : current.uploadKey,
    fromDate: next.fromDate != null ? String(next.fromDate).trim() : current.fromDate,
    toDate: next.toDate != null ? String(next.toDate).trim() : current.toDate,
  };
  writeFileSync(configPath(), `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
  return publicConfig(merged);
}

export function publicConfig(config = loadConfig()) {
  return {
    railwayUrl: config.railwayUrl,
    uploadKeySet: Boolean(config.uploadKey),
    uploadKeyHint: config.uploadKey ? `${config.uploadKey.slice(0, 12)}…` : "",
    fromDate: config.fromDate,
    toDate: config.toDate,
  };
}

export function clearUploadKey() {
  const current = loadConfig();
  current.uploadKey = "";
  writeFileSync(configPath(), `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 });
  return publicConfig(current);
}
