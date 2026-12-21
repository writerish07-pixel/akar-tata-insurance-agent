const BOTSPACE_BASE_URL = "https://public-api.bot.space";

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
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = data.error && data.error.message ? data.error.message : `HTTP ${response.status}`;
    throw new Error(reason);
  }
  return data.messages && data.messages[0] ? data.messages[0].id : "";
}

async function botspaceSend(path, payload) {
  const channelId = encodeURIComponent(process.env.BOTSPACE_CHANNEL_ID);
  const apiKey = encodeURIComponent(process.env.BOTSPACE_API_KEY);
  const response = await fetch(`${BOTSPACE_BASE_URL}/v1/${channelId}/message/${path}?apiKey=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason =
      (data && (data.message || data.error || (data.data && data.data.message))) || `HTTP ${response.status}`;
    throw new Error(String(reason));
  }
  const result = data && data.data ? data.data : data;
  return result && result.id ? String(result.id) : "";
}

async function sendViaBotspace({ mobile, body, bookingUrl, useTemplate, templateName, templateVariables }) {
  const phone = e164(mobile);
  const text = withBookingLink(body, bookingUrl);
  if (templateName) {
    return botspaceSend("send-message", {
      phone,
      templateId: templateName,
      variables: Array.isArray(templateVariables) ? templateVariables : [],
    });
  }
  if (useTemplate && process.env.BOTSPACE_TEMPLATE_ID && bookingUrl) {
    return botspaceSend("send-message", {
      phone,
      templateId: process.env.BOTSPACE_TEMPLATE_ID,
      variables: [bookingUrl],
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
    const parameters = (Array.isArray(templateVariables) ? templateVariables : []).map((text) => ({
      type: "text",
      text: String(text ?? ""),
    }));
    return graphSend({
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: templateName,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANG || "en" },
        components: parameters.length ? [{ type: "body", parameters }] : [],
      },
    });
  }
  if (process.env.WHATSAPP_TEMPLATE_NAME && bookingUrl) {
    const token = bookingUrl.split("/").pop();
    return graphSend({
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: process.env.WHATSAPP_TEMPLATE_NAME,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANG || "en" },
        components: [
          {
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "text", text: token }],
          },
        ],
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
  templateName,
  templateVariables,
} = {}) {
  const status = whatsappStatus();
  if (!mobile) {
    return { ok: false, mode: status.mode, status: "skipped", waId: "", error: "No mobile" };
  }
  if (!status.live) {
    return { ok: true, mode: "local", status: "recorded", waId: `local-${Date.now()}` };
  }

  try {
    const waId = botspaceConfigured()
      ? await sendViaBotspace({ mobile, body, bookingUrl, useTemplate, templateName, templateVariables })
      : await sendViaMeta({ mobile, body, bookingUrl, templateName, templateVariables });
    return { ok: true, mode: "live", status: "sent", waId };
  } catch (error) {
    return { ok: false, mode: "live", status: "failed", waId: "", error: error.message };
  }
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
