const parts = location.pathname.split("/").filter(Boolean);
const kind = parts[1] === "arrival" ? "arrival" : "contact";
const token = parts[2] || "";
const title = document.getElementById("staff-title");
const meta = document.getElementById("staff-meta");
const details = document.getElementById("staff-details");
const current = document.getElementById("staff-current");
const actions = document.getElementById("staff-actions");
const statusEl = document.getElementById("staff-status");

function contactLabel(value) {
  if (value === "contacted") return "Contacted";
  if (value === "not_contacted") return "Not contacted";
  return "Not marked yet";
}

function arrivalLabel(value) {
  if (value === "arrived") return "Arrived";
  if (value === "not_arrived") return "Did not show up";
  return "Waiting";
}

function statusLabel(value) {
  return value === "confirmed" ? "Confirmed" : "Booked";
}

function confirmationBlock(page) {
  const confirmation = page.confirmation || {};
  if (confirmation.sent) {
    return `<p class="hint">The confirmation WhatsApp was sent.</p>`;
  }
  if (!confirmation.canSend) return "";
  return `
    <div class="staff-send">
      <p class="hint">Send the customer confirmation for the details above:</p>
      <dl class="meta">
        <div><dt>Customer</dt><dd>${escapeHtml(page.customer.name)}</dd></div>
        <div><dt>Mobile</dt><dd>${escapeHtml(page.customer.mobile || "No mobile")}</dd></div>
        <div><dt>Vehicle</dt><dd>${escapeHtml(page.customer.vehicle)}</dd></div>
        <div><dt>Booked</dt><dd>${escapeHtml(page.booking.date)} at ${escapeHtml(page.booking.time)}</dd></div>
      </dl>
      <button type="button" class="btn wide" data-send-confirmation="1">Send confirmation WhatsApp</button>
    </div>`;
}

function render(page) {
  title.textContent = kind === "arrival" ? "Confirm arrival" : "Confirm contact";
  meta.textContent = `${page.customer.name} · ${page.dealership}`;
  details.innerHTML = `
    <div><dt>Customer</dt><dd>${escapeHtml(page.customer.name)}</dd></div>
    <div><dt>Mobile</dt><dd>${escapeHtml(page.customer.mobile || "No mobile")}</dd></div>
    <div><dt>Vehicle</dt><dd>${escapeHtml(page.customer.vehicle)}</dd></div>
    <div><dt>Booked</dt><dd>${escapeHtml(page.booking.date)} at ${escapeHtml(page.booking.time)}</dd></div>
    <div><dt>Status</dt><dd>${escapeHtml(statusLabel(page.booking.status))}</dd></div>
    <div><dt>Contact</dt><dd>${escapeHtml(contactLabel(page.booking.contactStatus))}</dd></div>
    <div><dt>Arrival</dt><dd>${escapeHtml(arrivalLabel(page.booking.arrival))}</dd></div>`;

  const closed = page.closed || page.booking.closed || page.booking.arrival === "arrived" || page.booking.arrival === "not_arrived";
  if (kind === "contact") {
    current.textContent = `Current contact mark: ${contactLabel(page.booking.contactStatus)}.`;
    if (closed) {
      actions.innerHTML = confirmationBlock(page);
      statusEl.textContent = page.confirmation && page.confirmation.sent
        ? "This booking is closed. The saved contact mark and confirmation send stay as they are."
        : "This booking is closed. The saved contact mark stays as it is.";
      return;
    }
    actions.innerHTML = `
      <button type="button" class="btn wide" data-mark="contacted">Contacted</button>
      <button type="button" class="btn ghost wide" data-mark="not_contacted">Not contacted</button>
      ${confirmationBlock(page)}`;
    return;
  }

  current.textContent = `Current arrival mark: ${arrivalLabel(page.booking.arrival)}.`;
  if (closed) {
    actions.innerHTML = "";
    statusEl.textContent = "The first saved arrival answer is kept.";
    return;
  }
  actions.innerHTML = `
    <button type="button" class="btn wide" data-arrival="arrived">Arrived</button>
    <button type="button" class="btn ghost wide" data-arrival="not_arrived">Did not show up</button>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function load() {
  const response = await fetch(`/api/staff/${kind}/${token}`);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    meta.textContent = data.error || "This staff link is not valid.";
    return;
  }
  render(data);
}

actions.addEventListener("click", async (event) => {
  const sendBtn = event.target.closest("[data-send-confirmation]");
  if (sendBtn) {
    sendBtn.disabled = true;
    const response = await fetch(`/api/staff/contact/${token}/confirmation`, { method: "POST" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      statusEl.textContent = data.error || "Could not send the confirmation WhatsApp.";
      if (data.page) render(data.page);
      else sendBtn.disabled = false;
      return;
    }
    render(data);
    statusEl.textContent = data.confirmation && data.confirmation.sent
      ? "Confirmation WhatsApp sent."
      : "Confirmation WhatsApp sent.";
    return;
  }
  const contactBtn = event.target.closest("[data-mark]");
  const arrivalBtn = event.target.closest("[data-arrival]");
  if (!contactBtn && !arrivalBtn) return;
  const response = await fetch(`/api/staff/${kind}/${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(contactBtn ? { mark: contactBtn.dataset.mark } : { arrival: arrivalBtn.dataset.arrival }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    statusEl.textContent = data.error || "Could not save that mark.";
    if (data.page) render(data.page);
    return;
  }
  render(data);
  statusEl.textContent = kind === "contact" ? "Contact mark saved." : "Arrival mark saved.";
});

load();
