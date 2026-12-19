import { vehiclesFromCsv } from "./csv.js";

function configured() {
  return Boolean(
    process.env.TATA_INSIGHTS_TOKEN || (process.env.TATA_INSIGHTS_USER && process.env.TATA_INSIGHTS_PASSWORD)
  );
}

function liveEnabled() {
  return process.env.TATA_INSIGHTS_LIVE === "1";
}

export function insightsStatus() {
  if (!configured()) {
    return {
      mode: "fallback",
      configured: false,
      live: false,
      detail: "Not configured. Use CSV, Excel, or sample data.",
    };
  }
  if (!liveEnabled()) {
    return {
      mode: "configured",
      configured: true,
      live: false,
      detail: "Insights credentials are present on the server. Live fetch is off; CSV, Excel, or sample data is used.",
    };
  }
  return {
    mode: "live",
    configured: true,
    live: true,
    detail: "Live Insights fetch is enabled on the server.",
  };
}

function redact(error) {
  const message = String(error && error.message ? error.message : error);
  return message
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
    if (process.env.TATA_INSIGHTS_TOKEN) {
      headers.Authorization = `Bearer ${process.env.TATA_INSIGHTS_TOKEN}`;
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
