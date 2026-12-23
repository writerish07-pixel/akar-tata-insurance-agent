const state = {
  filter: "all",
  crmFilter: "all",
  dashboard: null,
  crm: null,
  user: null,
  threads: [],
  threadFilter: "all",
  threadQuery: "",
  activeThreadId: null,
  includeBooking: false,
  previewCustomerId: null,
  whatsappMode: "local",
  settingsTab: "workshop",
};

const toastEl = document.getElementById("toast");

function isAdmin() {
  return Boolean(state.user && state.user.role === "admin");
}

function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove("hidden");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toastEl.classList.add("hidden"), String(text || "").length > 80 ? 7000 : 2400);
}

function isoDate(value) {
  return String(value || "").slice(0, 10);
}

function defaultFromDate() {
  return new Date().toISOString().slice(0, 10);
}

function defaultToDate() {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + 30);
  return date.toISOString().slice(0, 10);
}

function currentDateRange() {
  return {
    fromDate: document.getElementById("insights-from").value || "",
    toDate: document.getElementById("insights-to").value || "",
  };
}

function fillDateInputs(fromDate, toDate) {
  const from = isoDate(fromDate) || defaultFromDate();
  const to = isoDate(toDate) || defaultToDate();
  const headerFrom = document.getElementById("insights-from");
  const headerTo = document.getElementById("insights-to");
  if (headerFrom && !headerFrom.value) headerFrom.value = from;
  if (headerTo && !headerTo.value) headerTo.value = to;
}

function authHeaders(extra = {}) {
  const token = sessionStorage.getItem("sd_token");
  return token ? { Authorization: `Bearer ${token}`, ...extra } : extra;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: authHeaders(options.headers || {}),
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    sessionStorage.removeItem("sd_token");
    location.href = "/login.html";
    throw new Error("Login required");
  }
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

function homeScreen() {
  return isAdmin() ? "admin" : "crm";
}

function allowedScreens() {
  return isAdmin() ? ["admin", "crm", "inbox", "customer", "settings", "users"] : ["crm", "inbox"];
}

function currentScreen() {
  const hash = (location.hash || `#${homeScreen()}`).slice(1);
  return allowedScreens().includes(hash) ? hash : homeScreen();
}

function applyRoleChrome() {
  document.getElementById("admin-nav").classList.toggle("hidden", !isAdmin());
  document.getElementById("crm-nav").classList.toggle("hidden", isAdmin());
  document.getElementById("admin-connections").classList.toggle("hidden", !isAdmin());
  document.getElementById("crm-connections").classList.toggle("hidden", isAdmin());
  document.getElementById("brand-title").textContent = isAdmin() ? "Admin" : "CRM";
  document.getElementById("brand-sub").textContent = isAdmin() ? "Reminders and setup" : "Inbox and bookings";
}

function showSettingsTab(tab) {
  state.settingsTab = tab;
  document.querySelectorAll("[data-settings-tab]").forEach((chip) => {
    chip.classList.toggle("active", chip.dataset.settingsTab === tab);
  });
  document.querySelectorAll("[data-settings-panel]").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.settingsPanel !== tab);
  });
  if (tab === "mobile") {
    loadTeamNumbers();
    if (state.dashboard) renderStaffAlertLists(state.dashboard.staffAlertSends || []);
  }
  if (tab === "office") loadUploadKeys();
}

function renderScreen() {
  const screen = currentScreen();
  if ((location.hash || "").slice(1) !== screen) {
    location.hash = `#${screen}`;
    return;
  }
  document.querySelectorAll(".screen").forEach((el) => {
    el.classList.toggle("active", el.id === `screen-${screen}`);
  });
  document.querySelectorAll(".nav-link").forEach((el) => {
    el.classList.toggle("active", el.dataset.screen === screen);
  });
  if (screen === "inbox") loadThreads();
  if (screen === "crm") loadCrm();
  if (screen === "customer") {
    loadPreview();
    loadApprovedTemplates();
  }
  if (screen === "users") loadUsers();
  if (screen === "settings") {
    if (isAdmin() && !state.dashboard) loadDashboard().then(() => showSettingsTab(state.settingsTab));
    else showSettingsTab(state.settingsTab);
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function statusLabel(status) {
  if (status === "due") return "Due soon";
  if (status === "overdue") return "Overdue";
  if (status === "booked") return "Booked";
  if (status === "confirmed") return "Confirmed";
  return status;
}

function arrivalLabel(arrival) {
  if (arrival === "arrived") return "Arrived";
  if (arrival === "not_arrived") return "Not arrived";
  return "Waiting";
}

function arrivalButtons(customerId, arrival) {
  return ["waiting", "arrived", "not_arrived"]
    .map(
      (value) =>
        `<button type="button" class="btn ghost small${arrival === value ? " active-arrival" : ""}" data-arrival="${escapeHtml(value)}" data-customer="${customerId}">${arrivalLabel(value)}</button>`
    )
    .join("");
}

function formatStamp(value) {
  if (!value) return "—";
  return String(value).replace("T", " ").slice(0, 16);
}

function followUpCell(row) {
  if (row.followUpStopped) {
    return `<div class="booking-cell">
      <span class="tag stopped">Stopped after booking</span>
      <span class="muted">${escapeHtml(row.lastDueTemplate || "No due template sent")}</span>
    </div>`;
  }
  if (row.followUpRestarted) {
    return `<div class="booking-cell">
      <span class="tag on">Follow-up restarted</span>
      <span>${escapeHtml(row.nextDueTemplate || "No due template today")}</span>
      <span class="muted">${escapeHtml(row.lastDueTemplate ? `Last ${row.lastDueTemplate}` : "No due reminder yet")}</span>
    </div>`;
  }
  return `<div class="booking-cell">
    <span class="tag on">Follow-up on</span>
    <span>${escapeHtml(row.nextDueTemplate || "No due template today")}</span>
    <span class="muted">${escapeHtml(row.lastDueTemplate ? `Last ${row.lastDueTemplate}` : "No due reminder yet")}</span>
  </div>`;
}

function contactLabel(value) {
  if (value === "contacted") return "Contacted";
  if (value === "not_contacted") return "Not contacted";
  return "";
}

function adminBookingCell(row) {
  const booking = row.booking || row.noShow;
  if (!booking) return escapeHtml(row.lastReminder);
  const noShow = Boolean(row.noShow) && !row.booking;
  const bookingLabel = noShow ? "No-show" : booking.status === "confirmed" ? "Confirmed" : "Booked";
  const contact = contactLabel(booking.contactStatus);
  return `<div class="booking-cell">
    <span>${escapeHtml(bookingLabel)} ${escapeHtml(booking.date)} ${escapeHtml(booking.time)}</span>
    <span class="tag ${escapeHtml(noShow ? "not_arrived" : booking.status === "confirmed" ? "confirmed" : "booked")}">${escapeHtml(bookingLabel)}</span>
    ${contact ? `<span class="tag ${escapeHtml(booking.contactStatus)}">${escapeHtml(contact)}</span>` : ""}
    ${noShow ? `<span class="tag not_arrived">Not arrived</span>` : ""}
  </div>`;
}

function displayTeamMobile(value) {
  const digits = String(value || "");
  return digits.startsWith("91") && digits.length === 12 ? digits.slice(2) : digits;
}

function adminArrivalCell(row) {
  const booking = row.booking || row.noShow;
  if (!booking) return "—";
  const arrival = booking.arrival || "waiting";
  return `<span class="tag ${escapeHtml(arrival)}">${escapeHtml(arrivalLabel(arrival))}</span>`;
}

function contactCell(row) {
  const booking = row.booking || row.noShow;
  const contact = booking ? contactLabel(booking.contactStatus) : "";
  if (!contact) return `<span class="muted">Not marked</span>`;
  return `<span class="tag ${escapeHtml(booking.contactStatus)}">${escapeHtml(contact)}</span>`;
}

function staffAlertKind(kind) {
  if (kind === "today") return "Arrival today";
  if (kind === "showup") return "Show-up check";
  return "Booking alert";
}

function staffAlertStatus(item) {
  if (item.status === "failed") return item.error ? `failed · ${item.error}` : "failed";
  return item.status || "recorded";
}

function renderStaffAlertLists(alerts) {
  const html = alerts.length
    ? alerts
        .map(
          (item) => `<li>
            <strong>${escapeHtml(item.templateName)}</strong>
            <p>${escapeHtml(staffAlertKind(item.kind))} · ${escapeHtml(item.teamName || item.name)} · ${escapeHtml(displayTeamMobile(item.mobile))} · ${escapeHtml(staffAlertStatus(item))} · ${escapeHtml(formatStamp(item.createdAt))}</p>
            <p class="muted">${escapeHtml(item.name)}</p>
          </li>`
        )
        .join("")
    : `<li class="muted">No staff WhatsApp recorded yet.</li>`;
  const dashboardList = document.getElementById("staff-alert-list");
  const settingsList = document.getElementById("settings-staff-alert-list");
  if (dashboardList) dashboardList.innerHTML = html;
  if (settingsList) settingsList.innerHTML = html;
}

function confirmationCell(row) {
  const confirmation = row.bookingConfirmation;
  if (!confirmation || !confirmation.sent) return `<span class="muted">Not recorded</span>`;
  return `<div class="booking-cell">
    <span>${escapeHtml(confirmation.templateName)}</span>
    <span class="muted">${escapeHtml(confirmation.status || "recorded")} · ${escapeHtml(formatStamp(confirmation.sentAt))}</span>
  </div>`;
}

function twoHourCell(row) {
  const reminder = row.twoHourReminder;
  if (!reminder) return "—";
  if (reminder.sent) {
    return `<div class="booking-cell">
      <span>Sent</span>
      <span class="muted">${escapeHtml(reminder.templateName)} · ${escapeHtml(formatStamp(reminder.sentAt))}</span>
    </div>`;
  }
  if (reminder.cancelled) {
    return `<div class="booking-cell">
      <span>Cancelled after no-show</span>
      <span class="muted">${escapeHtml(reminder.templateName)}</span>
    </div>`;
  }
  return `<div class="booking-cell">
    <span>Scheduled</span>
    <span class="muted">${escapeHtml(formatStamp(reminder.scheduledAt))}</span>
  </div>`;
}

function crmBookingActions(row) {
  const booking = row.booking || row.noShow;
  if (!row.booking) {
    return `<div class="booking-cell">
      <span class="muted">No-show kept for ${escapeHtml(booking.date)} ${escapeHtml(booking.time)}</span>
      <button type="button" class="btn ghost small" data-open-inbox="${row.id}">Open chat</button>
    </div>`;
  }
  return `<div class="booking-cell">
    ${booking.status === "booked" ? `<button type="button" class="btn small" data-confirm-booking="${row.id}">Confirm booking</button>` : ""}
    <div class="arrival-row">${arrivalButtons(row.id, booking.arrival)}</div>
    <button type="button" class="btn ghost small" data-open-inbox="${row.id}">Open chat</button>
  </div>`;
}

function visibleCrmBookings() {
  const rows = (state.crm && state.crm.bookings) || [];
  if (state.crmFilter === "all") return rows;
  if (state.crmFilter === "waiting" || state.crmFilter === "arrived") {
    return rows.filter((row) => row.booking && row.booking.arrival === state.crmFilter);
  }
  return rows.filter((row) => (row.booking || row.noShow) && (row.booking || row.noShow).status === state.crmFilter);
}

function visibleCrmDue() {
  const rows = (state.crm && state.crm.dueCustomers) || [];
  if (state.filter === "all") return rows;
  if (state.filter === "booked") return rows.filter((row) => row.booking || row.noShow);
  return rows.filter((row) => row.status === state.filter);
}

async function loadDashboard() {
  const data = await api(`/api/dashboard?filter=${encodeURIComponent(state.filter)}`);
  state.dashboard = data;
  state.user = data.user;
  state.whatsappMode = data.connections.whatsapp.mode;
  applyRoleChrome();
  document.getElementById("signed-in-as").textContent = `${data.user.userId} · ${data.user.role}`;
  document.getElementById("stat-due").textContent = data.stats.dueSoon;
  document.getElementById("stat-overdue").textContent = data.stats.overdue;
  document.getElementById("stat-campaigns").textContent = data.stats.campaignsLive;
  document.getElementById("stat-booked").textContent = data.stats.booked || 0;
  document.getElementById("stat-confirmed").textContent = data.stats.confirmed || 0;
  document.getElementById("stat-followup-stopped").textContent = data.stats.followUpStopped || 0;
  document.getElementById("stat-confirmations").textContent = data.stats.confirmationsSent || 0;
  document.getElementById("stat-two-hour").textContent = data.stats.twoHourSent || 0;
  document.getElementById("stat-two-hour-note").textContent = `${data.stats.twoHourScheduled || 0} still scheduled`;
  document.getElementById("stat-contacted").textContent = data.stats.contacted || 0;
  document.getElementById("stat-noshows").textContent = data.stats.noShows || 0;
  document.getElementById("stat-followup-restarted").textContent = data.stats.followUpRestarted || 0;
  document.getElementById("stat-staff-alerts").textContent = data.stats.staffAlertsSent || 0;
  document.getElementById("stat-staff-alerts-note").textContent = data.stats.staffAlertsFailed
    ? `${data.stats.staffAlertsFailed} failed`
    : "Team WhatsApp";
  document.getElementById("stat-team-numbers").textContent = data.stats.teamNumbers || 0;
  renderStaffAlertLists(data.staffAlertSends || []);

  const banner = document.getElementById("mode-banner");
  banner.textContent = `${data.connections.insights.detail} ${data.connections.whatsapp.detail}`;
  banner.classList.toggle("local", data.connections.whatsapp.mode === "local");
  document.getElementById("insights-pill").textContent = `Insights · ${data.connections.insights.mode}`;
  document.getElementById("whatsapp-pill").textContent = `WhatsApp · ${data.connections.whatsapp.mode}`;
  document.getElementById("insights-status").value = data.connections.insights.detail;
  document.getElementById("whatsapp-status").value = data.connections.whatsapp.detail;
  await loadUploadKeys();
  fillDateInputs(data.connections.insights.fromDate, data.connections.insights.toDate);

  const form = document.getElementById("settings-form");
  form.dealership.value = data.settings.dealership || "";
  form.whatsappName.value = data.settings.whatsappName || "";
  form.reminderWindowDays.value = data.settings.reminderWindowDays || "30";
  form.serviceIntervalDays.value = data.settings.serviceIntervalDays || "180";
  form.publicBaseUrl.value = data.settings.publicBaseUrl || "";
  if (form.insightsToken) {
    form.insightsToken.value = "";
    form.insightsToken.placeholder = data.connections.insights.tokenSet
      ? "Saved. Paste a new token to replace it."
      : "Paste the Tata JWT. The saved token is not shown again.";
  }

}

async function loadCrm() {
  const data = await api("/api/crm");
  state.crm = data;
  state.user = data.user;
  state.whatsappMode = data.whatsapp.mode;
  applyRoleChrome();
  document.getElementById("signed-in-as").textContent = `${data.user.userId} · ${data.user.role === "admin" ? "admin" : "CRM staff"}`;
  document.getElementById("crm-stat-unread").textContent = data.stats.unread || 0;
  document.getElementById("crm-stat-booked").textContent = data.stats.booked || 0;
  document.getElementById("crm-stat-confirmed").textContent = data.stats.confirmed || 0;
  document.getElementById("crm-stat-waiting").textContent = data.stats.waiting || 0;
  document.getElementById("crm-stat-arrived").textContent = data.stats.arrived || 0;
  document.getElementById("crm-stat-not-arrived").textContent = `${data.stats.notArrived || 0} not arrived`;
  document.getElementById("crm-whatsapp-pill").textContent = `WhatsApp · ${data.whatsapp.mode}`;
  document.getElementById("simulate-inbound").classList.toggle("hidden", data.whatsapp.mode !== "local");

  const banner = document.getElementById("mode-banner");
  banner.textContent = data.whatsapp.detail;
  banner.classList.toggle("local", data.whatsapp.mode === "local");

  const dueRows = visibleCrmDue();
  document.getElementById("due-body").innerHTML = dueRows.length
    ? dueRows
        .map(
          (row) => `<tr>
        <td><strong>${escapeHtml(row.name)}</strong><br /><span class="muted">${escapeHtml(row.mobile || "No mobile")}</span></td>
        <td>${escapeHtml(row.model)} · ${escapeHtml(row.registration || row.chassis)}</td>
        <td><span class="tag ${escapeHtml(row.status)}">${statusLabel(row.status)}</span><br />${escapeHtml(row.dueDate || "—")}</td>
        <td>${followUpCell(row)}</td>
        <td>${escapeHtml(row.lastReminder || "Not sent")}</td>
        <td>
          ${
            row.followUpStopped
              ? `<span class="muted">Follow-up stopped</span>`
              : `<button type="button" class="btn ghost small" data-remind="${row.id}">Remind</button>`
          }
        </td>
      </tr>`
        )
        .join("")
    : `<tr><td colspan="6" class="muted">No due customers in this view.</td></tr>`;

  document.getElementById("campaign-list").innerHTML = (data.campaigns || [])
    .map(
      (item) => `<li>
        <strong>${escapeHtml(item.name)}</strong>
        <p>${escapeHtml(item.audience)} · ${item.sent_count || 0} sent · ${escapeHtml(item.status)}</p>
        <button type="button" class="btn small" data-send-campaign="${item.id}">Send campaign</button>
      </li>`
    )
    .join("") || `<li class="muted">No campaigns yet.</li>`;

  const rows = visibleCrmBookings();
  document.getElementById("crm-booking-body").innerHTML = rows.length
    ? rows
        .map((row) => {
          const booking = row.booking || row.noShow;
          const contact = contactLabel(booking.contactStatus);
          return `<tr>
            <td><strong>${escapeHtml(row.name)}</strong><br /><span class="muted">${escapeHtml(row.mobile || "No mobile")}</span></td>
            <td>${escapeHtml(row.model)} · ${escapeHtml(row.registration || row.chassis)}</td>
            <td>${escapeHtml(booking.date)} ${escapeHtml(booking.time)}</td>
            <td>
              <span class="tag ${escapeHtml(booking.status === "confirmed" ? "confirmed" : "booked")}">${escapeHtml(booking.status === "confirmed" ? "Confirmed" : "Booked")}</span>
              <span class="tag ${escapeHtml(booking.arrival)}">${escapeHtml(arrivalLabel(booking.arrival))}</span>
              ${contact ? `<span class="tag ${escapeHtml(booking.contactStatus)}">${escapeHtml(contact)}</span>` : ""}
              ${row.noShow && !row.booking ? `<span class="tag not_arrived">No-show</span>` : ""}
            </td>
            <td>${crmBookingActions(row)}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="5" class="muted">No booked customers in this view.</td></tr>`;

  const customers = data.customers || [];
  document.getElementById("crm-customer-body").innerHTML = customers.length
    ? customers
        .map(
          (row) => `<tr>
            <td><strong>${escapeHtml(row.name)}</strong><br /><span class="muted">${escapeHtml(row.chassis || row.registration || "")}</span></td>
            <td>${escapeHtml(row.model || "")} · ${escapeHtml(row.registration || row.chassis || "")}</td>
            <td>${escapeHtml(row.mobile || "No mobile")}</td>
            <td>${escapeHtml(row.nextService || row.dueDate || "")}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="muted">No workshop customers imported yet.</td></tr>`;
}

function setCrmUploadStatus(text, kind) {
  const status = document.getElementById("crm-upload-status");
  status.textContent = text || "";
  status.classList.toggle("hidden", !text);
  status.classList.toggle("error", kind === "error");
  status.classList.toggle("ok", kind === "ok");
}

async function downloadSampleExcel() {
  const response = await fetch("/api/import/sample.xlsx", {
    credentials: "same-origin",
    headers: authHeaders(),
  });
  if (response.status === 401) {
    sessionStorage.removeItem("sd_token");
    location.href = "/login.html";
    return;
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "Could not download the sample Excel file");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "insights-sample.xlsx";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function loadThreads() {
  const data = await api("/api/threads");
  state.threads = data.threads;
  if (!state.activeThreadId && data.threads[0]) state.activeThreadId = data.threads[0].id;
  renderThreads();
  if (state.activeThreadId) await loadThread(state.activeThreadId);
}

function visibleThreads() {
  return state.threads.filter((thread) => {
    const matchesFilter =
      state.threadFilter === "all" ||
      (state.threadFilter === "inbound" && thread.lastDir === "inbound") ||
      (state.threadFilter === "outbound" && thread.lastDir === "outbound");
    const q = state.threadQuery.trim().toLowerCase();
    const matchesQuery = !q || thread.name.toLowerCase().includes(q) || String(thread.mobile || "").includes(q);
    return matchesFilter && matchesQuery;
  });
}

function renderThreads() {
  const list = visibleThreads();
  document.getElementById("threads").innerHTML = list
    .map(
      (thread) => `<button type="button" class="thread ${thread.id === state.activeThreadId ? "active" : ""}" data-thread="${thread.id}">
        <strong>${escapeHtml(thread.name)} ${thread.unread ? `<span class="unread">${thread.unread}</span>` : ""}</strong>
        <span>${escapeHtml(thread.preview)}</span>
        <em>${thread.lastDir === "inbound" ? "Inbound" : "Outbound"} · ${escapeHtml(thread.vehicle)}${
          thread.booking ? ` · ${thread.booking.status === "confirmed" ? "Confirmed" : "Booked"} · ${arrivalLabel(thread.booking.arrival)}` : ""
        }</em>
      </button>`
    )
    .join("");
}

async function loadThread(id) {
  state.activeThreadId = Number(id);
  const data = await api(`/api/threads/${id}`);
  document.getElementById("thread-head").innerHTML = `<h3>${escapeHtml(data.customer.name)}</h3><p>${escapeHtml(data.customer.mobile || "No mobile")} · ${escapeHtml(data.customer.model)} · ${escapeHtml(data.customer.registration || data.customer.chassis)}</p>`;
  const bookingBar = document.getElementById("booking-bar");
  if (data.customer.booking || data.customer.noShow) {
    const booking = data.customer.booking || data.customer.noShow;
    const bookingLabel = booking.status === "confirmed" ? "Confirmed" : "Booked";
    const contact = contactLabel(booking.contactStatus);
    bookingBar.classList.remove("hidden");
    bookingBar.innerHTML = `<p>${escapeHtml(bookingLabel)} for ${escapeHtml(booking.date)} at ${escapeHtml(booking.time)} · Arrival: ${escapeHtml(arrivalLabel(booking.arrival))}${
      contact ? ` · ${escapeHtml(contact)}` : ""
    }${data.customer.noShow && !data.customer.booking ? " · No-show" : ""}</p>
      ${
        data.customer.booking
          ? `${booking.status === "booked" ? `<button type="button" class="btn small" data-confirm-booking="${data.customer.id}">Confirm booking</button>` : ""}
      ${arrivalButtons(data.customer.id, booking.arrival)}`
          : ""
      }`;
  } else {
    bookingBar.classList.add("hidden");
    bookingBar.innerHTML = "";
  }
  document.getElementById("messages").innerHTML = data.messages
    .map(
      (msg) => `<article class="msg ${msg.direction}">
        <span class="dir">${msg.direction === "out" ? "Outbound" : "Inbound"}</span>
        <p>${escapeHtml(msg.body)}</p>
        ${msg.bookingUrl ? `<a class="cta" href="${escapeHtml(msg.bookingUrl)}" target="_blank" rel="noreferrer">Booking</a>` : ""}
        <time>${escapeHtml(msg.createdAt.slice(11, 16))}</time>
      </article>`
    )
    .join("");
  renderThreads();
}

function renderApprovedTemplates(data) {
  const status = document.getElementById("template-sync-status");
  const body = document.getElementById("approved-template-body");
  const expected = document.getElementById("expected-templates");
  if (!status || !body || !expected) return;
  const templates = data.templates || [];
  if (data.error) {
    status.textContent = data.error;
  } else if (data.syncedAt) {
    status.textContent = `${templates.length} approved template${templates.length === 1 ? "" : "s"} synced from Botspace.`;
  } else if (data.whatsapp && data.whatsapp.provider === "botspace") {
    status.textContent = "Botspace credentials are configured. Sync to load approved templates.";
  } else {
    status.textContent = "Botspace WhatsApp credentials are not configured on the server.";
  }
  body.innerHTML = templates.length
    ? templates
        .map(
          (row) => `<tr>
            <td><strong>${escapeHtml(row.name)}</strong></td>
            <td>${escapeHtml(row.language || "—")}</td>
            <td>${escapeHtml(row.category || "—")}</td>
            <td>${escapeHtml(row.buttons || "—")}</td>
            <td>${escapeHtml(row.body || "—")}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="muted">No approved templates synced yet.</td></tr>`;
  expected.innerHTML = (data.expected || [])
    .map((row) => {
      const stateLabel = data.syncedAt ? (row.approved ? "Approved in Botspace" : "Not in the approved list") : "Not synced yet";
      return `<li><strong>${escapeHtml(row.name)}</strong> · ${escapeHtml(stateLabel)}</li>`;
    })
    .join("");
}

async function loadApprovedTemplates({ sync = false } = {}) {
  const data = sync
    ? await api("/api/templates/sync", { method: "POST" })
    : await api("/api/templates");
  renderApprovedTemplates(data);
  return data;
}

async function loadPreview() {
  if (!state.dashboard) await loadDashboard();
  const customer = state.dashboard.customers.find((row) => row.id === state.previewCustomerId) || state.dashboard.customers[0];
  if (!customer) return;
  state.previewCustomerId = customer.id;
  const data = await api(`/api/customers/${customer.id}/preview`);
  document.getElementById("preview-from").textContent = data.whatsappName;
  document.getElementById("preview-body").textContent = data.body;
  document.getElementById("preview-meta").innerHTML = `
    <div><dt>To</dt><dd>${escapeHtml(data.customer.name)} · ${escapeHtml(data.customer.mobile || "No mobile")}</dd></div>
    <div><dt>Vehicle</dt><dd>${escapeHtml(data.customer.model)} · ${escapeHtml(data.customer.registration || data.customer.chassis)}</dd></div>
    <div><dt>Due</dt><dd>${escapeHtml(data.customer.dueDate || "—")}</dd></div>
    <div><dt>Template</dt><dd>${escapeHtml(data.templateName || data.reminderSkipMessage || "No due template today")}</dd></div>
    <div><dt>From</dt><dd>${escapeHtml(data.whatsappName)}</dd></div>`;
  document.getElementById("open-booking").href = data.bookingUrl;
}

async function refreshCrmViews() {
  await loadCrm();
  if (currentScreen() === "inbox") {
    if (state.activeThreadId) await loadThread(state.activeThreadId);
    await loadThreads();
  }
}

document.querySelectorAll("[data-goto]").forEach((btn) => {
  btn.addEventListener("click", () => {
    location.hash = `#${btn.dataset.goto}`;
  });
});

document.querySelectorAll("[data-due]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    state.filter = btn.dataset.due;
    document.querySelectorAll("[data-due]").forEach((chip) => chip.classList.toggle("active", chip === btn));
    await loadCrm();
  });
});

document.querySelectorAll("[data-crm-filter]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    state.crmFilter = btn.dataset.crmFilter;
    document.querySelectorAll("[data-crm-filter]").forEach((chip) => chip.classList.toggle("active", chip === btn));
    await loadCrm();
  });
});

document.querySelectorAll("[data-settings-tab]").forEach((btn) => {
  btn.addEventListener("click", () => showSettingsTab(btn.dataset.settingsTab));
});

async function markArrival(customerId, arrival) {
  await api(`/api/customers/${customerId}/arrival`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ arrival }),
  });
  showToast(
    arrival === "not_arrived"
      ? "Marked not arrived. Customer service follow-up started again."
      : `Arrival marked ${arrivalLabel(arrival).toLowerCase()}.`
  );
  await refreshCrmViews();
}

async function confirmBooking(customerId) {
  const result = await api(`/api/customers/${customerId}/confirm-booking`, { method: "POST" });
  if (result.alreadySent) {
    showToast("Booking confirmed. The customer confirmation was already sent.");
  } else {
    showToast(
      result.mode === "local"
        ? "Booking confirmed. Confirmation recorded in local WhatsApp mode."
        : "Booking confirmed. Confirmation sent."
    );
  }
  await refreshCrmViews();
}

function remindToast(result) {
  const send = result && result.result ? result.result : result || {};
  if (send.skipped) return send.error || "No reminder was sent.";
  if (!send.ok) return send.error || "Reminder was not sent.";
  if (send.mode === "local") return "Reminder recorded in local WhatsApp mode.";
  return send.templateName ? `Reminder sent with ${send.templateName}.` : "Reminder sent.";
}

document.getElementById("due-body").addEventListener("click", async (event) => {
  const remind = event.target.closest("[data-remind]");
  if (!remind) return;
  try {
    const result = await api(`/api/customers/${remind.dataset.remind}/remind`, { method: "POST" });
    showToast(remindToast(result));
  } catch (error) {
    showToast(error.message || "Reminder was not sent.");
  }
  await loadCrm();
});

document.getElementById("crm-booking-body").addEventListener("click", async (event) => {
  const confirm = event.target.closest("[data-confirm-booking]");
  const arrival = event.target.closest("[data-arrival]");
  const open = event.target.closest("[data-open-inbox]");
  if (confirm) await confirmBooking(confirm.dataset.confirmBooking);
  if (arrival) await markArrival(arrival.dataset.customer, arrival.dataset.arrival);
  if (open) {
    state.activeThreadId = Number(open.dataset.openInbox);
    location.hash = "#inbox";
  }
});

document.getElementById("booking-bar").addEventListener("click", async (event) => {
  const confirm = event.target.closest("[data-confirm-booking]");
  const arrival = event.target.closest("[data-arrival]");
  if (confirm) await confirmBooking(confirm.dataset.confirmBooking);
  if (arrival) await markArrival(arrival.dataset.customer, arrival.dataset.arrival);
});

document.getElementById("sync-insights").addEventListener("click", async () => {
  const range = currentDateRange();
  const result = await api("/api/insights/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(range),
  });
  if (result.fallback) {
    showToast(result.message || "Insights sync failed. Upload a CSV or Excel file instead.");
  } else {
    showToast(result.message || `Imported ${result.imported} vehicles from Insights.`);
  }
  await loadDashboard();
});

document.getElementById("load-sample").addEventListener("click", async () => {
  const result = await api("/api/import/sample", { method: "POST" });
  showToast(`Loaded ${result.imported} sample vehicles.`);
  await loadDashboard();
});

document.getElementById("download-sample").addEventListener("click", async () => {
  try {
    await downloadSampleExcel();
    showToast("Sample Excel downloaded.");
  } catch (error) {
    showToast(error.message);
  }
});

document.getElementById("crm-download-sample").addEventListener("click", async () => {
  try {
    await downloadSampleExcel();
    setCrmUploadStatus("Sample Excel downloaded.", "ok");
    showToast("Sample Excel downloaded.");
  } catch (error) {
    setCrmUploadStatus(error.message, "error");
    showToast(error.message);
  }
});

document.getElementById("crm-excel-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const excel = /\.xlsx$/i.test(file.name);
  try {
    const result = await api("/api/import/file", {
      method: "POST",
      headers: {
        "Content-Type": excel
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "text/csv",
        "X-Filename": file.name,
      },
      body: excel ? await file.arrayBuffer() : await file.text(),
    });
    const message = `Imported ${result.imported} vehicles from ${result.source === "xlsx" ? "Excel" : "CSV"}.`;
    setCrmUploadStatus(message, "ok");
    showToast(message);
    await loadCrm();
  } catch (error) {
    setCrmUploadStatus(error.message, "error");
    showToast(error.message);
  }
  event.target.value = "";
});

function leadPayload(form) {
  return {
    name: form.name.value.trim(),
    mobile: form.mobile.value.trim(),
    model: form.model.value.trim(),
    registration: form.registration.value.trim(),
    chassis: form.chassis.value.trim(),
    dueDate: form.dueDate.value,
    lastService: form.lastService.value,
  };
}

async function saveLead(form, statusEl, reload) {
  if (statusEl) {
    statusEl.textContent = "";
    statusEl.classList.add("hidden");
  }
  try {
    const saved = await api("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(leadPayload(form)),
    });
    form.reset();
    showToast(`Saved ${saved.customer.name}.`);
    if (statusEl) {
      statusEl.textContent = `Saved ${saved.customer.name} · ${saved.customer.dueDate || ""}`;
      statusEl.classList.remove("hidden", "error");
      statusEl.classList.add("ok");
    }
    await reload();
  } catch (error) {
    showToast(error.message);
    if (statusEl) {
      statusEl.textContent = error.message;
      statusEl.classList.remove("hidden", "ok");
      statusEl.classList.add("error");
    }
  }
}

document.getElementById("admin-lead-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await saveLead(event.target, document.getElementById("admin-lead-status"), loadDashboard);
});

document.getElementById("crm-lead-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await saveLead(event.target, document.getElementById("crm-lead-status"), loadCrm);
});

document.getElementById("csv-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const excel = /\.xlsx$/i.test(file.name);
  const result = await api("/api/import/file", {
    method: "POST",
    headers: {
      "Content-Type": excel
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "text/csv",
      "X-Filename": file.name,
    },
    body: excel ? await file.arrayBuffer() : await file.text(),
  });
  showToast(`Imported ${result.imported} vehicles from ${result.source === "xlsx" ? "Excel" : "CSV"}.`);
  event.target.value = "";
  await loadDashboard();
});

function resetTeamNumberForm() {
  const form = document.getElementById("team-number-form");
  form.reset();
  form.id.value = "";
  document.getElementById("save-team-number").textContent = "Save number";
  document.getElementById("cancel-team-number").classList.add("hidden");
}

async function loadTeamNumbers() {
  const data = await api("/api/team-numbers");
  const list = document.getElementById("team-number-list");
  if (!data.numbers.length) {
    list.innerHTML = "<li class=\"muted\">No team WhatsApp numbers yet.</li>";
    return;
  }
  list.innerHTML = data.numbers
    .map(
      (row) => `<li>
        <strong>${escapeHtml(row.name)}</strong>
        <span>${escapeHtml(row.mobile)}</span>
        <button type="button" class="btn ghost small" data-edit-team="${row.id}" data-name="${escapeHtml(row.name)}" data-mobile="${escapeHtml(row.mobile)}">Edit</button>
        <button type="button" class="btn ghost small" data-remove-team="${row.id}">Remove</button>
      </li>`
    )
    .join("");
}

document.getElementById("team-number-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const payload = { name: form.name.value.trim(), mobile: form.mobile.value.trim() };
  try {
    if (form.id.value) {
      await api(`/api/team-numbers/${form.id.value}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      showToast("Team number updated.");
    } else {
      await api("/api/team-numbers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      showToast("Team number saved.");
    }
    resetTeamNumberForm();
    await loadTeamNumbers();
  } catch (error) {
    showToast(error.message);
  }
});

document.getElementById("cancel-team-number").addEventListener("click", () => resetTeamNumberForm());

document.getElementById("team-number-list").addEventListener("click", async (event) => {
  const edit = event.target.closest("[data-edit-team]");
  const remove = event.target.closest("[data-remove-team]");
  if (edit) {
    const form = document.getElementById("team-number-form");
    form.id.value = edit.dataset.editTeam;
    form.name.value = edit.dataset.name;
    form.mobile.value = edit.dataset.mobile;
    document.getElementById("save-team-number").textContent = "Save changes";
    document.getElementById("cancel-team-number").classList.remove("hidden");
    return;
  }
  if (!remove) return;
  try {
    await api(`/api/team-numbers/${remove.dataset.removeTeam}`, { method: "DELETE" });
    showToast("Team number removed.");
    resetTeamNumberForm();
    await loadTeamNumbers();
  } catch (error) {
    showToast(error.message);
  }
});

async function loadUploadKeys() {
  const data = await api("/api/upload-keys");
  const list = document.getElementById("upload-key-list");
  if (!data.keys.length) {
    list.innerHTML = "<li class=\"muted\">No upload keys yet.</li>";
    return;
  }
  list.innerHTML = data.keys
    .map(
      (key) => `<li>
        <strong>${escapeHtml(key.label)}</strong>
        <span>${escapeHtml(key.prefix)}… · ${key.revoked ? "Revoked" : "Active"}</span>
        <span class="muted">${key.lastUsedAt ? `Last used ${escapeHtml(key.lastUsedAt.slice(0, 16).replace("T", " "))}` : "Not used yet"}</span>
        ${key.revoked ? "" : `<button type="button" class="btn ghost small" data-revoke-key="${key.id}">Revoke</button>`}
      </li>`
    )
    .join("");
}

document.getElementById("upload-key-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const result = await api("/api/upload-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label: form.label.value.trim() || "Office PC" }),
  });
  form.reset();
  const box = document.getElementById("new-upload-key-box");
  const field = document.getElementById("new-upload-key");
  field.value = result.key.key;
  box.classList.remove("hidden");
  showToast("Upload key created. Copy it into the office connector.");
  await loadUploadKeys();
});

document.getElementById("copy-upload-key").addEventListener("click", async () => {
  const value = document.getElementById("new-upload-key").value;
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    showToast("Upload key copied.");
  } catch {
    document.getElementById("new-upload-key").select();
    showToast("Select the key and copy it.");
  }
});

document.getElementById("upload-key-list").addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-revoke-key]");
  if (!btn) return;
  await api(`/api/upload-keys/${btn.dataset.revokeKey}/revoke`, { method: "POST" });
  showToast("Upload key revoked.");
  await loadUploadKeys();
});

function lastActiveAdminId(users) {
  const admins = users.filter((user) => user.role === "admin" && user.active);
  return admins.length === 1 ? admins[0].id : null;
}

async function loadUsers() {
  const data = await api("/api/users");
  const lockedId = lastActiveAdminId(data.users);
  document.getElementById("users-body").innerHTML = data.users
    .map((user) => {
      const locked = user.id === lockedId;
      return `<tr>
        <td>${escapeHtml(user.userId)}</td>
        <td>
          <select data-role-user="${user.id}" ${locked ? "disabled" : ""} aria-label="Role for ${escapeHtml(user.userId)}">
            <option value="admin" ${user.role === "admin" ? "selected" : ""}>Admin</option>
            <option value="user" ${user.role !== "admin" ? "selected" : ""}>CRM staff</option>
          </select>
        </td>
        <td>${user.active ? "Active" : "Disabled"}</td>
        <td class="user-actions">
          <button type="button" class="btn ghost small" data-reset-user="${user.id}">Reset password</button>
          ${
            locked
              ? ""
              : `<button type="button" class="btn ghost small" data-toggle-user="${user.id}" data-active="${user.active ? "0" : "1"}">${
                  user.active ? "Disable" : "Enable"
                }</button>
                <button type="button" class="btn ghost small" data-delete-user="${user.id}">Delete</button>`
          }
        </td>
      </tr>`;
    })
    .join("");
}

document.getElementById("create-user-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  await api("/api/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      userId: form.userId.value.trim(),
      password: form.password.value,
      role: form.role.value,
    }),
  });
  form.reset();
  showToast("User created.");
  await loadUsers();
});

document.getElementById("users-body").addEventListener("click", async (event) => {
  const reset = event.target.closest("[data-reset-user]");
  const toggle = event.target.closest("[data-toggle-user]");
  const remove = event.target.closest("[data-delete-user]");
  if (reset) {
    const password = window.prompt("New password (at least 6 characters)");
    if (!password) return;
    await api(`/api/users/${reset.dataset.resetUser}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    showToast("Password updated.");
  }
  if (toggle) {
    await api(`/api/users/${toggle.dataset.toggleUser}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: toggle.dataset.active === "1" }),
    });
    showToast("User updated.");
    await loadUsers();
  }
  if (remove) {
    if (!window.confirm("Delete this account?")) return;
    await api(`/api/users/${remove.dataset.deleteUser}`, { method: "DELETE" });
    showToast("User deleted.");
    await loadUsers();
  }
});

document.getElementById("users-body").addEventListener("change", async (event) => {
  const select = event.target.closest("[data-role-user]");
  if (!select) return;
  try {
    await api(`/api/users/${select.dataset.roleUser}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: select.value }),
    });
    showToast("Role updated.");
  } catch (error) {
    showToast(error.message);
  }
  await loadUsers();
});

document.getElementById("logout").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" });
  sessionStorage.removeItem("sd_token");
  location.href = "/login.html";
});

document.getElementById("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  await api("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      dealership: form.dealership.value,
      whatsappName: form.whatsappName.value,
      reminderWindowDays: form.reminderWindowDays.value,
      serviceIntervalDays: form.serviceIntervalDays.value,
      publicBaseUrl: form.publicBaseUrl.value,
      insightsToken: form.insightsToken ? form.insightsToken.value.trim() : "",
      fromDate: form.fromDate ? form.fromDate.value : "",
      toDate: form.toDate ? form.toDate.value : "",
    }),
  });
  showToast("Settings saved.");
  await loadDashboard();
});

document.getElementById("new-campaign").addEventListener("click", async () => {
  await api("/api/campaigns", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Service due reminders", audience: "due" }),
  });
  showToast("Campaign draft saved.");
  await loadCrm();
});

document.getElementById("campaign-list").addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-send-campaign]");
  if (!btn) return;
  const result = await api(`/api/campaigns/${btn.dataset.sendCampaign}/send`, { method: "POST" });
  const failed = result.failed ? ` ${result.failed} failed.` : "";
  showToast(
    result.mode === "local"
      ? `Campaign recorded for ${result.sent} customers (local mode).${failed}`
      : `Campaign sent to ${result.sent} customers.${failed}`
  );
  await loadCrm();
});

document.querySelectorAll("[data-thread-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.threadFilter = btn.dataset.threadFilter;
    document.querySelectorAll("[data-thread-filter]").forEach((chip) => chip.classList.toggle("active", chip === btn));
    renderThreads();
  });
});

document.getElementById("thread-search").addEventListener("input", (event) => {
  state.threadQuery = event.target.value;
  renderThreads();
});

document.getElementById("threads").addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-thread]");
  if (!btn) return;
  await loadThread(btn.dataset.thread);
  await loadThreads();
});

document.getElementById("insert-booking").addEventListener("click", () => {
  state.includeBooking = true;
  showToast("Next reply will include a Booking button.");
});

document.getElementById("simulate-inbound").addEventListener("click", async () => {
  if (!state.activeThreadId) return;
  await api("/api/dev/inbound", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ customerId: state.activeThreadId, text: "Can I come Saturday morning?" }),
  });
  await loadThread(state.activeThreadId);
  await loadThreads();
});

document.getElementById("composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.activeThreadId) return;
  const input = document.getElementById("reply");
  const text = input.value.trim();
  if (!text) return;
  await api(`/api/threads/${state.activeThreadId}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, includeBooking: state.includeBooking }),
  });
  state.includeBooking = false;
  input.value = "";
  showToast(state.whatsappMode === "local" ? "Reply recorded in local WhatsApp mode." : "Reply sent.");
  await loadThread(state.activeThreadId);
  await loadThreads();
});

document.getElementById("sync-templates").addEventListener("click", async () => {
  try {
    const data = await loadApprovedTemplates({ sync: true });
    showToast(`${(data.templates || []).length} approved Botspace templates synced.`);
  } catch (error) {
    showToast(error.message);
    try {
      renderApprovedTemplates(await api("/api/templates"));
    } catch {
      // The sync error toast is already visible.
    }
  }
});

document.getElementById("booking-btn").addEventListener("click", () => {
  const href = document.getElementById("open-booking").href;
  if (href) window.open(href, "_blank", "noreferrer");
});

document.getElementById("send-preview").addEventListener("click", async () => {
  if (!state.previewCustomerId) return;
  try {
    const result = await api(`/api/customers/${state.previewCustomerId}/remind`, { method: "POST" });
    showToast(remindToast(result));
  } catch (error) {
    showToast(error.message || "Reminder was not sent.");
  }
});

window.addEventListener("hashchange", renderScreen);

api("/api/me")
  .then(async (data) => {
    state.user = data.user;
    applyRoleChrome();
    if (isAdmin()) await loadDashboard();
    else await loadCrm();
    if (!location.hash) location.hash = `#${homeScreen()}`;
    renderScreen();
  })
  .catch((error) => {
    if (error.message !== "Login required") showToast(error.message);
  });
