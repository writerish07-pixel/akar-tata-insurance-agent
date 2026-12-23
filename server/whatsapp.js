import { createHmac, timingSafeEqual } from "node:crypto";

const REQUEST_TIMEOUT_MS = Number(process.env.WHATSAPP_TIMEOUT_MS || 20000);

function botspaceBaseUrl() {
  return String(process.env.BOTSPACE_BASE_URL || "https://public-api.bot.space").replace(/\/$/, "");
}

function botspaceConfigured() {
  return Boolean(process.env.BOTSPACE_API_KEY && process.env.BOTSPACE_CHANNEL_ID);
}

function metaConfigured() {
  return Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

export function whatsappStatus() {
  if (botspaceConfigured()) {
    return {
      mode: "live",
      live: true,
      provider: "botspace",
      detail: "Botspace WhatsApp credentials are configured on the server.",
    };
  }
  if (metaConfigured()) {
    return {
      mode: "live",
      live: true,
      provider: "meta",
      detail: "WhatsApp Cloud API credentials are configured on the server.",
    };
  }
  return {
    mode: "local",
    live: false,
    provider: "local",
    detail: "Local mode. Messages stay in the database.",
  };
}

function digits(mobile) {
  const value = String(mobile || "").replace(/\D/g, "");
  if (value.length === 10) return `91${value}`;
  if (value.length === 11 && value.startsWith("0")) return `91${value.slice(1)}`;
  return value;
}

function e164(mobile) {
  const value = digits(mobile);
  return value ? `+${value}` : "";
}

function withBookingLink(body, bookingUrl) {
  const text = String(body || "").trim();
  if (!bookingUrl) return text;
  if (text.includes(bookingUrl)) return text;
  return text ? `${text} ${bookingUrl}` : bookingUrl;
}

async function graphSend(payload) {
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const response = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = data.error && data.error.message ? data.error.message : `HTTP ${response.status}`;
    throw new Error(reason);
  }
  return data.messages && data.messages[0] ? data.messages[0].id : "";
}

function botspaceReason(data, fallback) {
  if (!data || typeof data !== "object") return fallback;
  const nested = data.data && typeof data.data === "object" ? data.data : {};
  const value = data.message || data.error || data.failedReason || nested.message || nested.failedReason || nested.error;
  if (Array.isArray(value)) return value.map((item) => String(item)).join("; ") || fallback;
  if (value && typeof value === "object") return JSON.stringify(value);
  return value ? String(value) : fallback;
}

function botspaceUrl(path) {
  const channelId = encodeURIComponent(process.env.BOTSPACE_CHANNEL_ID);
  const apiKey = encodeURIComponent(process.env.BOTSPACE_API_KEY);
  const joiner = path.includes("?") ? "&" : "?";
  return `${botspaceBaseUrl()}/v1/${channelId}${path}${joiner}apiKey=${apiKey}`;
}

async function botspaceRequest(path, { method = "GET", payload } = {}) {
  const response = await fetch(botspaceUrl(path), {
    method,
    headers: payload ? { "Content-Type": "application/json" } : undefined,
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(botspaceReason(data, `HTTP ${response.status}`));
  }
  if (data && (data.success === false || data.statusCode >= 400 || data.error)) {
    throw new Error(botspaceReason(data, "Botspace rejected the WhatsApp send."));
  }
  return data && data.data ? data.data : data;
}

async function botspaceDeliveryFailure(messageId) {
  if (!messageId) return "";
  const waitMs =
    process.env.BOTSPACE_DELIVERY_WAIT_MS == null || process.env.BOTSPACE_DELIVERY_WAIT_MS === ""
      ? 800
      : Number(process.env.BOTSPACE_DELIVERY_WAIT_MS);
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  try {
    const status = await botspaceRequest(`/message/${encodeURIComponent(messageId)}/delivery-status`);
    if (status && String(status.status || "").toUpperCase() === "FAILED") {
      return status.failedReason || "WhatsApp delivery failed.";
    }
    const message = await botspaceRequest(`/message/${encodeURIComponent(messageId)}`);
    if (message && message.failed) {
      return message.failedReason || "WhatsApp delivery failed.";
    }
  } catch {
    // Delivery lookup is best-effort. The send response still decides success.
  }
  return "";
}

async function botspaceSend(path, payload) {
  const result = await botspaceRequest(`/message/${path}`, { method: "POST", payload });
  const status = String((result && result.status) || "").toLowerCase();
  if (status && ["failed", "error", "rejected"].includes(status)) {
    throw new Error(botspaceReason(result, `Botspace send status ${result.status}`));
  }
  const id = result && (result.id || result._id) ? String(result.id || result._id) : "";
  if (!id) {
    throw new Error(botspaceReason(result, "Botspace did not return a message id."));
  }
  const failedReason = await botspaceDeliveryFailure(id);
  if (failedReason) throw new Error(failedReason);
  return id;
}

async function sendViaBotspace({ mobile, body, bookingUrl, templateName, templateVariables }) {
  const phone = e164(mobile);
  const text = withBookingLink(body, bookingUrl);
  if (templateName) {
    return botspaceSend("send-message", {
      phone,
      templateId: templateName,
      variables: Array.isArray(templateVariables) ? templateVariables : [],
    });
  }
  return botspaceSend("send-session-message", {
    phone,
    text,
  });
}

async function sendViaMeta({ mobile, body, bookingUrl, templateName, templateVariables }) {
  const to = digits(mobile);
  if (templateName) {
    const parameters = (Array.isArray(templateVariables) ? templateVariables : []).map((value) => ({
      type: "text",
      text: String(value ?? ""),
    }));
    return graphSend({
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: templateName,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANG || "en" },
        components: parameters.length
          ? [
              {
                type: "body",
                parameters,
              },
            ]
          : [],
      },
    });
  }
  if (bookingUrl) {
    return graphSend({
      messaging_product: "whatsapp",
      to,
      type: "interactive",
      interactive: {
        type: "cta_url",
        body: { text: body },
        action: {
          name: "cta_url",
          parameters: { display_text: "Booking", url: bookingUrl },
        },
      },
    });
  }
  return graphSend({
    messaging_product: "whatsapp",
    to,
    type: "text",
    text: { body },
  });
}

export async function sendWhatsApp({
  mobile,
  body,
  bookingUrl,
  useTemplate = false,
  templateName = "",
  templateVariables = [],
}) {
  const status = whatsappStatus();
  if (!mobile) {
    return { ok: false, mode: status.mode, status: "skipped", waId: "", error: "No mobile" };
  }
  if (useTemplate && !templateName) {
    return {
      ok: false,
      mode: status.mode,
      status: "failed",
      waId: "",
      error: "A Meta template name is required for this WhatsApp send.",
    };
  }
  if (!status.live) {
    return { ok: true, mode: "local", status: "recorded", waId: `local-${Date.now()}` };
  }

  try {
    const waId = botspaceConfigured()
      ? await sendViaBotspace({ mobile, body, bookingUrl, templateName, templateVariables })
      : await sendViaMeta({ mobile, body, bookingUrl, templateName, templateVariables });
    return { ok: true, mode: "live", status: "sent", waId };
  } catch (error) {
    // After a timeout nobody knows whether WhatsApp took the message, so it must not be retried automatically.
    const uncertain = error.name === "TimeoutError";
    return {
      ok: false,
      mode: "live",
      status: "failed",
      waId: "",
      uncertain,
      error: uncertain ? "WhatsApp did not answer in time. The message may or may not have gone out." : error.message,
    };
  }
}

function templateRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  if (Array.isArray(payload.data)) return payload.data;
  if (payload.data && typeof payload.data === "object") {
    if (Array.isArray(payload.data.data)) return payload.data.data;
    if (Array.isArray(payload.data.templates)) return payload.data.templates;
  }
  if (Array.isArray(payload.templates)) return payload.templates;
  return [];
}

function templateTotal(payload, fallback) {
  if (!payload || typeof payload !== "object") return fallback;
  const total = payload.total ?? payload.data?.total ?? payload.data?.count;
  const number = Number(total);
  return Number.isFinite(number) ? number : fallback;
}

function templateBody(row) {
  const desc = row.templateDesc && typeof row.templateDesc === "object" ? row.templateDesc : {};
  return String(desc.body || row.body || row.preview?.body || "").trim();
}

function templateButtons(row) {
  const desc = row.templateDesc && typeof row.templateDesc === "object" ? row.templateDesc : {};
  const buttons = Array.isArray(desc.buttons) ? desc.buttons : Array.isArray(row.buttons) ? row.buttons : [];
  return buttons
    .map((button) => String(button?.label || button?.text || button?.type || "").trim())
    .filter(Boolean)
    .join(", ");
}

function normalizeTemplate(row) {
  if (!row || typeof row !== "object") return null;
  const name = String(row.templateName || row.name || row.templateId || "").trim();
  if (!name) return null;
  const status = String(row.status || row.templateStatus || "APPROVED").trim().toUpperCase() || "APPROVED";
  return {
    id: String(row._id || row.id || ""),
    name,
    language: String(row.templateLanguage || row.language || "").trim(),
    status,
    category: String(row.category || "").trim(),
    body: templateBody(row),
    buttons: templateButtons(row),
  };
}

async function botspaceGet(path) {
  const channelId = encodeURIComponent(process.env.BOTSPACE_CHANNEL_ID);
  const apiKey = encodeURIComponent(process.env.BOTSPACE_API_KEY);
  const response = await fetch(`${botspaceBaseUrl()}/v1/${channelId}/${path}${path.includes("?") ? "&" : "?"}apiKey=${apiKey}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason =
      (data && (data.message || data.error || (data.data && data.data.message))) || `HTTP ${response.status}`;
    throw new Error(String(reason));
  }
  return data;
}

export async function listBotspaceApprovedTemplates() {
  if (!botspaceConfigured()) {
    throw new Error("Botspace WhatsApp credentials are not configured on the server.");
  }
  const approved = [];
  const seen = new Set();
  const limit = 100;
  let received = 0;
  for (let page = 1; page <= 50; page += 1) {
    const payload = await botspaceGet(`template/q?status=APPROVED&limit=${limit}&page=${page}`);
    const rawRows = templateRows(payload);
    const rows = rawRows.map(normalizeTemplate).filter(Boolean);
    const before = approved.length;
    received += rawRows.length;
    for (const row of rows) {
      if (row.status && row.status !== "APPROVED") continue;
      const key = `${row.name}::${row.language}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!row.body && row.id) {
        try {
          const detail = await botspaceGet(`template/${encodeURIComponent(row.id)}`);
          const filled = normalizeTemplate(detail?.data && typeof detail.data === "object" ? detail.data : detail);
          if (filled) {
            row.body = filled.body || row.body;
            row.buttons = filled.buttons || row.buttons;
            row.category = filled.category || row.category;
            row.language = filled.language || row.language;
          }
        } catch {
          // List row is enough to show the approved name.
        }
      }
      approved.push(row);
    }
    const totalValue = payload?.total ?? payload?.data?.total ?? payload?.data?.count;
    const hasTotal = Number.isFinite(Number(totalValue));
    const total = hasTotal ? Number(totalValue) : received;
    if (!rawRows.length || approved.length === before || (hasTotal && received >= total) || (!hasTotal && rawRows.length < limit)) {
      break;
    }
  }
  approved.sort((a, b) => a.name.localeCompare(b.name) || a.language.localeCompare(b.language));
  return approved;
}

function sameText(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

export function webhookProtected() {
  return Boolean(process.env.WEBHOOK_SECRET || process.env.WHATSAPP_APP_SECRET);
}

// Botspace: put ?token=<WEBHOOK_SECRET> on the callback URL. Meta: signs the body with the app secret.
export function webhookAllowed(req, url, rawBody) {
  if (!webhookProtected()) return true;
  if (process.env.WEBHOOK_SECRET) {
    if (sameText(url.searchParams.get("token") || req.headers["x-webhook-secret"], process.env.WEBHOOK_SECRET)) return true;
  }
  if (process.env.WHATSAPP_APP_SECRET) {
    const expected = `sha256=${createHmac("sha256", process.env.WHATSAPP_APP_SECRET).update(rawBody).digest("hex")}`;
    if (sameText(req.headers["x-hub-signature-256"], expected)) return true;
  }
  return false;
}

export function verifyWebhook(query) {
  const mode = query.get("hub.mode");
  const token = query.get("hub.verify_token");
  const challenge = query.get("hub.challenge");
  if (mode === "subscribe" && token && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return challenge || "";
  }
  return null;
}

function inboundText(payload) {
  if (!payload || typeof payload !== "object") return "";
  const inner = payload.payload && typeof payload.payload === "object" ? payload.payload : payload;
  return String(inner.text || inner.reply || inner.postbackText || payload.text || "").trim();
}

function botspaceMobile(phone) {
  if (!phone) return "";
  if (typeof phone === "string") return phone.replace(/\D/g, "");
  const country = String(phone.countryCode || "").replace(/\D/g, "");
  const number = String(phone.phone || "").replace(/\D/g, "");
  if (country && number) return `${country}${number}`;
  return number;
}

function parseBotspaceEvent(event) {
  if (!event || typeof event !== "object") return null;
  if (event.event && event.event !== "message-event") return null;
  if (event.direction && event.direction !== "incoming") return null;
  const nestedDirection = event.payload && event.payload.direction;
  if (nestedDirection && nestedDirection !== "incoming") return null;
  const text = inboundText(event.payload);
  const mobile = botspaceMobile(event.phone);
  if (!text || !mobile) return null;
  return {
    mobile,
    text,
    waId: event.id || "",
  };
}

function parseMetaStatuses(payload) {
  return (payload.entry || []).flatMap((entry) =>
    (entry.changes || []).flatMap((change) =>
      ((change.value && change.value.statuses) || [])
        .filter((item) => item && item.id)
        .map((item) => ({
          waId: String(item.id),
          status: String(item.status || "sent").toLowerCase(),
          failedReason: item.errors && item.errors[0] ? String(item.errors[0].title || item.errors[0].message || "") : "",
        }))
    )
  );
}

export function parseDeliveryUpdates(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload.flatMap((item) => parseDeliveryUpdates(item));
  if (Array.isArray(payload.entry)) return parseMetaStatuses(payload);
  if (payload.event && payload.event !== "delivery-update") return [];
  if (!payload.event && !payload.status && !payload.failedReason) return [];
  if (payload.event !== "delivery-update") return [];
  const waId = String(payload.id || "");
  if (!waId) return [];
  return [
    {
      waId,
      status: String(payload.status || "").toLowerCase() || "sent",
      failedReason: payload.failedReason || "",
    },
  ];
}

function parseMetaInbound(payload) {
  const messages = [];
  const entries = payload && payload.entry ? payload.entry : [];
  entries.forEach((entry) => {
    (entry.changes || []).forEach((change) => {
      const value = change.value || {};
      (value.messages || []).forEach((message) => {
        const text =
          (message.text && message.text.body) ||
          (message.button && message.button.text) ||
          (message.interactive && message.interactive.button_reply && message.interactive.button_reply.title) ||
          "";
        if (!text) return;
        messages.push({
          mobile: String(message.from || "").replace(/\D/g, ""),
          text,
          waId: message.id || "",
        });
      });
    });
  });
  return messages;
}

export function parseInbound(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) {
    return payload.flatMap((item) => parseInbound(item));
  }
  const botspace = parseBotspaceEvent(payload);
  if (botspace) return [botspace];
  return parseMetaInbound(payload);
}
