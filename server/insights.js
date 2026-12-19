import { vehiclesFromCsv, vehiclesFromRows, parseCsv, toIso, parseDate } from "./csv.js";
import { looksLikeXlsx, vehiclesFromXlsx } from "./excel.js";
import { getSetting, setSetting } from "./db.js";

const TOKEN_SETTING = "tataInsightsToken";
const FROM_SETTING = "insightsFromDate";
const TO_SETTING = "insightsToDate";

export const INSIGHTS_PORTAL_URL =
  "https://insights.inservices.pv.tatamotors/analytics/saw.dll?PortalGo";
export const INSIGHTS_REPORT_PATH = "PCBU Service > Service Marketing > Next Service Type Report";
export const INSIGHTS_DATE_FILTER = "Next Service Date Between";

const REPORT_STEPS = ["PCBU Service", "Service Marketing", "Next Service Type Report"];
const REQUEST_TIMEOUT_MS = 20000;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export function storedInsightsToken() {
  return String(getSetting(TOKEN_SETTING) || "").trim();
}

export function saveInsightsToken(token) {
  const value = String(token || "").trim();
  if (!value) return false;
  setSetting(TOKEN_SETTING, value);
  return true;
}

export function storedDateRange() {
  return {
    fromDate: String(getSetting(FROM_SETTING) || "").trim(),
    toDate: String(getSetting(TO_SETTING) || "").trim(),
  };
}

export function saveDateRange(fromDate, toDate) {
  const from = normalizeIsoDate(fromDate);
  const to = normalizeIsoDate(toDate);
  if (!from || !to) return storedDateRange();
  setSetting(FROM_SETTING, from);
  setSetting(TO_SETTING, to);
  return { fromDate: from, toDate: to };
}

function insightsToken() {
  return storedInsightsToken() || String(process.env.TATA_INSIGHTS_TOKEN || "").trim();
}

export function insightsPortalUrl() {
  const override = String(process.env.TATA_INSIGHTS_PORTAL_URL || process.env.TATA_INSIGHTS_BASE_URL || "").trim();
  if (override) {
    if (/saw\.dll/i.test(override) || /\/analytics\b/i.test(override)) return override;
    return `${override.replace(/\/$/, "")}/analytics/saw.dll?PortalGo`;
  }
  return INSIGHTS_PORTAL_URL;
}

function configured() {
  return Boolean(insightsToken());
}

export function insightsStatus() {
  const tokenSet = Boolean(storedInsightsToken());
  const range = storedDateRange();
  const portalUrl = insightsPortalUrl();
  if (!configured()) {
    return {
      mode: "fallback",
      configured: false,
      live: false,
      tokenSet,
      fromDate: range.fromDate,
      toDate: range.toDate,
      portalUrl,
      reportPath: INSIGHTS_REPORT_PATH,
      detail: "Not configured. Save a Tata Insights JWT, or use CSV or Excel upload.",
    };
  }
  return {
    mode: "ready",
    configured: true,
    live: true,
    tokenSet,
    fromDate: range.fromDate,
    toDate: range.toDate,
    portalUrl,
    reportPath: INSIGHTS_REPORT_PATH,
    detail:
      "Tata JWT is saved. Set Next Service Date from and to, then Sync customers to load the Next Service Type Report. CSV and Excel upload still work.",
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

export function normalizeIsoDate(value) {
  const parsed = parseDate(value);
  return parsed ? toIso(parsed) : "";
}

export function validateDateRange(fromDate, toDate) {
  const from = normalizeIsoDate(fromDate);
  const to = normalizeIsoDate(toDate);
  if (!from || !to) {
    return { ok: false, error: "Choose a Next Service Date from-date and to-date before syncing." };
  }
  if (from > to) {
    return { ok: false, error: "The from-date must be on or before the to-date." };
  }
  return { ok: true, fromDate: from, toDate: to };
}

function fail(status, detail) {
  return {
    ok: false,
    fallback: true,
    status: { ...status, mode: "error", live: false, detail },
    vehicles: [],
    message: detail,
  };
}

function decodeEntities(value) {
  return String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function stripTags(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function attr(tag, name) {
  const match = String(tag || "").match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match ? decodeEntities(match[2] || match[3] || match[4] || "") : "";
}

function absolutize(href, baseUrl) {
  try {
    return new URL(href, baseUrl).href;
  } catch {
    return "";
  }
}

function sameHost(url, originUrl) {
  try {
    return new URL(url).host === new URL(originUrl).host;
  } catch {
    return false;
  }
}

function extractLinks(html, baseUrl) {
  const links = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = re.exec(html))) {
    const href = attr(match[1], "href");
    if (!href || href.startsWith("javascript:") || href.startsWith("#")) continue;
    const url = absolutize(href, baseUrl);
    if (!url) continue;
    links.push({ url, text: stripTags(match[2]), title: attr(match[1], "title") });
  }
  return links;
}

function fieldLabel(html, inputHtml, name, id) {
  if (id) {
    const labeled = html.match(new RegExp(`<label\\b[^>]*\\bfor=["']${id}["'][^>]*>([\\s\\S]*?)</label>`, "i"));
    if (labeled) return stripTags(labeled[1]);
  }
  const around = html.indexOf(inputHtml);
  if (around >= 0) {
    return stripTags(html.slice(Math.max(0, around - 180), around));
  }
  return name;
}

function extractControls(html) {
  const controls = [];
  const re = /<(input|select|textarea|button)\b([^>]*)>(?:([\s\S]*?)<\/\1>)?/gi;
  let match;
  while ((match = re.exec(html))) {
    const tag = match[1].toLowerCase();
    const raw = match[0];
    const attrs = match[2] || "";
    const name = attr(attrs, "name");
    const id = attr(attrs, "id");
    const type = (attr(attrs, "type") || (tag === "button" ? "submit" : tag === "select" ? "select" : "text")).toLowerCase();
    let value = attr(attrs, "value");
    if (tag === "textarea") value = decodeEntities(match[3] || "");
    if (tag === "select") {
      const selected = String(match[3] || "").match(/<option\b([^>]*selected[^>]*)>/i) || String(match[3] || "").match(/<option\b([^>]*)>/i);
      value = selected ? attr(selected[1], "value") || stripTags(selected[0]) : value;
    }
    controls.push({
      tag,
      type,
      name,
      id,
      value,
      text: stripTags(match[3] || value),
      placeholder: attr(attrs, "placeholder"),
      title: attr(attrs, "title"),
      aria: attr(attrs, "aria-label"),
      label: fieldLabel(html, raw, name, id),
      raw,
    });
  }
  return controls;
}

function extractForms(html, baseUrl) {
  const forms = [];
  const re = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let match;
  while ((match = re.exec(html))) {
    const action = attr(match[1], "action") || baseUrl;
    forms.push({
      action: absolutize(action, baseUrl) || baseUrl,
      method: (attr(match[1], "method") || "get").toUpperCase(),
      html: match[2],
      controls: extractControls(match[2]),
    });
  }
  if (!forms.length) {
    forms.push({ action: baseUrl, method: "GET", html, controls: extractControls(html) });
  }
  return forms;
}

function haystack(control) {
  return [control.name, control.id, control.placeholder, control.title, control.aria, control.label, control.text]
    .join(" ")
    .toLowerCase();
}

function isDateControl(control) {
  if (["hidden", "submit", "button", "checkbox", "radio", "image"].includes(control.type)) return false;
  const text = haystack(control);
  const name = String(control.name || control.id || "").toLowerCase();
  return (
    control.type === "date" ||
    /from|to|start|end|date/.test(name) ||
    /\b(date|from|to|start|end|between)\b/.test(text) ||
    /^\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4}$/.test(control.value)
  );
}

function formatPortalDate(iso, control) {
  const parsed = parseDate(iso);
  if (!parsed) return iso;
  const day = String(parsed.getUTCDate()).padStart(2, "0");
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  const year = String(parsed.getUTCFullYear());
  if (control && control.type === "date") return `${year}-${month}-${day}`;
  const hint = `${control && control.placeholder} ${control && control.value} ${control && control.title}`.toLowerCase();
  if (hint.includes("yyyy-mm-dd") || /^\d{4}-\d{2}-\d{2}$/.test(control && control.value)) return `${year}-${month}-${day}`;
  if (hint.includes("mm/dd") || hint.includes("mm-dd")) return `${month}/${day}/${year}`;
  return `${day}/${month}/${year}`;
}

function findDatePair(html, baseUrl = "https://insights.inservices.pv.tatamotors/") {
  const forms = extractForms(html, baseUrl);
  for (const form of forms) {
    const dates = form.controls.filter(isDateControl);
    const labeled = form.controls.filter((control) => /next service date/.test(haystack(control)));
    const pool = labeled.filter(isDateControl).length >= 2 ? labeled.filter(isDateControl) : dates;
    if (pool.length >= 2) {
      const from =
        pool.find((control) => /from|start|begin/.test(haystack(control))) || pool[0];
      const to =
        pool.find((control) => control !== from && /to|end|until/.test(haystack(control))) ||
        pool.find((control) => control !== from) ||
        pool[1];
      return { form, from, to };
    }
  }
  const pageHasFilter = /next service date/i.test(stripTags(html)) && /between/i.test(stripTags(html));
  if (pageHasFilter) {
    const controls = extractControls(html).filter(isDateControl);
    if (controls.length >= 2) {
      return { form: forms[0], from: controls[0], to: controls[1] };
    }
  }
  return null;
}

function findOkControl(form) {
  return (
    form.controls.find((control) => /^(ok|apply|go|search|submit)$/i.test(control.text || control.value || "")) ||
    form.controls.find((control) => control.type === "submit") ||
    form.controls.find((control) => control.tag === "button")
  );
}

function looksLikeCloudflare(status, headers, body) {
  const text = String(body || "");
  const challenge =
    /attention required|cf-error-details|sorry, you have been blocked|enable javascript and cookies to continue|checking your browser before accessing/i.test(
      text
    );
  return status === 403 || challenge;
}

function looksLikeLogin(html) {
  const text = stripTags(html).toLowerCase();
  const hasPassword = /<input\b[^>]*type=["']password["']/i.test(html);
  return hasPassword || (/sign in|log in|login/.test(text) && /password|user id|username/.test(text));
}

function tablesFromHtml(html) {
  const tables = [];
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tableMatch;
  while ((tableMatch = tableRe.exec(html))) {
    const rows = [];
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;
    while ((rowMatch = rowRe.exec(tableMatch[1]))) {
      const cells = [];
      const cellRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi;
      let cellMatch;
      while ((cellMatch = cellRe.exec(rowMatch[1]))) cells.push(stripTags(cellMatch[1]));
      if (cells.some((cell) => cell !== "")) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

function vehiclesFromHtml(html) {
  for (const rows of tablesFromHtml(html)) {
    try {
      const parsed = vehiclesFromRows(rows, "Insights report");
      if (parsed.vehicles.length) return parsed;
    } catch {
      // Try the next table on the report page.
    }
  }
  return null;
}

function findExportLink(html, baseUrl) {
  return extractLinks(html, baseUrl).find((link) =>
    /csv|excel|xlsx|download|export/i.test(`${link.text} ${link.title} ${link.url}`)
  );
}

function findStepLink(html, baseUrl, step) {
  const needle = step.toLowerCase();
  return extractLinks(html, baseUrl).find((link) => {
    const text = `${link.text} ${link.title}`.toLowerCase();
    return text === needle || text.includes(needle);
  });
}

function reportGuessUrls(portalUrl) {
  const origin = new URL(portalUrl).origin;
  const catalog = "/shared/PCBU Service/Service Marketing/Next Service Type Report";
  const portal = "/shared/PCBU Service/_portal/PCBU Service";
  return [
    `${origin}/analytics/saw.dll?Go&Path=${encodeURIComponent(catalog)}`,
    `${origin}/analytics/saw.dll?Dashboard&PortalPath=${encodeURIComponent(portal)}&Page=${encodeURIComponent("Service Marketing")}`,
  ];
}

function createSession(token) {
  const cookies = new Map();

  function storeCookies(response) {
    const values = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
    values.forEach((entry) => {
      const pair = String(entry).split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    });
  }

  function cookieHeader() {
    return [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
  }

  async function request(url, { method = "GET", headers = {}, body, originUrl } = {}) {
    let current = url;
    let currentMethod = method;
    let currentBody = body;
    for (let hop = 0; hop < 8; hop += 1) {
      const requestHeaders = {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/csv,application/json;q=0.8,*/*;q=0.7",
        "User-Agent": BROWSER_UA,
        Authorization: `Bearer ${token}`,
        ...headers,
      };
      const cookie = cookieHeader();
      if (cookie) requestHeaders.Cookie = cookie;
      let response;
      try {
        response = await fetch(current, {
          method: currentMethod,
          headers: requestHeaders,
          body: currentBody,
          redirect: "manual",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        const reason = error && error.name === "TimeoutError" ? "timed out" : error && error.message ? error.message : "could not be reached";
        throw new Error(`Insights portal ${reason} from this server`);
      }
      storeCookies(response);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location) break;
        current = absolutize(location, current);
        if (!current || (originUrl && !sameHost(current, originUrl))) {
          throw new Error("Insights redirected away from the portal host");
        }
        if ([301, 302, 303].includes(response.status)) {
          currentMethod = "GET";
          currentBody = undefined;
        }
        continue;
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      return { response, url: current, buffer, text: buffer.toString("utf8") };
    }
    throw new Error("Insights portal redirected too many times");
  }

  return { request };
}

async function parsePayload(result) {
  const contentType = String(result.response.headers.get("content-type") || "").toLowerCase();
  const disposition = String(result.response.headers.get("content-disposition") || "").toLowerCase();
  if (looksLikeXlsx(result.buffer, disposition, contentType)) {
    return vehiclesFromXlsx(result.buffer);
  }
  if (contentType.includes("json")) {
    const parsed = JSON.parse(result.text);
    const rows = Array.isArray(parsed) ? parsed : parsed.vehicles || parsed.rows || [];
    if (rows.length && Array.isArray(rows[0])) return vehiclesFromRows(rows, "Insights report");
    if (rows.length && typeof rows[0] === "object") {
      const headers = Object.keys(rows[0]);
      return vehiclesFromRows([headers, ...rows.map((row) => headers.map((key) => row[key]))], "Insights report");
    }
  }
  if (contentType.includes("csv") || disposition.includes(".csv") || looksLikeCsv(result.text)) {
    return vehiclesFromCsv(result.text);
  }
  return vehiclesFromHtml(result.text);
}

function looksLikeCsv(text) {
  const rows = parseCsv(text);
  return rows.length >= 2 && rows[0].length >= 3 && !/<html|<table/i.test(text);
}

async function readReport(session, start) {
  const queue = [start.url];
  const seen = new Set();
  let current = start;

  while (queue.length) {
    const nextUrl = queue.shift();
    if (!nextUrl || seen.has(nextUrl)) continue;
    seen.add(nextUrl);
    if (nextUrl !== current.url) {
      current = await session.request(nextUrl, { originUrl: start.url });
    }
    if (!current.response.ok && current.response.status !== 200) {
      if (looksLikeCloudflare(current.response.status, current.response.headers, current.text)) {
        throw new Error("Insights portal blocked this server (Cloudflare or HTTP 403)");
      }
    }
    const parsed = await parsePayload(current);
    if (parsed && parsed.vehicles && parsed.vehicles.length) return { current, parsed, html: current.text };
    if (findDatePair(current.text, current.url)) return { current, parsed: null, html: current.text };

    for (const step of [...REPORT_STEPS].reverse()) {
      const link = findStepLink(current.text, current.url, step);
      if (link && sameHost(link.url, start.url) && !seen.has(link.url)) queue.push(link.url);
    }
  }
  return { current, parsed: null, html: current.text };
}

async function applyDateFilter(session, page, fromDate, toDate) {
  const pair = findDatePair(page.html, page.current.url);
  if (!pair) {
    throw new Error("Opened Insights but could not find the Next Service Date Between filter");
  }
  const { form, from, to } = pair;
  const params = new URLSearchParams();
  form.controls.forEach((control) => {
    if (!control.name) return;
    if (["submit", "button", "image"].includes(control.type)) return;
    if (control.type === "checkbox" || control.type === "radio") return;
    params.set(control.name, control.value || "");
  });
  if (from.name) params.set(from.name, formatPortalDate(fromDate, from));
  if (to.name) params.set(to.name, formatPortalDate(toDate, to));
  const ok = findOkControl(form);
  if (ok && ok.name) params.set(ok.name, ok.value || ok.text || "OK");
  else params.set("OK", "OK");

  const method = form.method === "POST" ? "POST" : "GET";
  let url = absolutize(form.action || page.current.url, page.current.url) || page.current.url;
  let body;
  const headers = {};
  if (method === "GET") {
    const target = new URL(url);
    params.forEach((value, key) => target.searchParams.set(key, value));
    url = target.href;
  } else {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = params.toString();
  }
  return session.request(url, { method, headers, body, originUrl: page.current.url });
}

export async function fetchInsightsVehicles({ fromDate, toDate } = {}) {
  let status = insightsStatus();
  const range = validateDateRange(fromDate || status.fromDate, toDate || status.toDate);
  if (!status.configured) {
    return fail(status, "Save a Tata Insights JWT before syncing. CSV and Excel upload still work.");
  }
  if (!range.ok) {
    return fail(status, `${range.error} CSV and Excel upload still work.`);
  }

  saveDateRange(range.fromDate, range.toDate);
  status = insightsStatus();

  const portalUrl = insightsPortalUrl();
  const token = insightsToken();
  const session = createSession(token);

  try {
    const landing = await session.request(portalUrl, { originUrl: portalUrl });
    if (looksLikeCloudflare(landing.response.status, landing.response.headers, landing.text)) {
      return fail(
        status,
        "Insights portal could not be reached from this server (blocked or HTTP 403). Upload a CSV or Excel file instead."
      );
    }
    if (!landing.response.ok) {
      return fail(
        status,
        `Insights portal responded with HTTP ${landing.response.status}. Upload a CSV or Excel file instead.`
      );
    }
    if (looksLikeLogin(landing.text)) {
      return fail(
        status,
        "Insights portal asked for a login, so the saved Tata JWT was not accepted. Upload a CSV or Excel file instead."
      );
    }

    let page = await readReport(session, landing);
    if (!(page.parsed && page.parsed.vehicles && page.parsed.vehicles.length) && !findDatePair(page.html, page.current.url)) {
      for (const guess of reportGuessUrls(portalUrl)) {
        try {
          const guessed = await session.request(guess, { originUrl: portalUrl });
          if (looksLikeCloudflare(guessed.response.status, guessed.response.headers, guessed.text)) continue;
          if (looksLikeLogin(guessed.text)) {
            return fail(
              status,
              "Insights portal asked for a login, so the saved Tata JWT was not accepted. Upload a CSV or Excel file instead."
            );
          }
          page = await readReport(session, guessed);
          if ((page.parsed && page.parsed.vehicles) || findDatePair(page.html, page.current.url) || /next service type report/i.test(page.html)) {
            break;
          }
        } catch {
          // Try the next catalog URL.
        }
      }
    }

    if (page.parsed && page.parsed.vehicles && page.parsed.vehicles.length && !findDatePair(page.html, page.current.url)) {
      return {
        ok: true,
        fallback: false,
        status: {
          ...status,
          detail: `Loaded ${page.parsed.vehicles.length} customers from Next Service Type Report.`,
        },
        vehicles: page.parsed.vehicles,
        skipped: page.parsed.skipped || 0,
      };
    }

    if (!findDatePair(page.html, page.current.url) && !/next service type report/i.test(stripTags(page.html))) {
      return fail(
        status,
        "Insights opened, but PCBU Service > Service Marketing > Next Service Type Report was not found. Upload a CSV or Excel file instead."
      );
    }

    const filtered = findDatePair(page.html, page.current.url)
      ? await applyDateFilter(session, page, range.fromDate, range.toDate)
      : page.current;

    if (looksLikeCloudflare(filtered.response.status, filtered.response.headers, filtered.text)) {
      return fail(
        status,
        "Insights portal could not be reached from this server (blocked or HTTP 403). Upload a CSV or Excel file instead."
      );
    }

    let parsed = await parsePayload(filtered);
    if (!parsed || !parsed.vehicles.length) {
      const exportLink = findExportLink(filtered.text, filtered.url);
      if (exportLink && sameHost(exportLink.url, portalUrl)) {
        const exported = await session.request(exportLink.url, { originUrl: portalUrl });
        parsed = await parsePayload(exported);
      }
    }

    if (!parsed) {
      if (/no results|no data|0 rows/i.test(stripTags(filtered.text))) {
        return {
          ok: true,
          fallback: false,
          status: {
            ...status,
            detail: `Next Service Type Report returned no customers for ${range.fromDate} to ${range.toDate}.`,
          },
          vehicles: [],
          skipped: 0,
        };
      }
      return fail(
        status,
        "Insights returned the Next Service Type Report, but the customer rows could not be read. Upload a CSV or Excel file instead."
      );
    }

    return {
      ok: true,
      fallback: false,
      status: {
        ...status,
        detail: `Loaded ${parsed.vehicles.length} customers due from ${range.fromDate} to ${range.toDate}.`,
      },
      vehicles: parsed.vehicles,
      skipped: parsed.skipped || 0,
    };
  } catch (error) {
    return fail(
      status,
      `Insights portal could not be reached from this server (${redact(error)}). Upload a CSV or Excel file instead.`
    );
  }
}
