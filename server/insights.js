import { vehiclesFromCsv } from "./csv.js";
import { getSetting, setSetting } from "./db.js";

const TOKEN_SETTING = "tataInsightsToken";

export function storedInsightsToken() {
  return String(getSetting(TOKEN_SETTING) || "").trim();
}

export function saveInsightsToken(token) {
  const value = String(token || "").trim();
  if (!value) return false;
  setSetting(TOKEN_SETTING, value);
  return true;
}

function insightsToken() {
  return storedInsightsToken() || String(process.env.TATA_INSIGHTS_TOKEN || "").trim();
}

function configured() {
  return Boolean(insightsToken() || (process.env.TATA_INSIGHTS_USER && process.env.TATA_INSIGHTS_PASSWORD));
}

function liveEnabled() {
  return process.env.TATA_INSIGHTS_LIVE === "1";
}

export function insightsStatus() {
  const tokenSet = Boolean(storedInsightsToken());
  if (!configured()) {
    return {
      mode: "fallback",
      configured: false,
      live: false,
      tokenSet,
      detail: "Not configured. Use CSV, Excel, or sample data.",
    };
  }
  if (!liveEnabled()) {
    return {
      mode: "configured",
      configured: true,
      live: false,
      tokenSet,
      detail: "Insights credentials are present on the server. Live fetch is off; CSV, Excel, or sample data is used.",
    };
  }
  return {
    mode: "live",
    configured: true,
    live: true,
    tokenSet,
    detail: "Live Insights fetch is enabled on the server.",
  };
}

function redact(error) {
  const message = String(error && error.message ? error.message : error);
  const stored = storedInsightsToken();
  return message
    .replace(stored || "___never_stored___", "[redacted]")
    .replace(process.env.TATA_INSIGHTS_TOKEN || "___never___", "[redacted]")
    .replace(process.env.TATA_INSIGHTS_PASSWORD || "___never___", "[redacted]")
    .replace(process.env.TATA_INSIGHTS_USER || "___never___", "[redacted]");
}

export async function fetchInsightsVehicles() {
  const status = insightsStatus();
  if (!status.configured) {
    return { ok: false, fallback: true, status, vehicles: [] };
  }
  if (!status.live) {
    return { ok: false, fallback: true, status, vehicles: [] };
  }

  const base = String(process.env.TATA_INSIGHTS_BASE_URL || "").replace(/\/$/, "");
  if (!base) {
    return {
      ok: false,
      fallback: true,
      status: { ...status, detail: "TATA_INSIGHTS_BASE_URL is not set. Falling back to CSV or sample data." },
      vehicles: [],
    };
  }

  try {
    const headers = { Accept: "text/csv, application/json" };
    const token = insightsToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    } else {
      headers.Authorization = `Basic ${Buffer.from(
        `${process.env.TATA_INSIGHTS_USER}:${process.env.TATA_INSIGHTS_PASSWORD}`
      ).toString("base64")}`;
    }
    const response = await fetch(`${base}/service-export.csv`, { headers });
    if (!response.ok) {
      throw new Error(`Insights responded with HTTP ${response.status}`);
    }
    const contentType = response.headers.get("content-type") || "";
    const body = await response.text();
    if (contentType.includes("json")) {
      const parsed = JSON.parse(body);
      const rows = Array.isArray(parsed) ? parsed : parsed.vehicles || parsed.rows || [];
      return { ok: true, fallback: false, status, vehicles: rows };
    }
    const { vehicles } = vehiclesFromCsv(body);
    return { ok: true, fallback: false, status, vehicles };
  } catch (error) {
    return {
      ok: false,
      fallback: true,
      status: {
        ...status,
        detail: `Live Insights fetch failed (${redact(error)}). Falling back to CSV or sample data.`,
      },
      vehicles: [],
    };
  }
}
