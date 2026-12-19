function liveConfigured() {
  return Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

export function whatsappStatus() {
  if (!liveConfigured()) {
    return {
      mode: "local",
      live: false,
      detail: "Local mode. Messages stay in the database.",
    };
  }
  return {
    mode: "live",
    live: true,
    detail: "WhatsApp Cloud API credentials are configured on the server.",
  };
}

function digits(mobile) {
  const value = String(mobile || "").replace(/\D/g, "");
  if (value.length === 10) return `91${value}`;
  return value;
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

export async function sendWhatsApp({ mobile, body, bookingUrl }) {
  const status = whatsappStatus();
  if (!mobile) {
    return { ok: false, mode: status.mode, status: "skipped", waId: "", error: "No mobile" };
  }
  if (!status.live) {
    return { ok: true, mode: "local", status: "recorded", waId: `local-${Date.now()}` };
  }

  const to = digits(mobile);
  try {
    let waId = "";
    if (process.env.WHATSAPP_TEMPLATE_NAME && bookingUrl) {
      const token = bookingUrl.split("/").pop();
      waId = await graphSend({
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
    } else if (bookingUrl) {
      waId = await graphSend({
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
    } else {
      waId = await graphSend({
        messaging_product: "whatsapp",
        to,
        type: "text",
        text: { body },
      });
    }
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

export function parseInbound(payload) {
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
