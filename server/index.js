import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  authenticateLogin,
  clearSessionCookie,
  currentUser,
  ensureBootstrapAdmin,
  findUserById,
  findUserByLogin,
  hashPassword,
  publicUser,
  sessionCookie,
  signJwt,
} from "./auth.js";
import { addDaysIso, diffDays, parseDate, toIso, todayIso, vehiclesFromCsv } from "./csv.js";
import { assignOrphanRows, db, getSetting, getUserSettings, nowIso, setSetting, setUserSetting } from "./db.js";
import { looksLikeXlsx, sampleXlsxBuffer, vehiclesFromXlsx } from "./excel.js";
import {
  fetchInsightsVehicles,
  insightsStatus,
  saveDateRange,
  saveInsightsToken,
  validateDateRange,
} from "./insights.js";
import {
  createUploadKey,
  listUploadKeys,
  revokeUploadKey,
  uploadKeyFromRequest,
  userFromUploadKey,
} from "./upload-keys.js";
import {
  afterCustomerBooked,
  activeBookingFor,
  closeNoShow,
  createTeamNumber,
  deleteTeamNumber,
  getStaffPage,
  bookingConfirmationSent,
  isActiveBooking,
  latestBookingFor,
  listTeamNumbers,
  markStaffArrival,
  markStaffContact,
  noShowBookingFor,
  processStaffAlerts,
  setTestNow,
  updateTeamNumber,
} from "./staff-alerts.js";
import {
  BOOKING_CONFIRMATION_BODY,
  BOOKING_CONFIRMATION_TEMPLATE,
  BOOKING_TWO_HOUR_BODY,
  BOOKING_TWO_HOUR_TEMPLATE,
  confirmationTemplateVariables,
  dueTemplateName,
  dueTemplateVariables,
  fillTemplate,
  firstName,
  manualDueTemplateName,
  reminderClock,
  reminderSkipMessage,
  twoHourReminderAt,
  twoHourTemplateVariables,
  vehicleLabel,
} from "./templates.js";
import { listBotspaceApprovedTemplates, parseDeliveryUpdates, parseInbound, sendWhatsApp, verifyWebhook, whatsappStatus } from "./whatsapp.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const publicDir = join(root, "public");
const samplePath = join(root, "sample/insights-service-export.csv");
const port = Number(process.env.PORT || 3000);

const APP_TEMPLATE_NAMES = [
  "service_due_7_day",
  "service_due_3_days",
  "service_due_1_day",
  "service_due_today",
  BOOKING_CONFIRMATION_TEMPLATE,
  "service_booking_2_hour",
  "staff_booking_alert",
  "staff_booking_today",
  "staff_booking_showup",
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": typeof body === "string" || Buffer.isBuffer(body) ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    ...headers,
  });
  res.end(payload);
}

function readBodyBuffer(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 8_000_000) {
        reject(new Error("Request too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readBody(req) {
  return (await readBodyBuffer(req)).toString("utf8");
}

function parseJson(text) {
  if (!text) return {};
  return JSON.parse(text);
}

function upsertVehicles(ownerId, vehicles, source) {
  const stmt = db.prepare(`
    INSERT INTO customers (
      owner_id, chassis, registration, name, mobile, model, warranty_end, last_service, extended_end, next_service, source, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_id, chassis) DO UPDATE SET
      registration = excluded.registration,
      name = excluded.name,
      mobile = excluded.mobile,
      model = excluded.model,
      warranty_end = excluded.warranty_end,
      last_service = excluded.last_service,
      extended_end = excluded.extended_end,
      next_service = excluded.next_service,
      source = excluded.source,
      updated_at = excluded.updated_at
  `);
  const stamp = nowIso();
  vehicles.forEach((vehicle) => {
    stmt.run(
      ownerId,
      vehicle.chassis,
      vehicle.registration || "",
      vehicle.name || vehicle.customer || "Unknown customer",
      vehicle.mobile || "",
      vehicle.model || "",
      vehicle.warrantyEnd || "",
      vehicle.lastService || "",
      vehicle.extendedEnd || "",
      vehicle.nextService || "",
      source,
      stamp
    );
  });
}

const ARRIVAL_STATUSES = ["waiting", "arrived", "not_arrived"];

function bookingFor(customerId) {
  return activeBookingFor(customerId);
}

function publicBooking(booking) {
  if (!booking) return null;
  return {
    id: booking.id,
    date: booking.slot_date,
    time: booking.slot_time,
    status: booking.status,
    arrival: booking.arrival || "waiting",
    confirmedAt: booking.confirmed_at || "",
    contactStatus: booking.contact_status || "",
    closed: !isActiveBooking(booking),
    followUpReminderAt: booking.follow_up_reminder_at || "",
    followUpSentAt: booking.follow_up_sent_at || "",
  };
}

function publicNoShow(booking) {
  if (!booking) return null;
  return {
    ...publicBooking(booking),
    closed: true,
  };
}

function lastMessage(customerId) {
  return db.prepare("SELECT * FROM messages WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(customerId);
}

function lastSuccessfulOutbound(customerId) {
  return db
    .prepare(
      `SELECT * FROM messages
       WHERE customer_id = ? AND direction = 'out' AND status NOT IN ('failed', 'skipped')
       ORDER BY id DESC LIMIT 1`
    )
    .get(customerId);
}

function lastTemplateMessage(customerId, templateName) {
  return db
    .prepare("SELECT * FROM messages WHERE customer_id = ? AND template_name = ? ORDER BY id DESC LIMIT 1")
    .get(customerId, templateName);
}

function lastSuccessfulTemplateMessageForBooking(customerId, templateName, booking) {
  if (!booking) return null;
  return db
    .prepare(
      `SELECT * FROM messages
       WHERE customer_id = ?
         AND template_name = ?
         AND direction = 'out'
         AND status IN ('recorded', 'sent')
         AND created_at >= ?
       ORDER BY id DESC LIMIT 1`
    )
    .get(customerId, templateName, booking.created_at);
}

function bookingAlreadyReceivedConfirmation(customer, booking) {
  if (!booking) return false;
  if (bookingConfirmationSent(booking)) return true;
  return Boolean(lastSuccessfulTemplateMessageForBooking(customer.id, BOOKING_CONFIRMATION_TEMPLATE, booking));
}

function lastDueReminderSend(customerId) {
  return db
    .prepare("SELECT * FROM due_reminder_sends WHERE customer_id = ? ORDER BY sent_at DESC LIMIT 1")
    .get(customerId);
}

function followUpFields(customer, dueDate, booking, noShow) {
  const lastDue = lastDueReminderSend(customer.id);
  const slot = booking || noShow;
  const confirmation = slot ? lastSuccessfulTemplateMessageForBooking(customer.id, BOOKING_CONFIRMATION_TEMPLATE, slot) : null;
  const confirmationSent = Boolean(slot && (bookingConfirmationSent(slot) || confirmation));
  const twoHourMessage = slot ? lastTemplateMessage(customer.id, BOOKING_TWO_HOUR_TEMPLATE) : null;
  const daysUntilDue = dueDate ? diffDays(todayIso(), dueDate) : null;
  const followUpRestarted = Boolean(noShow) && !booking;
  return {
    customerFollowUp: booking ? "stopped" : followUpRestarted ? "restarted" : "on",
    followUpStopped: Boolean(booking),
    followUpRestarted,
    nextDueTemplate: booking ? "" : manualDueTemplateName(daysUntilDue) || dueTemplateName(daysUntilDue),
    lastDueTemplate: lastDue ? lastDue.template_name : "",
    lastDueSentAt: lastDue ? lastDue.sent_at : "",
    bookingConfirmation: slot
      ? {
          sent: confirmationSent,
          status: confirmation ? confirmation.status : slot.confirmation_status || "",
          sentAt: confirmation ? confirmation.created_at : slot.confirmation_sent_at || "",
          templateName: BOOKING_CONFIRMATION_TEMPLATE,
        }
      : null,
    twoHourReminder: slot
      ? {
          scheduledAt: slot.follow_up_reminder_at || "",
          sentAt: slot.follow_up_sent_at || "",
          sent: Boolean(slot.follow_up_sent_at),
          cancelled: followUpRestarted && !slot.follow_up_sent_at,
          templateName: BOOKING_TWO_HOUR_TEMPLATE,
          status: twoHourMessage
            ? twoHourMessage.status
            : slot.follow_up_sent_at
              ? "recorded"
              : followUpRestarted
                ? "cancelled"
                : "scheduled",
        }
      : null,
  };
}

function dueDateFor(customer, intervalDays) {
  if (customer.next_service) return customer.next_service;
  if (customer.last_service) return addDaysIso(customer.last_service, intervalDays);
  return "";
}

function decorateCustomer(customer) {
  const settings = getUserSettings(customer.owner_id);
  const windowDays = Number(settings.reminderWindowDays || 30);
  const intervalDays = Number(settings.serviceIntervalDays || 180);
  const today = todayIso();
  const dueDate = dueDateFor(customer, intervalDays);
  const delta = dueDate ? diffDays(today, dueDate) : null;
  const booking = bookingFor(customer.id);
  const noShow = booking ? null : noShowBookingFor(customer.id);
  const latest = lastMessage(customer.id);
  const last = latest && latest.status === "failed" ? lastSuccessfulOutbound(customer.id) : latest;
  let status = "later";
  if (booking && booking.status === "confirmed") status = "confirmed";
  else if (booking) status = "booked";
  else if (delta != null && delta < 0) status = "overdue";
  else if (delta != null && delta <= windowDays) status = "due";

  return {
    id: customer.id,
    chassis: customer.chassis,
    registration: customer.registration,
    name: customer.name,
    mobile: customer.mobile,
    model: customer.model,
    lastService: customer.last_service,
    nextService: customer.next_service,
    dueDate,
    status,
    booking: publicBooking(booking),
    noShow: publicNoShow(noShow),
    lastReminder: last
      ? `${last.direction === "out" ? "WhatsApp" : "Reply"} · ${last.created_at.slice(0, 10)}`
      : "Not sent",
    source: customer.source,
    ...followUpFields(customer, dueDate, booking, noShow),
  };
}

function staffAlertSends(ownerId) {
  return db
    .prepare(
      `SELECT a.id, a.booking_id, a.customer_id, a.mobile, a.kind, a.template_name, a.status, a.error, a.created_at,
              c.name, t.name AS team_name
       FROM staff_alert_log a
       JOIN customers c ON c.id = a.customer_id
       LEFT JOIN team_numbers t ON t.id = a.team_number_id
       WHERE c.owner_id = ?
       ORDER BY a.id DESC
       LIMIT 24`
    )
    .all(ownerId)
    .map((row) => ({
      id: row.id,
      bookingId: row.booking_id,
      customerId: row.customer_id,
      name: row.name,
      teamName: row.team_name || "",
      mobile: row.mobile,
      kind: row.kind,
      templateName: row.template_name,
      status: row.status,
      error: row.error || "",
      createdAt: row.created_at,
    }));
}

function reminderSends(ownerId) {
  return db
    .prepare(
      `SELECT m.id, m.customer_id, m.template_name, m.status, m.created_at, c.name, c.mobile
       FROM messages m
       JOIN customers c ON c.id = m.customer_id
       WHERE c.owner_id = ? AND m.direction = 'out' AND m.template_name IS NOT NULL AND m.template_name != ''
       ORDER BY m.id DESC
       LIMIT 24`
    )
    .all(ownerId)
    .map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      name: row.name,
      mobile: row.mobile,
      templateName: row.template_name,
      status: row.status,
      createdAt: row.created_at,
    }));
}

function workshopOwnerId(user) {
  if (user.role === "admin") return user.id;
  const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1").get();
  return admin ? admin.id : user.id;
}

function dataOwnerId(user) {
  return workshopOwnerId(user);
}

function ownedCustomer(user, customerId) {
  return db.prepare("SELECT * FROM customers WHERE id = ? AND owner_id = ?").get(Number(customerId), dataOwnerId(user));
}

function listDue(ownerId, filter = "all") {
  const rows = db.prepare("SELECT * FROM customers WHERE owner_id = ? ORDER BY name").all(ownerId).map(decorateCustomer);
  const visible = rows.filter((row) => row.status !== "later" || row.noShow || filter === "all-vehicles");
  if (filter === "all") {
    return visible.filter((row) => ["due", "overdue", "booked", "confirmed"].includes(row.status) || row.noShow);
  }
  if (filter === "booked") return visible.filter((row) => row.booking || row.noShow);
  return visible.filter((row) => row.status === filter);
}

function ensureToken(customerId) {
  const existing = db
    .prepare("SELECT token FROM booking_tokens WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(customerId);
  if (existing) return existing.token;
  const token = randomBytes(12).toString("hex");
  db.prepare("INSERT INTO booking_tokens (token, customer_id, created_at) VALUES (?, ?, ?)").run(
    token,
    customerId,
    nowIso()
  );
  return token;
}

function bookingUrl(customer, token) {
  const settings = getUserSettings(customer.owner_id);
  const base = (settings.publicBaseUrl || process.env.PUBLIC_BASE_URL || `http://127.0.0.1:${port}`).replace(/\/$/, "");
  return `${base}/book/${token}`;
}

function reminderText(customer, token) {
  const due = decorateCustomer(customer).dueDate || "soon";
  const url = bookingUrl(customer, token);
  const dealership = getUserSettings(customer.owner_id).dealership || "Akar Tata, Jaipur, Rajasthan";
  return `Hello ${firstName(customer.name)}, your ${vehicleLabel(customer)} is due for service on ${due}. Book a slot: ${url}. ${dealership}`;
}

function recordMessage({ customerId, direction, body, bookingToken, campaignId, waId, status, templateName }) {
  const result = db
    .prepare(
      `INSERT INTO messages (customer_id, direction, body, booking_token, campaign_id, wa_id, status, created_at, template_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      customerId,
      direction,
      body,
      bookingToken || null,
      campaignId || null,
      waId || "",
      status,
      nowIso(),
      templateName || null
    );
  return Number(result.lastInsertRowid);
}

function dueReminderAlreadySent(customerId, dueDate, templateName) {
  return Boolean(
    db
      .prepare("SELECT 1 FROM due_reminder_sends WHERE customer_id = ? AND due_date = ? AND template_name = ?")
      .get(customerId, dueDate, templateName)
  );
}

function markDueReminderSent(customerId, dueDate, templateName) {
  db.prepare(
    `INSERT INTO due_reminder_sends (customer_id, due_date, template_name, sent_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(customer_id, due_date, template_name) DO UPDATE SET sent_at = excluded.sent_at`
  ).run(customerId, dueDate, templateName, nowIso());
}

function reminderPlan(customer, { manual = false } = {}) {
  const decorated = decorateCustomer(customer);
  const booking = bookingFor(customer.id);
  if (booking) {
    return { skip: true, reason: "booked", templateName: "", dueDate: decorated.dueDate, daysUntilDue: null };
  }
  if (!customer.mobile) {
    return { skip: true, reason: "no-mobile", templateName: "", dueDate: decorated.dueDate, daysUntilDue: null };
  }
  const dueDate = decorated.dueDate;
  const daysUntilDue = dueDate ? diffDays(todayIso(), dueDate) : null;
  const templateName = manual ? manualDueTemplateName(daysUntilDue) : dueTemplateName(daysUntilDue);
  if (!templateName) {
    return { skip: true, reason: "no-matching-step", templateName: "", dueDate, daysUntilDue };
  }
  return { skip: false, reason: "", templateName, dueDate, daysUntilDue };
}

async function sendReminder(customer, campaignId = null, { once = false, manual = false } = {}) {
  const plan = reminderPlan(customer, { manual });
  if (plan.skip) {
    return {
      ok: false,
      skipped: true,
      reason: plan.reason,
      templateName: "",
      status: "skipped",
      mode: whatsappStatus().mode,
      error: reminderSkipMessage(plan.reason, plan.daysUntilDue),
    };
  }
  if (once && dueReminderAlreadySent(customer.id, plan.dueDate, plan.templateName)) {
    return {
      ok: false,
      skipped: true,
      reason: "already-sent",
      templateName: plan.templateName,
      status: "skipped",
      mode: whatsappStatus().mode,
      error: reminderSkipMessage("already-sent", plan.daysUntilDue),
    };
  }
  const token = ensureToken(customer.id);
  const url = bookingUrl(customer, token);
  const variables = dueTemplateVariables({ customer, dueDate: plan.dueDate, bookingUrl: url });
  const body = reminderText(customer, token);
  const result = await sendWhatsApp({
    mobile: customer.mobile,
    body,
    bookingUrl: url,
    useTemplate: true,
    templateName: plan.templateName,
    templateVariables: variables,
  });
  recordMessage({
    customerId: customer.id,
    direction: "out",
    body,
    bookingToken: token,
    campaignId,
    waId: result.waId,
    status: result.status,
    templateName: plan.templateName,
  });
  if (result.ok) markDueReminderSent(customer.id, plan.dueDate, plan.templateName);
  return { ...result, templateName: plan.templateName, skipped: false };
}

async function restartCustomerFollowUp(customer) {
  const decorated = decorateCustomer(customer);
  const dueDate = decorated.dueDate;
  const daysUntilDue = dueDate ? diffDays(todayIso(), dueDate) : null;
  let templateName = dueTemplateName(daysUntilDue);
  if (!templateName && dueDate && daysUntilDue != null && daysUntilDue <= 0) {
    templateName = "service_due_today";
  }
  const token = ensureToken(customer.id);
  const url = bookingUrl(customer, token);
  if (templateName) {
    if (dueReminderAlreadySent(customer.id, dueDate, templateName)) {
      return { ok: true, skipped: true, reason: "already-sent", templateName };
    }
    const variables = dueTemplateVariables({ customer, dueDate, bookingUrl: url });
    const body = reminderText(customer, token);
    const result = await sendWhatsApp({
      mobile: customer.mobile,
      body,
      bookingUrl: url,
      useTemplate: true,
      templateName,
      templateVariables: variables,
    });
    recordMessage({
      customerId: customer.id,
      direction: "out",
      body,
      bookingToken: token,
      waId: result.waId,
      status: result.status,
      templateName,
    });
    if (result.ok) markDueReminderSent(customer.id, dueDate, templateName);
    return { ...result, templateName, skipped: false };
  }
  const body = reminderText(customer, token);
  const result = await sendWhatsApp({
    mobile: customer.mobile,
    body,
    bookingUrl: url,
  });
  recordMessage({
    customerId: customer.id,
    direction: "out",
    body,
    bookingToken: token,
    waId: result.waId,
    status: result.status,
  });
  return { ...result, templateName: "", skipped: false };
}

async function sendBookingConfirmation(customer, booking) {
  const latest = db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id) || booking;
  if (bookingAlreadyReceivedConfirmation(customer, latest)) {
    return {
      ok: true,
      alreadySent: true,
      skipped: true,
      mode: whatsappStatus().mode,
      status: latest.confirmation_status || "already_sent",
      templateName: BOOKING_CONFIRMATION_TEMPLATE,
    };
  }
  const variables = confirmationTemplateVariables({
    customer,
    date: latest.slot_date,
    time: latest.slot_time,
  });
  const body = fillTemplate(BOOKING_CONFIRMATION_BODY, variables);
  const result = await sendWhatsApp({
    mobile: customer.mobile,
    body,
    useTemplate: true,
    templateName: BOOKING_CONFIRMATION_TEMPLATE,
    templateVariables: variables,
  });
  recordMessage({
    customerId: customer.id,
    direction: "out",
    body,
    waId: result.waId,
    status: result.status,
    templateName: BOOKING_CONFIRMATION_TEMPLATE,
  });
  if (result.ok) {
    db.prepare("UPDATE bookings SET confirmation_sent_at = ?, confirmation_status = ? WHERE id = ?").run(
      nowIso(),
      result.status,
      latest.id
    );
  } else {
    db.prepare("UPDATE bookings SET confirmation_status = ? WHERE id = ?").run(result.status, latest.id);
  }
  return { ...result, alreadySent: false, skipped: false, templateName: BOOKING_CONFIRMATION_TEMPLATE };
}

function staffBookingByContactToken(token) {
  return db.prepare("SELECT * FROM bookings WHERE contact_token = ?").get(String(token || ""));
}

async function sendStaffContactConfirmation(token) {
  const booking = staffBookingByContactToken(token);
  if (!booking) return { error: "This staff link is not valid", status: 404 };
  const page = getStaffPage("contact", token);
  if (!isActiveBooking(booking) || booking.arrival === "arrived" || booking.arrival === "not_arrived") {
    return { error: "This booking is closed", status: 409, page };
  }
  if (bookingAlreadyReceivedConfirmation(db.prepare("SELECT * FROM customers WHERE id = ?").get(booking.customer_id), booking)) {
    return { ok: true, alreadySent: true, page };
  }
  if (booking.contact_status !== "contacted") {
    return { error: "Mark Contacted before sending the confirmation WhatsApp.", status: 409, page };
  }
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(booking.customer_id);
  const confirmation = await sendBookingConfirmation(customer, booking);
  const updatedPage = getStaffPage("contact", token);
  if (!confirmation.ok) {
    return {
      error: confirmation.error || "Could not send the confirmation WhatsApp.",
      status: 502,
      page: updatedPage,
      confirmation,
    };
  }
  return { ok: true, alreadySent: Boolean(confirmation.alreadySent), page: updatedPage, confirmation };
}

function scheduleBookingFollowUp(bookingId, slotDate, slotTime) {
  const reminderAt = twoHourReminderAt(slotDate, slotTime);
  const stamp = reminderAt ? reminderAt.toISOString() : "";
  db.prepare("UPDATE bookings SET follow_up_reminder_at = ?, follow_up_sent_at = NULL WHERE id = ?").run(stamp, bookingId);
  return stamp;
}

async function sendTwoHourReminder(customer, booking) {
  const variables = twoHourTemplateVariables({ customer, time: booking.slot_time });
  const body = fillTemplate(BOOKING_TWO_HOUR_BODY, variables);
  const result = await sendWhatsApp({
    mobile: customer.mobile,
    body,
    useTemplate: true,
    templateName: BOOKING_TWO_HOUR_TEMPLATE,
    templateVariables: variables,
  });
  recordMessage({
    customerId: customer.id,
    direction: "out",
    body,
    waId: result.waId,
    status: result.status,
    templateName: BOOKING_TWO_HOUR_TEMPLATE,
  });
  if (result.ok) {
    db.prepare("UPDATE bookings SET follow_up_sent_at = ? WHERE id = ?").run(nowIso(), booking.id);
  }
  return result;
}

async function processFollowUps(now = reminderClock()) {
  const stamp = now.toISOString();
  const dueBookings = db
    .prepare(
      `SELECT * FROM bookings
       WHERE status IN ('booked', 'confirmed')
         AND (closed_at IS NULL OR closed_at = '')
         AND follow_up_reminder_at IS NOT NULL
         AND follow_up_reminder_at != ''
         AND follow_up_sent_at IS NULL
         AND follow_up_reminder_at <= ?`
    )
    .all(stamp);
  for (const booking of dueBookings) {
    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(booking.customer_id);
    if (!customer || !customer.mobile) continue;
    await sendTwoHourReminder(customer, booking);
  }

  const customers = db.prepare("SELECT * FROM customers WHERE mobile IS NOT NULL AND mobile != ''").all();
  for (const customer of customers) {
    await sendReminder(customer, null, { once: true });
  }
}

function findCustomerByMobile(mobile) {
  const digits = String(mobile || "").replace(/\D/g, "");
  const rows = db.prepare("SELECT * FROM customers").all();
  const matches = rows.filter((row) => {
    const value = String(row.mobile || "").replace(/\D/g, "");
    return value && (digits.endsWith(value) || value.endsWith(digits.slice(-10)));
  });
  if (matches.length <= 1) return matches[0];
  return matches
    .map((row) => ({ row, last: lastMessage(row.id) }))
    .sort((a, b) => String(b.last && b.last.created_at).localeCompare(String(a.last && a.last.created_at)))[0].row;
}

function unreadCount(customerId) {
  const read = db.prepare("SELECT last_read_id FROM thread_reads WHERE customer_id = ?").get(customerId);
  const lastRead = read ? read.last_read_id : 0;
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM messages WHERE customer_id = ? AND direction = 'in' AND id > ?")
    .get(customerId, lastRead);
  return row.n;
}

function threadSummaries(ownerId) {
  const customers = db
    .prepare(
      `SELECT DISTINCT c.* FROM customers c
       JOIN messages m ON m.customer_id = c.id
       WHERE c.owner_id = ?
       ORDER BY c.name`
    )
    .all(ownerId);
  return customers
    .map((customer) => {
      const last = lastMessage(customer.id);
      return {
        id: customer.id,
        name: customer.name,
        mobile: customer.mobile,
        vehicle: `${customer.model || "Vehicle"} · ${customer.registration || customer.chassis}`,
        preview: last ? last.body : "",
        lastDir: last && last.direction === "in" ? "inbound" : "outbound",
        unread: unreadCount(customer.id),
        lastAt: last ? last.created_at : "",
        booking: publicBooking(bookingFor(customer.id)),
      };
    })
    .sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
}

function openSlots() {
  const days = [];
  const today = todayIso();
  for (let i = 1; i <= 10 && days.length < 5; i += 1) {
    const iso = addDaysIso(today, i);
    const date = new Date(`${iso}T00:00:00Z`);
    if (date.getUTCDay() === 0) continue;
    days.push(iso);
  }
  const times = ["09:30", "11:00", "15:30"];
  return { days, times, taken: [] };
}

function bookingStats(rows) {
  return {
    booked: rows.filter((row) => row.booking).length,
    confirmed: rows.filter((row) => row.booking && row.booking.status === "confirmed").length,
    arrived: rows.filter((row) => row.booking && row.booking.arrival === "arrived").length,
    waiting: rows.filter((row) => row.booking && row.booking.arrival === "waiting").length,
    notArrived: rows.filter((row) => row.booking && row.booking.arrival === "not_arrived").length,
  };
}

function dashboardPayload(user, filter) {
  const ownerId = dataOwnerId(user);
  const due = listDue(ownerId, filter === "all" ? "all" : filter);
  const allDue = listDue(ownerId, "all");
  const bookings = listDue(ownerId, "booked");
  const campaigns = db.prepare("SELECT * FROM campaigns WHERE owner_id = ? ORDER BY id DESC").all(ownerId);
  const unread = threadSummaries(ownerId).reduce((sum, thread) => sum + thread.unread, 0);
  const alerts = staffAlertSends(ownerId);
  const teamNumbers = listTeamNumbers();
  const staffAlertsSent = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM staff_alert_log a
       JOIN customers c ON c.id = a.customer_id
       WHERE c.owner_id = ? AND a.status IN ('sent', 'recorded')`
    )
    .get(ownerId).n;
  const staffAlertsFailed = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM staff_alert_log a
       JOIN customers c ON c.id = a.customer_id
       WHERE c.owner_id = ? AND a.status = 'failed'`
    )
    .get(ownerId).n;
  return {
    user: publicUser(user),
    stats: {
      dueSoon: allDue.filter((row) => row.status === "due").length,
      overdue: allDue.filter((row) => row.status === "overdue").length,
      campaignsLive: campaigns.filter((row) => row.status === "sent" || row.status === "live").length,
      followUpStopped: allDue.filter((row) => row.followUpStopped).length,
      followUpRestarted: allDue.filter((row) => row.followUpRestarted).length,
      confirmationsSent: bookings.filter((row) => row.bookingConfirmation && row.bookingConfirmation.sent).length,
      twoHourSent: bookings.filter((row) => row.twoHourReminder && row.twoHourReminder.sent).length,
      twoHourScheduled: bookings.filter((row) => row.twoHourReminder && !row.twoHourReminder.sent && !row.twoHourReminder.cancelled)
        .length,
      contacted: bookings.filter((row) => (row.booking || row.noShow) && (row.booking || row.noShow).contactStatus === "contacted")
        .length,
      noShows: allDue.filter((row) => row.noShow).length,
      staffAlertsSent,
      staffAlertsFailed,
      teamNumbers: teamNumbers.length,
      unread,
      ...bookingStats(allDue),
    },
    customers: due,
    bookings,
    reminderSends: reminderSends(ownerId),
    staffAlertSends: alerts,
    teamNumbers,
    campaigns,
    settings: getUserSettings(ownerId),
    connections: {
      insights: insightsStatus(),
      whatsapp: whatsappStatus(),
    },
  };
}

function crmPayload(user) {
  const ownerId = dataOwnerId(user);
  const bookings = listDue(ownerId, "booked");
  const active = bookings.filter((row) => row.booking);
  const unread = threadSummaries(ownerId).reduce((sum, thread) => sum + thread.unread, 0);
  const customers = db
    .prepare("SELECT * FROM customers WHERE owner_id = ? ORDER BY name")
    .all(ownerId)
    .map(decorateCustomer);
  return {
    user: publicUser(user),
    stats: {
      unread,
      ...bookingStats(active),
      notArrived: bookings.filter((row) => (row.booking && row.booking.arrival === "not_arrived") || row.noShow).length,
    },
    bookings,
    customers,
    dueCustomers: listDue(ownerId, "all"),
    campaigns: db.prepare("SELECT * FROM campaigns WHERE owner_id = ? ORDER BY id DESC").all(ownerId),
    whatsapp: whatsappStatus(),
  };
}

function seedUserIfEmpty(user) {
  if (!user) return;
  const count = db.prepare("SELECT COUNT(*) AS n FROM customers WHERE owner_id = ?").get(user.id).n;
  if (count > 0) return;
  const campaigns = db.prepare("SELECT COUNT(*) AS n FROM campaigns WHERE owner_id = ?").get(user.id).n;
  if (user.role === "admin") {
    const csv = readFileSync(samplePath, "utf8");
    const { vehicles } = vehiclesFromCsv(csv);
    upsertVehicles(user.id, vehicles, "sample");
  }
  if (campaigns === 0) {
    db.prepare("INSERT INTO campaigns (owner_id, name, audience, status, sent_count, created_at) VALUES (?, ?, ?, ?, 0, ?)").run(
      user.id,
      "Service due reminders",
      "due",
      "draft",
      nowIso()
    );
    db.prepare("INSERT INTO campaigns (owner_id, name, audience, status, sent_count, created_at) VALUES (?, ?, ?, ?, 0, ?)").run(
      user.id,
      "Overdue service leak",
      "overdue",
      "draft",
      nowIso()
    );
  }
}

function listUsers() {
  return db.prepare("SELECT * FROM users ORDER BY role DESC, user_id").all().map(publicUser);
}

const ACCOUNT_ROLES = new Set(["admin", "user"]);

function parseAccountRole(value, fallback = "user") {
  if (value == null || value === "") return fallback;
  const role = String(value).trim().toLowerCase();
  return ACCOUNT_ROLES.has(role) ? role : null;
}

function activeAdminCount() {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;
}

function isLastActiveAdmin(target) {
  return Boolean(target && target.role === "admin" && target.active && activeAdminCount() <= 1);
}

function serveStatic(req, res, url) {
  let path = url.pathname;
  if (path === "/") path = "/index.html";
  if (path === "/login") path = "/login.html";
  if (path.startsWith("/book/")) path = "/book.html";
  if (path.startsWith("/staff/")) path = "/staff.html";
  const file = resolve(publicDir, `.${path}`);
  if (!file.startsWith(publicDir) || !existsSync(file)) {
    send(res, 404, "Not found");
    return;
  }
  const body = readFileSync(file);
  send(res, 200, body, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
}

function listStoredTemplates() {
  return db
    .prepare(
      `SELECT name, language, status, category, body, buttons, provider_id AS id, synced_at AS syncedAt
       FROM botspace_templates
       ORDER BY name, language`
    )
    .all();
}

function templateSyncPayload() {
  const templates = listStoredTemplates();
  const approvedNames = new Set(templates.map((row) => row.name));
  return {
    templates,
    expected: APP_TEMPLATE_NAMES.map((name) => ({
      name,
      approved: approvedNames.has(name),
    })),
    syncedAt: getSetting("botspaceTemplateSyncAt"),
    error: getSetting("botspaceTemplateSyncError"),
    whatsapp: whatsappStatus(),
  };
}

async function syncBotspaceTemplates() {
  try {
    const templates = await listBotspaceApprovedTemplates();
    const syncedAt = nowIso();
    db.exec("DELETE FROM botspace_templates");
    const insert = db.prepare(
      `INSERT INTO botspace_templates (name, language, status, category, body, buttons, provider_id, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of templates) {
      insert.run(row.name, row.language || "", row.status, row.category || "", row.body || "", row.buttons || "", row.id || "", syncedAt);
    }
    setSetting("botspaceTemplateSyncAt", syncedAt);
    setSetting("botspaceTemplateSyncError", "");
    return { ok: true, ...templateSyncPayload() };
  } catch (error) {
    setSetting("botspaceTemplateSyncError", error.message);
    return { ok: false, error: error.message, ...templateSyncPayload() };
  }
}

function requireAdmin(user, res) {
  if (user.role === "admin") return true;
  send(res, 403, { error: "Admin access is required" });
  return false;
}

function requireStaff(user, res) {
  if (user) return true;
  send(res, 403, { error: "CRM access is required" });
  return false;
}

async function importUpload(user, req) {
  const buffer = await readBodyBuffer(req);
  const filename = String(req.headers["x-filename"] || "");
  const contentType = String(req.headers["content-type"] || "");
  if (looksLikeXlsx(buffer, filename, contentType)) {
    return { ...(await vehiclesFromXlsx(buffer)), source: "xlsx" };
  }
  return { ...vehiclesFromCsv(buffer.toString("utf8")), source: "csv" };
}

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (req.method === "GET" && pathname === "/api/health") {
    send(res, 200, { ok: true });
    return;
  }

  if (req.method === "POST" && pathname === "/api/login") {
    const body = parseJson(await readBody(req));
    const result = authenticateLogin({
      userId: body.userId,
      password: body.password,
    });
    if (!result) {
      send(res, 401, { error: "Login failed. Check the user id and password." });
      return;
    }
    const token = signJwt(result.user);
    send(res, 200, { token, user: publicUser(result.user), method: result.method }, { "Set-Cookie": sessionCookie(token) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/logout") {
    send(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie() });
    return;
  }

  const connectorUser = (() => {
    const session = currentUser(req);
    if (session && session.role === "admin") return session;
    return userFromUploadKey(uploadKeyFromRequest(req));
  })();

  if (req.method === "GET" && pathname === "/api/connector/status") {
    if (!connectorUser) {
      send(res, 401, { error: "Admin session or a valid upload key is required" });
      return;
    }
    send(res, 200, {
      ok: true,
      userId: connectorUser.user_id,
      role: connectorUser.role,
    });
    return;
  }

  if (req.method === "POST" && pathname === "/api/connector/upload") {
    if (!connectorUser) {
      send(res, 401, { error: "Admin session or a valid upload key is required" });
      return;
    }
    const { vehicles, skipped, source } = await importUpload(connectorUser, req);
    upsertVehicles(connectorUser.id, vehicles, source === "xlsx" ? "connector-xlsx" : "connector-csv");
    send(res, 200, { imported: vehicles.length, skipped, source, ownerId: connectorUser.id });
    return;
  }

  const bookMatch = pathname.match(/^\/api\/book\/([a-f0-9]+)$/);
  if (bookMatch && req.method === "GET") {
    const row = db.prepare("SELECT * FROM booking_tokens WHERE token = ?").get(bookMatch[1]);
    if (!row) {
      send(res, 404, { error: "Booking link is not valid" });
      return;
    }
    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(row.customer_id);
    send(res, 200, {
      customer: decorateCustomer(customer),
      dealership: getUserSettings(customer.owner_id).dealership,
      slots: openSlots(),
      booking: (() => {
        const booking = bookingFor(customer.id);
        return booking
          ? {
              date: booking.slot_date,
              time: booking.slot_time,
              status: booking.status,
              arrival: booking.arrival || "waiting",
              slot_date: booking.slot_date,
              slot_time: booking.slot_time,
            }
          : null;
      })(),
    });
    return;
  }

  if (bookMatch && req.method === "POST") {
    const row = db.prepare("SELECT * FROM booking_tokens WHERE token = ?").get(bookMatch[1]);
    if (!row) {
      send(res, 404, { error: "Booking link is not valid" });
      return;
    }
    const body = parseJson(await readBody(req));
    const date = String(body.date || "");
    const time = String(body.time || "");
    const slots = openSlots();
    if (!slots.days.includes(date) || !slots.times.includes(time)) {
      send(res, 400, { error: "Choose an available day and time" });
      return;
    }
    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(row.customer_id);
    const existing = bookingFor(customer.id);
    if (existing) {
      send(res, 409, { error: `Already booked for ${existing.slot_date} at ${existing.slot_time}` });
      return;
    }
    const inserted = db
      .prepare(
        "INSERT INTO bookings (customer_id, slot_date, slot_time, status, arrival, created_at) VALUES (?, ?, ?, 'booked', 'waiting', ?)"
      )
      .run(customer.id, date, time, nowIso());
    const bookingId = Number(inserted.lastInsertRowid);
    const followUpReminderAt = scheduleBookingFollowUp(bookingId, date, time);
    recordMessage({
      customerId: customer.id,
      direction: "in",
      body: `Please book ${date} at ${time} for ${customer.registration || customer.chassis}.`,
      bookingToken: bookMatch[1],
      status: "received",
    });
    try {
      await afterCustomerBooked(bookingId);
    } catch (error) {
      console.error(error && error.message ? error.message : error);
    }
    send(res, 200, {
      ok: true,
      date,
      time,
      status: "booked",
      arrival: "waiting",
      confirmation: {
        sent: false,
        templateName: BOOKING_CONFIRMATION_TEMPLATE,
      },
      followUpReminderAt,
    });
    return;
  }

  const staffContactApi = pathname.match(/^\/api\/staff\/contact\/([a-f0-9]+)$/);
  if (staffContactApi && req.method === "GET") {
    const page = getStaffPage("contact", staffContactApi[1]);
    if (!page) {
      send(res, 404, { error: "This staff link is not valid" });
      return;
    }
    send(res, 200, page);
    return;
  }

  if (staffContactApi && req.method === "POST") {
    const body = parseJson(await readBody(req));
    const result = markStaffContact(staffContactApi[1], body.mark);
    if (result.error) {
      send(res, result.status || 400, { error: result.error, page: result.page });
      return;
    }
    send(res, 200, result.page);
    return;
  }

  const staffConfirmationApi = pathname.match(/^\/api\/staff\/contact\/([a-f0-9]+)\/confirmation$/);
  if (staffConfirmationApi && req.method === "POST") {
    const result = await sendStaffContactConfirmation(staffConfirmationApi[1]);
    if (result.error) {
      send(res, result.status || 400, { error: result.error, page: result.page, confirmation: result.confirmation });
      return;
    }
    send(res, 200, result.page);
    return;
  }

  const staffArrivalApi = pathname.match(/^\/api\/staff\/arrival\/([a-f0-9]+)$/);
  if (staffArrivalApi && req.method === "GET") {
    const page = getStaffPage("arrival", staffArrivalApi[1]);
    if (!page) {
      send(res, 404, { error: "This staff link is not valid" });
      return;
    }
    send(res, 200, page);
    return;
  }

  if (staffArrivalApi && req.method === "POST") {
    const body = parseJson(await readBody(req));
    const result = markStaffArrival(staffArrivalApi[1], body.arrival);
    if (result.error) {
      send(res, result.status || 400, { error: result.error, page: result.page });
      return;
    }
    if (result.restartFollowUp) {
      const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(result.customerId);
      if (customer) await restartCustomerFollowUp(customer);
    }
    send(res, 200, result.page);
    return;
  }

  if (process.env.ALLOW_TEST_CLOCK === "1") {
    if (req.method === "POST" && pathname === "/api/dev/clock") {
      const body = parseJson(await readBody(req));
      try {
        send(res, 200, { now: setTestNow(body.now) });
      } catch (error) {
        send(res, 400, { error: error.message || "Clock time is not valid" });
      }
      return;
    }
    if (req.method === "POST" && pathname === "/api/dev/staff-alerts") {
      send(res, 200, await processStaffAlerts());
      return;
    }
  }

  const user = currentUser(req);
  if (!user) {
    send(res, 401, { error: "Login required" });
    return;
  }

  if (req.method === "GET" && pathname === "/api/me") {
    send(res, 200, { user: publicUser(user) });
    return;
  }

  if (req.method === "GET" && pathname === "/api/dashboard") {
    if (!requireAdmin(user, res)) return;
    send(res, 200, dashboardPayload(user, url.searchParams.get("filter") || "all"));
    return;
  }

  if (req.method === "GET" && pathname === "/api/templates") {
    if (!requireAdmin(user, res)) return;
    send(res, 200, templateSyncPayload());
    return;
  }

  if (req.method === "POST" && pathname === "/api/templates/sync") {
    if (!requireAdmin(user, res)) return;
    const result = await syncBotspaceTemplates();
    send(res, result.ok ? 200 : 502, result);
    return;
  }

  if (req.method === "GET" && pathname === "/api/crm") {
    if (!requireStaff(user, res)) return;
    send(res, 200, crmPayload(user));
    return;
  }

  if (req.method === "GET" && pathname === "/api/users") {
    if (!requireAdmin(user, res)) return;
    send(res, 200, { users: listUsers() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/users") {
    if (!requireAdmin(user, res)) return;
    const body = parseJson(await readBody(req));
    const userId = String(body.userId || "").trim();
    const password = String(body.password || "");
    const role = parseAccountRole(body.role, "user");
    if (!userId || password.length < 6) {
      send(res, 400, { error: "User id and a password of at least 6 characters are required" });
      return;
    }
    if (!role) {
      send(res, 400, { error: "Role must be admin or CRM staff" });
      return;
    }
    if (findUserByLogin(userId)) {
      send(res, 409, { error: "That user id already exists" });
      return;
    }
    db.prepare(
      "INSERT INTO users (user_id, password_hash, role, active, created_at) VALUES (?, ?, ?, 1, ?)"
    ).run(userId, hashPassword(password), role, nowIso());
    const created = findUserByLogin(userId);
    seedUserIfEmpty(created);
    send(res, 200, { user: publicUser(created) });
    return;
  }

  const userMatch = pathname.match(/^\/api\/users\/(\d+)$/);
  if (userMatch && req.method === "PATCH") {
    if (!requireAdmin(user, res)) return;
    const target = findUserById(userMatch[1]);
    if (!target) {
      send(res, 404, { error: "User not found" });
      return;
    }
    const body = parseJson(await readBody(req));
    if (body.password) {
      if (String(body.password).length < 6) {
        send(res, 400, { error: "Password must be at least 6 characters" });
        return;
      }
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(body.password), target.id);
    }
    if (body.role != null && body.role !== "") {
      const nextRole = parseAccountRole(body.role, null);
      if (!nextRole) {
        send(res, 400, { error: "Role must be admin or CRM staff" });
        return;
      }
      if (nextRole !== target.role && isLastActiveAdmin(target) && nextRole !== "admin") {
        send(res, 400, { error: "The last admin cannot be demoted" });
        return;
      }
      db.prepare("UPDATE users SET role = ? WHERE id = ?").run(nextRole, target.id);
      if (nextRole === "admin") seedUserIfEmpty(findUserById(target.id));
    }
    if (body.active != null) {
      if (!body.active && isLastActiveAdmin(findUserById(target.id))) {
        send(res, 400, { error: "The last admin cannot be disabled" });
        return;
      }
      db.prepare("UPDATE users SET active = ? WHERE id = ?").run(body.active ? 1 : 0, target.id);
    }
    send(res, 200, { user: publicUser(findUserById(target.id)) });
    return;
  }

  if (userMatch && req.method === "DELETE") {
    if (!requireAdmin(user, res)) return;
    const target = findUserById(userMatch[1]);
    if (!target) {
      send(res, 404, { error: "User not found" });
      return;
    }
    if (isLastActiveAdmin(target)) {
      send(res, 400, { error: "The last admin cannot be deleted" });
      return;
    }
    db.prepare("DELETE FROM users WHERE id = ?").run(target.id);
    send(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/team-numbers") {
    if (!requireAdmin(user, res)) return;
    send(res, 200, { numbers: listTeamNumbers() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/team-numbers") {
    if (!requireAdmin(user, res)) return;
    const body = parseJson(await readBody(req));
    const result = createTeamNumber(body);
    if (result.error) {
      send(res, result.status || 400, { error: result.error });
      return;
    }
    send(res, 200, result);
    return;
  }

  const teamNumberMatch = pathname.match(/^\/api\/team-numbers\/(\d+)$/);
  if (teamNumberMatch && req.method === "PATCH") {
    if (!requireAdmin(user, res)) return;
    const body = parseJson(await readBody(req));
    const result = updateTeamNumber(teamNumberMatch[1], body);
    if (result.error) {
      send(res, result.status || 400, { error: result.error });
      return;
    }
    send(res, 200, result);
    return;
  }

  if (teamNumberMatch && req.method === "DELETE") {
    if (!requireAdmin(user, res)) return;
    const result = deleteTeamNumber(teamNumberMatch[1]);
    if (result.error) {
      send(res, result.status || 400, { error: result.error });
      return;
    }
    send(res, 200, result);
    return;
  }

  if (req.method === "GET" && pathname === "/api/upload-keys") {
    if (!requireAdmin(user, res)) return;
    send(res, 200, { keys: listUploadKeys(user.id) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/upload-keys") {
    if (!requireAdmin(user, res)) return;
    const body = parseJson(await readBody(req));
    const created = createUploadKey(user.id, body.label);
    send(res, 200, { key: created });
    return;
  }

  const revokeKey = pathname.match(/^\/api\/upload-keys\/(\d+)\/revoke$/);
  if (req.method === "POST" && revokeKey) {
    if (!requireAdmin(user, res)) return;
    const revoked = revokeUploadKey(user.id, revokeKey[1]);
    if (!revoked) {
      send(res, 404, { error: "Upload key not found" });
      return;
    }
    send(res, 200, { key: revoked });
    return;
  }

  if (req.method === "POST" && pathname === "/api/import/sample") {
    if (!requireAdmin(user, res)) return;
    const csv = readFileSync(samplePath, "utf8");
    const { vehicles, skipped } = vehiclesFromCsv(csv);
    upsertVehicles(user.id, vehicles, "sample");
    send(res, 200, { imported: vehicles.length, skipped, source: "sample" });
    return;
  }

  if (req.method === "GET" && pathname === "/api/import/sample.xlsx") {
    send(res, 200, sampleXlsxBuffer(), {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="insights-sample.xlsx"',
    });
    return;
  }

  if (req.method === "POST" && (pathname === "/api/import/csv" || pathname === "/api/import/file")) {
    const { vehicles, skipped, source } = await importUpload(user, req);
    upsertVehicles(dataOwnerId(user), vehicles, source);
    send(res, 200, { imported: vehicles.length, skipped, source });
    return;
  }

  if (req.method === "POST" && pathname === "/api/customers") {
    const body = parseJson(await readBody(req));
    const name = String(body.name || "").trim();
    const mobile = String(body.mobile || "").replace(/\D/g, "");
    const model = String(body.model || body.vehicle || "").trim();
    const registration = String(body.registration || "").trim().toUpperCase();
    const chassis = String(body.chassis || registration || "").trim().toUpperCase();
    const dueRaw = String(body.nextService || body.dueDate || "").trim();
    const dueDate = parseDate(dueRaw);
    const lastServiceRaw = String(body.lastService || "").trim();
    const lastService = lastServiceRaw ? parseDate(lastServiceRaw) : null;
    if (!name) {
      send(res, 400, { error: "Customer name is required" });
      return;
    }
    if (mobile.length < 10) {
      send(res, 400, { error: "A 10-digit mobile number is required for reminders" });
      return;
    }
    if (!model) {
      send(res, 400, { error: "Vehicle model is required" });
      return;
    }
    if (!chassis) {
      send(res, 400, { error: "Chassis or registration is required" });
      return;
    }
    if (!dueDate) {
      send(res, 400, { error: "A valid service due date is required" });
      return;
    }
    if (lastServiceRaw && !lastService) {
      send(res, 400, { error: "Last service date is not valid" });
      return;
    }
    upsertVehicles(
      dataOwnerId(user),
      [
        {
          chassis,
          registration,
          name,
          mobile: mobile.length === 12 && mobile.startsWith("91") ? mobile.slice(2) : mobile.slice(-10),
          model,
          lastService: lastService ? toIso(lastService) : "",
          nextService: toIso(dueDate),
        },
      ],
      "manual"
    );
    const customer = db
      .prepare("SELECT * FROM customers WHERE owner_id = ? AND chassis = ?")
      .get(dataOwnerId(user), chassis);
    send(res, 200, { ok: true, customer: decorateCustomer(customer) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/insights/sync") {
    if (!requireAdmin(user, res)) return;
    const body = parseJson(await readBody(req));
    if (user.role === "admin" && (body.fromDate || body.toDate)) {
      const range = validateDateRange(body.fromDate, body.toDate);
      if (!range.ok) {
        send(res, 400, { error: range.error });
        return;
      }
      saveDateRange(range.fromDate, range.toDate);
    }
    const saved = insightsStatus();
    const result = await fetchInsightsVehicles({
      fromDate: body.fromDate || saved.fromDate,
      toDate: body.toDate || saved.toDate,
    });
    if (result.ok) {
      if (result.vehicles.length) upsertVehicles(user.id, result.vehicles, "insights");
      send(res, 200, {
        imported: result.vehicles.length,
        skipped: result.skipped || 0,
        source: "insights",
        fallback: false,
        connections: result.status,
        message: result.status.detail,
      });
      return;
    }
    send(res, 200, {
      imported: 0,
      source: "fallback",
      fallback: true,
      connections: result.status,
      message: result.message || result.status.detail,
    });
    return;
  }

  if (req.method === "PATCH" && pathname === "/api/settings") {
    if (!requireAdmin(user, res)) return;
    const body = parseJson(await readBody(req));
    ["dealership", "whatsappName", "reminderWindowDays", "serviceIntervalDays", "publicBaseUrl"].forEach((key) => {
      if (body[key] != null && body[key] !== "") setUserSetting(user.id, key, body[key]);
    });
    if (body.insightsToken != null && String(body.insightsToken).trim() && user.role !== "admin") {
      send(res, 403, { error: "Admin access is required" });
      return;
    }
    if (body.insightsToken != null && String(body.insightsToken).trim()) {
      saveInsightsToken(body.insightsToken);
    }
    if (user.role === "admin" && (body.fromDate || body.toDate)) {
      const range = validateDateRange(body.fromDate, body.toDate);
      if (!range.ok) {
        send(res, 400, { error: range.error });
        return;
      }
      saveDateRange(range.fromDate, range.toDate);
    }
    send(res, 200, { settings: getUserSettings(user.id), connections: { insights: insightsStatus() } });
    return;
  }

  if (req.method === "POST" && pathname === "/api/campaigns") {
    const body = parseJson(await readBody(req));
    const name = String(body.name || "Service reminders").trim();
    const audience = ["due", "overdue", "all"].includes(body.audience) ? body.audience : "due";
    const result = db
      .prepare("INSERT INTO campaigns (owner_id, name, audience, status, sent_count, created_at) VALUES (?, ?, ?, 'draft', 0, ?)")
      .run(dataOwnerId(user), name, audience, nowIso());
    send(res, 200, { id: Number(result.lastInsertRowid) });
    return;
  }

  const sendCampaign = pathname.match(/^\/api\/campaigns\/(\d+)\/send$/);
  if (req.method === "POST" && sendCampaign) {
    const campaign = db
      .prepare("SELECT * FROM campaigns WHERE id = ? AND owner_id = ?")
      .get(Number(sendCampaign[1]), dataOwnerId(user));
    if (!campaign) {
      send(res, 404, { error: "Campaign not found" });
      return;
    }
    const audience = campaign.audience === "all" ? "all" : campaign.audience;
    const customers = listDue(dataOwnerId(user), audience === "all" ? "all" : audience)
      .map((row) => ownedCustomer(user, row.id))
      .filter((row) => row && row.mobile);
    let sent = 0;
    let failed = 0;
    for (const customer of customers) {
      const result = await sendReminder(customer, campaign.id, { once: true });
      if (result.ok && !result.skipped) sent += 1;
      else if (!result.ok && !result.skipped) failed += 1;
    }
    db.prepare("UPDATE campaigns SET status = 'sent', sent_count = ?, sent_at = ? WHERE id = ?").run(
      sent,
      nowIso(),
      campaign.id
    );
    send(res, 200, { sent, failed, mode: whatsappStatus().mode });
    return;
  }

  const confirmBooking = pathname.match(/^\/api\/customers\/(\d+)\/confirm-booking$/);
  if (req.method === "POST" && confirmBooking) {
    if (!requireStaff(user, res)) return;
    const customer = ownedCustomer(user, confirmBooking[1]);
    if (!customer) {
      send(res, 404, { error: "Customer not found" });
      return;
    }
    const booking = bookingFor(customer.id);
    if (!booking) {
      send(res, 404, { error: "This customer has no booking to confirm" });
      return;
    }
    if (booking.status === "confirmed") {
      send(res, 409, { error: "This booking is already confirmed" });
      return;
    }
    const stamp = nowIso();
    db.prepare("UPDATE bookings SET status = 'confirmed', confirmed_at = ? WHERE id = ?").run(stamp, booking.id);
    const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);
    const alreadySent = bookingAlreadyReceivedConfirmation(customer, updated);
    const result = alreadySent
      ? {
          ok: true,
          alreadySent: true,
          skipped: true,
          mode: whatsappStatus().mode,
          status: updated.confirmation_status || "already_sent",
        }
      : await sendBookingConfirmation(customer, updated);
    send(res, 200, {
      ok: result.ok,
      mode: result.mode,
      status: result.status,
      alreadySent: Boolean(result.alreadySent || alreadySent),
      templateName: BOOKING_CONFIRMATION_TEMPLATE,
      booking: publicBooking(bookingFor(customer.id)),
      customer: decorateCustomer(customer),
    });
    return;
  }

  const arrivalMatch = pathname.match(/^\/api\/customers\/(\d+)\/arrival$/);
  if (req.method === "POST" && arrivalMatch) {
    if (!requireStaff(user, res)) return;
    const customer = ownedCustomer(user, arrivalMatch[1]);
    if (!customer) {
      send(res, 404, { error: "Customer not found" });
      return;
    }
    const booking = bookingFor(customer.id);
    if (!booking) {
      send(res, 404, { error: "This customer has no booked slot" });
      return;
    }
    const body = parseJson(await readBody(req));
    const arrival = String(body.arrival || "");
    if (!ARRIVAL_STATUSES.includes(arrival)) {
      send(res, 400, { error: "Arrival must be arrived, not_arrived, or waiting" });
      return;
    }
    if (arrival === "not_arrived") {
      closeNoShow(booking);
      await restartCustomerFollowUp(customer);
      const latest = latestBookingFor(customer.id);
      send(res, 200, {
        ok: true,
        booking: publicBooking(latest),
        customer: decorateCustomer(customer),
      });
      return;
    }
    db.prepare("UPDATE bookings SET arrival = ? WHERE id = ?").run(arrival, booking.id);
    send(res, 200, { ok: true, booking: publicBooking(bookingFor(customer.id)), customer: decorateCustomer(customer) });
    return;
  }

  const remindOne = pathname.match(/^\/api\/customers\/(\d+)\/remind$/);
  if (req.method === "POST" && remindOne) {
    const customer = ownedCustomer(user, remindOne[1]);
    if (!customer) {
      send(res, 404, { error: "Customer not found" });
      return;
    }
    const result = await sendReminder(customer, null, { manual: true });
    send(res, 200, {
      result,
      templateName: result.templateName || "",
      bookingUrl: bookingUrl(customer, ensureToken(customer.id)),
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/threads") {
    if (!requireStaff(user, res)) return;
    send(res, 200, { threads: threadSummaries(dataOwnerId(user)), whatsapp: whatsappStatus() });
    return;
  }

  const threadMatch = pathname.match(/^\/api\/threads\/(\d+)$/);
  if (req.method === "GET" && threadMatch) {
    if (!requireStaff(user, res)) return;
    const customer = ownedCustomer(user, threadMatch[1]);
    if (!customer) {
      send(res, 404, { error: "Customer not found" });
      return;
    }
    const messages = db.prepare("SELECT * FROM messages WHERE customer_id = ? ORDER BY id").all(customer.id);
    const last = messages.length ? messages[messages.length - 1].id : 0;
    db.prepare(
      "INSERT INTO thread_reads (customer_id, last_read_id) VALUES (?, ?) ON CONFLICT(customer_id) DO UPDATE SET last_read_id = excluded.last_read_id"
    ).run(customer.id, last);
    send(res, 200, {
      customer: decorateCustomer(customer),
      messages: messages.map((message) => ({
        id: message.id,
        direction: message.direction,
        body: message.body,
        bookingToken: message.booking_token,
        bookingUrl: message.booking_token ? bookingUrl(customer, message.booking_token) : "",
        status: message.status,
        templateName: message.template_name || "",
        createdAt: message.created_at,
      })),
    });
    return;
  }

  const replyMatch = pathname.match(/^\/api\/threads\/(\d+)\/reply$/);
  if (req.method === "POST" && replyMatch) {
    if (!requireStaff(user, res)) return;
    const customer = ownedCustomer(user, replyMatch[1]);
    if (!customer) {
      send(res, 404, { error: "Customer not found" });
      return;
    }
    const body = parseJson(await readBody(req));
    const text = String(body.text || "").trim();
    if (!text) {
      send(res, 400, { error: "Reply text is required" });
      return;
    }
    const token = body.includeBooking ? ensureToken(customer.id) : "";
    const booking = token ? bookingUrl(customer, token) : "";
    const outbound = token ? `${text} ${booking}` : text;
    const result = await sendWhatsApp({ mobile: customer.mobile, body: outbound, bookingUrl: booking || undefined });
    recordMessage({
      customerId: customer.id,
      direction: "out",
      body: text,
      bookingToken: token,
      waId: result.waId,
      status: result.status,
    });
    send(res, 200, { ok: result.ok, mode: result.mode, status: result.status });
    return;
  }

  if (req.method === "POST" && pathname === "/api/dev/run-followups") {
    if (!requireAdmin(user, res)) return;
    if (whatsappStatus().live) {
      send(res, 403, { error: "Follow-up simulation is only available in WhatsApp local mode." });
      return;
    }
    const body = parseJson(await readBody(req));
    const now = body.now ? new Date(body.now) : reminderClock();
    if (Number.isNaN(now.getTime())) {
      send(res, 400, { error: "A valid now timestamp is required" });
      return;
    }
    await processFollowUps(now);
    send(res, 200, { ok: true, now: now.toISOString() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/dev/inbound") {
    if (!requireStaff(user, res)) return;
    if (whatsappStatus().live) {
      send(res, 403, { error: "Local inbound simulation is only available in WhatsApp local mode." });
      return;
    }
    const body = parseJson(await readBody(req));
    const customer = body.customerId
      ? ownedCustomer(user, body.customerId)
      : findCustomerByMobile(body.mobile);
    if (!customer || customer.owner_id !== dataOwnerId(user)) {
      send(res, 404, { error: "Customer not found" });
      return;
    }
    const text = String(body.text || "").trim();
    if (!text) {
      send(res, 400, { error: "Message text is required" });
      return;
    }
    recordMessage({
      customerId: customer.id,
      direction: "in",
      body: text,
      status: "received",
    });
    send(res, 200, { ok: true });
    return;
  }

  const previewMatch = pathname.match(/^\/api\/customers\/(\d+)\/preview$/);
  if (req.method === "GET" && previewMatch) {
    if (!requireAdmin(user, res)) return;
    const customer = ownedCustomer(user, previewMatch[1]);
    if (!customer) {
      send(res, 404, { error: "Customer not found" });
      return;
    }
    const token = ensureToken(customer.id);
    const plan = reminderPlan(customer, { manual: true });
    send(res, 200, {
      customer: decorateCustomer(customer),
      body: reminderText(customer, token),
      bookingUrl: bookingUrl(customer, token),
      token,
      templateName: plan.templateName,
      reminderSkipReason: plan.reason,
      reminderSkipMessage: plan.skip ? reminderSkipMessage(plan.reason, plan.daysUntilDue) : "",
      whatsappName: getUserSettings(user.id).whatsappName,
    });
    return;
  }

  send(res, 404, { error: "Not found" });
}

const admin = ensureBootstrapAdmin();
if (admin) {
  assignOrphanRows(admin.id);
  seedUserIfEmpty(admin);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);

    if (url.pathname === "/webhooks/whatsapp" && req.method === "GET") {
      const challenge = verifyWebhook(url.searchParams);
      if (challenge == null) {
        send(res, 403, "Forbidden");
        return;
      }
      send(res, 200, challenge);
      return;
    }

    if (url.pathname === "/webhooks/whatsapp" && req.method === "POST") {
      const payload = parseJson(await readBody(req));
      parseDeliveryUpdates(payload).forEach((update) => {
        db.prepare("UPDATE messages SET status = ? WHERE wa_id = ? AND wa_id != ''").run(
          update.status === "failed" ? "failed" : update.status,
          update.waId
        );
        if (update.status === "failed") {
          db.prepare(
            `DELETE FROM due_reminder_sends
             WHERE customer_id IN (SELECT customer_id FROM messages WHERE wa_id = ?)
               AND template_name IN (SELECT template_name FROM messages WHERE wa_id = ? AND template_name IS NOT NULL)`
          ).run(update.waId, update.waId);
        }
      });
      parseInbound(payload).forEach((message) => {
        const customer = findCustomerByMobile(message.mobile);
        if (!customer) return;
        recordMessage({
          customerId: customer.id,
          direction: "in",
          body: message.text,
          waId: message.waId,
          status: "received",
        });
      });
      send(res, 200, { ok: true });
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }

    serveStatic(req, res, url);
  } catch (error) {
    send(res, 400, { error: error.message || "Request failed" });
  }
});

const staffAlertEveryMs = Number(process.env.STAFF_ALERT_INTERVAL_MS || 30000);
setInterval(() => {
  processStaffAlerts().catch((error) => {
    console.error(error && error.message ? error.message : error);
  });
}, staffAlertEveryMs);
processStaffAlerts().catch((error) => {
  console.error(error && error.message ? error.message : error);
});

const followUpTickMs = Number(process.env.FOLLOWUP_TICK_MS || 30000);
setInterval(() => {
  processFollowUps().catch((error) => {
    console.error(error.message || error);
  });
}, followUpTickMs);

server.listen(port, "0.0.0.0", () => {
  console.log(`Service desk listening on http://127.0.0.1:${port}`);
  processFollowUps().catch((error) => {
    console.error(error.message || error);
  });
});
