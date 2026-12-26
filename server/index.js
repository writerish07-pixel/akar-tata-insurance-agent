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
  isHttps,
  loginBlockedMinutes,
  noteLogin,
  publicUser,
  sessionCookie,
  signJwt,
} from "./auth.js";
import { addDaysIso, cleanMobile, diffDays, parseDate, toIso, todayIso, vehiclesFromCsv } from "./csv.js";
import { assignOrphanRows, db, forgetStop, getSetting, getUserSettings, mobileStopped, nowIso, setSetting, setUserSetting, storageStatus, transaction } from "./db.js";
import { bookingClosedByCustomer, createDesk, isStopText, isStartText } from "./desk.js";
import { looksLikeXlsx, sampleXlsxBuffer, vehiclesFromXlsx } from "./excel.js";
import {
  fetchInsightsVehicles,
  insightsStatus,
  saveDateRange,
  saveInsightsToken,
  validateDateRange,
} from "./insights.js";
import { clockTime, openSlots, slotProblem, validSlotSetting } from "./slots.js";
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
  appNow,
  closeNoShow,
  CRE_LEAD_TEMPLATE,
  indiaParts,
  createTeamNumber,
  deleteTeamNumber,
  getStaffPage,
  noteStaffDeliveryFailure,
  bookingConfirmationSent,
  callbackState,
  clearCallbackIfDone,
  isActiveBooking,
  latestBookingFor,
  listTeamNumbers,
  markStaffArrival,
  markStaffContact,
  noShowBookingFor,
  processCallbacks,
  processStaffAlerts,
  repairBookingAssignments,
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
  missedTemplateName,
  reminderClock,
  reminderSkipMessage,
  slotDateTime,
  twoHourReminderAt,
  twoHourTemplateVariables,
  vehicleLabel,
} from "./templates.js";
import { listBotspaceApprovedTemplates, parseDeliveryUpdates, parseInbound, sendWhatsApp, verifyWebhook, webhookAllowed, webhookProtected, whatsappStatus } from "./whatsapp.js";
import { closeFinishedVisits, markLateArrival, staleAfterVisit, unmarkedBookingFor } from "./visits.js";
import { workshopOwnerId } from "./workshop.js";
import { createCreDesk, creRefusal, isCre, noteCreCall } from "./cre-desk.js";
import { addWorkshopStaff, chosenStaff, listWorkshopStaff, removeWorkshopStaff, renameWorkshopStaff, saveChosenStaff } from "./workshop-staff.js";
import { leadPage, saveLeadResult } from "./cre-leads.js";
import { FEEDBACK_TEMPLATE, noteFeedbackFailure, ratePage, saveRating, sendDueFeedback } from "./feedback.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const publicDir = join(root, "public");
const samplePath = join(root, "sample/insights-service-export.csv");
const port = Number(process.env.PORT || 3000);

const MAX_REMINDER_ATTEMPTS = 3;
const REMINDER_RETRY_MS = Number(process.env.REMINDER_RETRY_MS || 30 * 60 * 1000);
const RECENT_REMINDER_MS = 3 * 24 * 60 * 60 * 1000;
const hostedInstall = Boolean(
  process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.NODE_ENV === "production"
);

const APP_TEMPLATE_NAMES = [
  "service_due_7_day",
  "service_due_3_days",
  "service_due_1_day",
  "service_due_today",
  BOOKING_CONFIRMATION_TEMPLATE,
  "service_booking_2_hour",
  "service_booking_confirmed",
  "staff_booking_today",
  "staff_booking_showup",
  CRE_LEAD_TEMPLATE.name,
  FEEDBACK_TEMPLATE,
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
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

function mobileKey(value) {
  const cleaned = cleanMobile(value);
  if (/^\d{10}$/.test(cleaned)) return cleaned;
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

function customerWithMobile(ownerId, mobile, exceptId = 0) {
  const key = mobileKey(mobile);
  if (!key) return null;
  return db
    .prepare("SELECT id, chassis, mobile, name FROM customers WHERE owner_id = ? AND mobile != ''")
    .all(ownerId)
    .find((row) => mobileKey(row.mobile) === key && row.id !== exceptId) || null;
}

function upsertVehicles(ownerId, vehicles, source) {
  const find = db.prepare("SELECT * FROM customers WHERE owner_id = ? AND chassis = ?");
  const insert = db.prepare(`
    INSERT INTO customers (
      owner_id, chassis, registration, name, mobile, model, warranty_end, last_service, extended_end, next_service, source, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const update = db.prepare(`
    UPDATE customers SET registration = ?, name = ?, mobile = ?, model = ?, warranty_end = ?, last_service = ?,
      extended_end = ?, next_service = ?, source = ?, mobile_bad = ?, updated_at = ?
    WHERE id = ?
  `);
  const stamp = nowIso();
  const duplicates = [];
  // Read the saved mobiles once. Looking them up again for every row froze the app on a large upload.
  const holders = new Map();
  const hold = (key, id, chassis) => {
    if (!key) return;
    if (!holders.has(key)) holders.set(key, new Map());
    holders.get(key).set(id, chassis);
  };
  for (const row of db.prepare("SELECT id, chassis, mobile FROM customers WHERE owner_id = ? AND mobile != '' ORDER BY id").all(ownerId)) {
    hold(mobileKey(row.mobile), row.id, row.chassis);
  }
  const takenBy = (key, id) => [...(holders.get(key) || [])].find(([holder]) => holder !== id)?.[1];
  let imported = 0;
  transaction(() => {
    for (const vehicle of vehicles) {
      const old = find.get(ownerId, vehicle.chassis);
      const name = vehicle.name || vehicle.customer || "";
      let incoming = vehicle.mobile ? mobileKey(vehicle.mobile) || cleanMobile(vehicle.mobile) || String(vehicle.mobile) : "";
      const key = mobileKey(incoming);
      if (key) {
        const existingChassis = takenBy(key, old ? old.id : 0);
        if (existingChassis != null && (!old || mobileKey(old.mobile) !== key)) {
          duplicates.push({ mobile: key, chassis: vehicle.chassis, name: name || "", existingChassis });
          if (!old) continue;
          // A car already here keeps its saved mobile, but still gets its new service dates.
          incoming = "";
        }
      }
      if (!old) {
        const added = insert.run(
          ownerId,
          vehicle.chassis,
          vehicle.registration || "",
          name || "Unknown customer",
          incoming,
          vehicle.model || "",
          vehicle.warrantyEnd || "",
          vehicle.lastService || "",
          vehicle.extendedEnd || "",
          vehicle.nextService || "",
          source,
          stamp
        );
        imported += 1;
        const id = Number(added.lastInsertRowid);
        hold(key, id, vehicle.chassis);
        if (key && mobileStopped(ownerId, key)) db.prepare("UPDATE customers SET opted_out = 1 WHERE id = ?").run(id);
        continue;
      }
      // A report without a column, or with a blank cell, must not wipe what is already saved.
      const stale = staleAfterVisit(old, vehicle);
      const newerVisit = vehicle.lastService && vehicle.lastService > (old.last_service || "");
      const mobile = incoming || old.mobile;
      update.run(
        vehicle.registration || old.registration,
        name && name !== "Unknown customer" ? name : old.name,
        mobile,
        vehicle.model || old.model,
        vehicle.warrantyEnd || old.warranty_end,
        stale ? old.last_service : vehicle.lastService || old.last_service,
        vehicle.extendedEnd || old.extended_end,
        stale ? old.next_service : vehicle.nextService || (newerVisit ? "" : old.next_service),
        source,
        mobile === old.mobile ? old.mobile_bad : 0,
        stamp,
        old.id
      );
      imported += 1;
      if (mobileKey(mobile) !== mobileKey(old.mobile)) holders.get(mobileKey(old.mobile))?.delete(old.id);
      hold(mobileKey(mobile), old.id, vehicle.chassis);
    }
  });
  return { imported, duplicates, rejectedMobiles: [...new Set(duplicates.map((row) => row.mobile))] };
}

function importPayload(saved, skipped, source, extra = {}) {
  return {
    imported: saved.imported,
    skipped,
    duplicates: saved.duplicates,
    rejectedMobiles: saved.rejectedMobiles,
    source,
    ...extra,
  };
}

const ARRIVAL_STATUSES = ["waiting", "arrived", "not_arrived"];

function bookingFor(customerId) {
  return activeBookingFor(customerId);
}

function publicBooking(booking) {
  if (!booking) return null;
  const callback = callbackState(booking);
  return {
    id: booking.id,
    date: booking.slot_date,
    time: booking.slot_time,
    status: booking.status,
    arrival: booking.arrival || "waiting",
    confirmedAt: booking.confirmed_at || "",
    contactStatus: booking.contact_status || "",
    contactedAt: booking.contacted_at || "",
    callbackOpen: callback.open,
    callbackDue: callback.due,
    callbackNextAt: booking.callback_next_at || "",
    callbackLastAt: booking.callback_last_at || "",
    assignedName: booking.assigned_name || "",
    assignedMobile: booking.assigned_mobile || "",
    advisorName: booking.advisor_name || "",
    mechanicName: booking.mechanic_name || "",
    assignedTeamNumberId: booking.assigned_team_number_id || null,
    transport: booking.transport || "drive",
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
         AND status NOT IN ('failed', 'skipped')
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

function templateChoices(ownerId) {
  const settings = getUserSettings(ownerId);
  return { dueSoon: settings.dueSoonTemplate || "", overdue: settings.overdueTemplate || "" };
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
    nextDueTemplate: booking ? "" : manualDueTemplateName(daysUntilDue, templateChoices(customer.owner_id)),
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
  const unmarked = booking ? null : unmarkedBookingFor(customer.id);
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
    unmarkedVisit: unmarked ? { date: unmarked.slot_date, time: unmarked.slot_time } : null,
    lastReminder: last
      ? `${last.direction === "out" ? "WhatsApp" : "Reply"} · ${last.created_at.slice(0, 10)}`
      : "Not sent",
    source: customer.source,
    optedOut: Boolean(customer.opted_out),
    mobileBad: Boolean(customer.mobile_bad),
    snoozeUntil: customer.snooze_until || "",
    daysUntilDue: delta,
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

function dataOwnerId() {
  return workshopOwnerId();
}

function ownedCustomer(user, customerId) {
  return db.prepare("SELECT * FROM customers WHERE id = ? AND owner_id = ?").get(Number(customerId), dataOwnerId(user));
}

function allCustomers(ownerId) {
  return db.prepare("SELECT * FROM customers WHERE owner_id = ? ORDER BY name").all(ownerId).map(decorateCustomer);
}

function listDue(ownerId, filter = "all", rows = allCustomers(ownerId)) {
  const visible = rows.filter((row) => row.status !== "later" || row.noShow || filter === "all-vehicles");
  if (filter === "all") {
    return visible.filter((row) => ["due", "overdue", "booked", "confirmed"].includes(row.status) || row.noShow);
  }
  if (filter === "booked") return visible.filter((row) => row.booking || row.noShow);
  return visible.filter((row) => row.status === filter);
}

// A booking link works for a year. After half a year a new message gets a new link,
// so every link a customer receives still has at least six months left.
const LINK_DAYS = 365;
const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();

function ensureToken(customerId) {
  const existing = db
    .prepare("SELECT token FROM booking_tokens WHERE customer_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1")
    .get(customerId, daysAgo(LINK_DAYS / 2));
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

function recordMessage({ customerId, direction, body, bookingToken, campaignId, waId, status, templateName, error, sentBy }) {
  const result = db
    .prepare(
      `INSERT INTO messages (customer_id, direction, body, booking_token, campaign_id, wa_id, status, created_at, template_name, error, sent_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      templateName || null,
      error || null,
      sentBy || null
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

// Every WhatsApp to a customer goes through here, so a made-up sample customer never gets a real one.
function customerStillHere(customerId) {
  return Boolean(db.prepare("SELECT id FROM customers WHERE id = ?").get(customerId));
}

// Every WhatsApp to a customer goes through here, so a made-up sample customer never gets a real one.
async function sendToCustomer(customer, message, record = {}) {
  if (!customerStillHere(customer.id)) {
    return { ok: false, skipped: true, reason: "missing", mode: whatsappStatus().mode, status: "skipped", waId: "", error: "Customer not found" };
  }
  if (customer.source === "sample" && whatsappStatus().live) {
    return { ok: false, skipped: true, reason: "sample", mode: "live", status: "skipped", waId: "", error: reminderSkipMessage("sample") };
  }
  const result = await sendWhatsApp({ mobile: customer.mobile, ...message });
  if (customerStillHere(customer.id)) {
    recordMessage({
      customerId: customer.id,
      direction: "out",
      body: message.body,
      waId: result.waId,
      status: result.status,
      templateName: message.templateName,
      error: result.error,
      ...record,
    });
  }
  return result;
}

function reminderAttempt(customerId, dueDate, templateName) {
  return db
    .prepare("SELECT * FROM reminder_attempts WHERE customer_id = ? AND due_date = ? AND template_name = ?")
    .get(customerId, dueDate, templateName);
}

function noteReminderFailure(customerId, dueDate, templateName, { final = false } = {}) {
  db.prepare(
    `INSERT INTO reminder_attempts (customer_id, due_date, template_name, attempts, last_attempt_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(customer_id, due_date, template_name) DO UPDATE SET
       attempts = CASE WHEN ? THEN ${MAX_REMINDER_ATTEMPTS} ELSE attempts + 1 END,
       last_attempt_at = excluded.last_attempt_at`
  ).run(customerId, dueDate, templateName, final ? MAX_REMINDER_ATTEMPTS : 1, nowIso(), final ? 1 : 0);
}

// Automatic sends stop after three tries, with a longer wait each time. Staff can still press Remind.
function automaticRetryAllowed(customerId, dueDate, templateName) {
  const row = reminderAttempt(customerId, dueDate, templateName);
  if (!row) return true;
  if (row.attempts >= MAX_REMINDER_ATTEMPTS) return false;
  return Date.now() - Date.parse(row.last_attempt_at) >= REMINDER_RETRY_MS * row.attempts ** 2;
}

function remindedRecently(customerId) {
  const last = lastDueReminderSend(customerId);
  return Boolean(last && Date.now() - Date.parse(last.sent_at) < RECENT_REMINDER_MS);
}

function remindedToday(customerId) {
  const last = lastDueReminderSend(customerId);
  return Boolean(last && indiaParts(new Date(last.sent_at)).date === indiaParts(new Date()).date);
}

// A step missed on its own day goes out the next day, unless something else was just sent.
function catchUpTemplate(customer, dueDate, daysUntilDue) {
  const name = missedTemplateName(daysUntilDue);
  if (!name || dueReminderAlreadySent(customer.id, dueDate, name)) return "";
  const last = lastDueReminderSend(customer.id);
  return last && Date.now() - Date.parse(last.sent_at) < 24 * 60 * 60 * 1000 ? "" : name;
}

function approvedDueTemplateName(customer, dueDate, daysUntilDue) {
  if (daysUntilDue != null && daysUntilDue < 0) return "service_due_today";
  return dueTemplateName(daysUntilDue) || catchUpTemplate(customer, dueDate, daysUntilDue);
}

function reminderPlan(customer, { manual = false, approvedOnly = false } = {}) {
  const dueDate = dueDateFor(customer, Number(getUserSettings(customer.owner_id).serviceIntervalDays || 180));
  const skip = (reason, daysUntilDue = null) => ({ skip: true, reason, templateName: "", dueDate, daysUntilDue });
  if (bookingFor(customer.id)) return skip("booked");
  if (!customer.mobile) return skip("no-mobile");
  if (customer.mobile_bad) return skip("wrong-number");
  if (customer.opted_out) return skip("opted-out");
  if (customer.source === "sample" && whatsappStatus().live) return skip("sample");
  const daysUntilDue = dueDate ? diffDays(todayIso(), dueDate) : null;
  const templateName = approvedOnly
    ? approvedDueTemplateName(customer, dueDate, daysUntilDue)
    : manual
      ? manualDueTemplateName(daysUntilDue, templateChoices(customer.owner_id))
      : dueTemplateName(daysUntilDue) || catchUpTemplate(customer, dueDate, daysUntilDue);
  if (!templateName) return skip("no-matching-step", daysUntilDue);
  return { skip: false, reason: "", templateName, dueDate, daysUntilDue };
}

const remindersInFlight = new Set();

// once: do not repeat a step already sent. automatic: also obey the retry limit.
async function sendReminder(customer, campaignId = null, { once = false, manual = false, automatic = false, notRecently = false, notToday = false, approvedOnly = false } = {}) {
  const plan = reminderPlan(customer, { manual: manual || approvedOnly, approvedOnly });
  const skipped = (reason, templateName = "") => ({
    ok: false,
    skipped: true,
    reason,
    templateName,
    status: "skipped",
    mode: whatsappStatus().mode,
    error: reminderSkipMessage(reason, plan.daysUntilDue),
  });
  if (plan.skip) return skipped(plan.reason);
  if (once && dueReminderAlreadySent(customer.id, plan.dueDate, plan.templateName)) return skipped("already-sent", plan.templateName);
  if (notToday && remindedToday(customer.id)) return skipped("sent-today", plan.templateName);
  if (notRecently && remindedRecently(customer.id)) return skipped("recently-sent", plan.templateName);
  if (automatic && !automaticRetryAllowed(customer.id, plan.dueDate, plan.templateName)) return skipped("retry-later", plan.templateName);
  if (remindersInFlight.has(customer.id)) return skipped("sending", plan.templateName);
  remindersInFlight.add(customer.id);
  try {
    const token = ensureToken(customer.id);
    const url = bookingUrl(customer, token);
    const result = await sendToCustomer(
      customer,
      {
        body: reminderText(customer, token),
        bookingUrl: url,
        useTemplate: true,
        templateName: plan.templateName,
        templateVariables: dueTemplateVariables({ customer, dueDate: plan.dueDate, bookingUrl: url }),
      },
      { bookingToken: token, campaignId }
    );
    if (!customerStillHere(customer.id)) return skipped("missing", plan.templateName);
    if (result.ok) markDueReminderSent(customer.id, plan.dueDate, plan.templateName);
    else noteReminderFailure(customer.id, plan.dueDate, plan.templateName, { final: result.uncertain });
    return { ...result, templateName: plan.templateName, skipped: false };
  } finally {
    remindersInFlight.delete(customer.id);
  }
}

// WhatsApp only allows free text within 24 hours of the customer's last message.
function replyWindow(customerId) {
  const last = db
    .prepare("SELECT created_at FROM messages WHERE customer_id = ? AND direction = 'in' AND booking_token IS NULL AND status = 'received' ORDER BY id DESC LIMIT 1")
    .get(customerId);
  const until = last ? new Date(Date.parse(last.created_at) + 24 * 60 * 60 * 1000) : null;
  return { open: Boolean(until && until.getTime() > Date.now()), until: until ? until.toISOString() : "" };
}

async function restartCustomerFollowUp(customer) {
  const plan = reminderPlan(customer, { manual: true });
  const skipped = { ok: false, skipped: true, reason: plan.reason, templateName: "", error: reminderSkipMessage(plan.reason, plan.daysUntilDue) };
  // They missed the visit, so the same reminder may go again. Only never twice in one day.
  if (!plan.skip) return sendReminder(customer, null, { manual: true, notToday: true });
  if (plan.reason !== "no-matching-step") return skipped;
  if (whatsappStatus().live && !replyWindow(customer.id).open) return skipped;
  const token = ensureToken(customer.id);
  const result = await sendToCustomer(
    customer,
    { body: reminderText(customer, token), bookingUrl: bookingUrl(customer, token) },
    { bookingToken: token }
  );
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
  const blocked = customer.opted_out ? "opted-out" : customer.mobile_bad ? "wrong-number" : customer.mobile ? "" : "no-mobile";
  if (blocked) {
    return { ok: false, skipped: true, reason: blocked, mode: whatsappStatus().mode, status: "skipped", error: reminderSkipMessage(blocked), templateName: BOOKING_CONFIRMATION_TEMPLATE };
  }
  const variables = confirmationTemplateVariables({
    customer,
    date: latest.slot_date,
    time: latest.slot_time,
  });
  const body = fillTemplate(BOOKING_CONFIRMATION_BODY, variables);
  const result = await sendToCustomer(customer, {
    body,
    useTemplate: true,
    templateName: BOOKING_CONFIRMATION_TEMPLATE,
    templateVariables: variables,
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

function markBookingConfirmed(bookingId, at = nowIso()) {
  db.prepare(
    `UPDATE bookings
     SET status = 'confirmed', confirmed_at = COALESCE(NULLIF(confirmed_at, ''), ?)
     WHERE id = ? AND status = 'booked'`
  ).run(at, bookingId);
}

// Older staff-link sends saved the WhatsApp without marking the slot confirmed.
function repairStaffConfirmations() {
  const rows = db
    .prepare(
      `SELECT id, confirmation_sent_at FROM bookings
       WHERE status = 'booked'
         AND confirmation_sent_at IS NOT NULL AND confirmation_sent_at != ''
         AND (closed_at IS NULL OR closed_at = '')`
    )
    .all();
  for (const booking of rows) markBookingConfirmed(booking.id, booking.confirmation_sent_at);
}

function confirmStaffBooking(token) {
  const booking = staffBookingByContactToken(token);
  if (!booking) return { error: "This staff link is not valid", status: 404 };
  const page = getStaffPage("contact", token);
  if (!isActiveBooking(booking) || booking.arrival === "arrived" || booking.arrival === "not_arrived") {
    return { error: "This booking is closed", status: 409, page };
  }
  if (booking.status === "confirmed") return { ok: true, alreadyConfirmed: true, page };
  if (booking.status !== "booked") return { error: "This booking cannot be confirmed", status: 409, page };
  if (booking.contact_status !== "contacted") {
    return { error: "Mark I called them before confirming the booking.", status: 409, page };
  }
  markBookingConfirmed(booking.id);
  clearCallbackIfDone(booking.id);
  return { ok: true, page: getStaffPage("contact", token) };
}

async function sendStaffContactConfirmation(token) {
  const booking = staffBookingByContactToken(token);
  if (!booking) return { error: "This staff link is not valid", status: 404 };
  const page = getStaffPage("contact", token);
  if (!isActiveBooking(booking) || booking.arrival === "arrived" || booking.arrival === "not_arrived") {
    return { error: "This booking is closed", status: 409, page };
  }
  if (bookingAlreadyReceivedConfirmation(db.prepare("SELECT * FROM customers WHERE id = ?").get(booking.customer_id), booking)) {
    markBookingConfirmed(booking.id, booking.confirmation_sent_at || nowIso());
    return { ok: true, alreadySent: true, page: getStaffPage("contact", token) };
  }
  if (booking.contact_status !== "contacted") {
    return { error: "Mark I called them before sending the confirmation WhatsApp.", status: 409, page };
  }
  if (booking.status !== "confirmed") {
    return { error: "Confirm the booking before sending the confirmation WhatsApp.", status: 409, page };
  }
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(booking.customer_id);
  const confirmation = await sendBookingConfirmation(customer, booking);
  if (!confirmation.ok) {
    const updatedPage = getStaffPage("contact", token);
    return {
      error: confirmation.error || "Could not send the confirmation WhatsApp.",
      status: 502,
      page: updatedPage,
      confirmation,
    };
  }
  markBookingConfirmed(booking.id);
  return { ok: true, alreadySent: Boolean(confirmation.alreadySent), page: getStaffPage("contact", token), confirmation };
}

function scheduleBookingFollowUp(bookingId, slotDate, slotTime) {
  const reminderAt = twoHourReminderAt(slotDate, slotTime);
  // Booked less than two hours ahead: a "2 hours left" message would be wrong.
  const stamp = reminderAt && reminderAt.getTime() > appNow().getTime() ? reminderAt.toISOString() : "";
  db.prepare("UPDATE bookings SET follow_up_reminder_at = ?, follow_up_sent_at = NULL WHERE id = ?").run(stamp, bookingId);
  return stamp;
}

// Bookings saved by an older version may hold a reminder time worked out in the server's own timezone.
function repairFollowUpTimes() {
  const rows = db
    .prepare(
      `SELECT * FROM bookings
       WHERE status IN ('booked', 'confirmed') AND (closed_at IS NULL OR closed_at = '')
         AND follow_up_sent_at IS NULL AND follow_up_reminder_at IS NOT NULL AND follow_up_reminder_at != ''`
    )
    .all();
  for (const booking of rows) {
    const right = twoHourReminderAt(booking.slot_date, booking.slot_time).toISOString();
    if (right !== booking.follow_up_reminder_at) {
      db.prepare("UPDATE bookings SET follow_up_reminder_at = ? WHERE id = ?").run(right, booking.id);
    }
  }
}

// Older uploads kept numbers as 098290... or 9198290..., which WhatsApp and search trip over.
function repairMobiles() {
  const rows = db.prepare("SELECT id, owner_id, mobile FROM customers WHERE mobile != '' AND length(mobile) != 10").all();
  const save = db.prepare("UPDATE customers SET mobile = ? WHERE id = ?");
  transaction(() =>
    rows.forEach((row) => {
      const next = cleanMobile(row.mobile);
      if (next === row.mobile) return;
      if (customerWithMobile(row.owner_id, next, row.id)) return;
      save.run(next, row.id);
    })
  );
}

async function sendTwoHourReminder(customer, booking) {
  const variables = twoHourTemplateVariables({ customer, time: booking.slot_time });
  const result = await sendToCustomer(customer, {
    body: fillTemplate(BOOKING_TWO_HOUR_BODY, variables),
    useTemplate: true,
    templateName: BOOKING_TWO_HOUR_TEMPLATE,
    templateVariables: variables,
  });
  if (result.ok) {
    db.prepare("UPDATE bookings SET follow_up_sent_at = ? WHERE id = ?").run(nowIso(), booking.id);
  } else {
    db.prepare("UPDATE bookings SET follow_up_attempts = ?, follow_up_last_at = ? WHERE id = ?").run(
      result.uncertain || result.skipped ? MAX_REMINDER_ATTEMPTS : booking.follow_up_attempts + 1,
      nowIso(),
      booking.id
    );
  }
  return result;
}

async function sendDueTwoHourReminders(now) {
  const dueBookings = db
    .prepare(
      `SELECT * FROM bookings
       WHERE status IN ('booked', 'confirmed')
         AND (closed_at IS NULL OR closed_at = '')
         AND COALESCE(arrival, 'waiting') = 'waiting'
         AND follow_up_reminder_at IS NOT NULL
         AND follow_up_reminder_at != ''
         AND follow_up_sent_at IS NULL
         AND follow_up_attempts < ${MAX_REMINDER_ATTEMPTS}
         AND follow_up_reminder_at <= ?`
    )
    .all(now.toISOString());
  for (const booking of dueBookings) {
    if (now >= slotDateTime(booking.slot_date, booking.slot_time)) continue;
    if (booking.follow_up_last_at && Date.now() - Date.parse(booking.follow_up_last_at) < 5 * 60 * 1000) continue;
    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(booking.customer_id);
    if (!customer || !customer.mobile || customer.mobile_bad || customer.opted_out) continue;
    await sendTwoHourReminder(customer, booking);
  }
}

function insideReminderHours(ownerId, now) {
  const settings = getUserSettings(ownerId);
  const { hour } = indiaParts(now);
  return hour >= Number(settings.reminderFromHour) && hour < Number(settings.reminderUntilHour);
}

let followUpsRunning = false;

async function settleCallbacks(now = appNow()) {
  const result = processCallbacks(now);
  for (const customerId of result.restartIds) {
    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
    if (customer) await restartCustomerFollowUp(customer);
  }
  return result;
}

async function processFollowUps(now = reminderClock()) {
  // A slow WhatsApp provider can make one round outlast the timer. Never run two at once.
  if (followUpsRunning) return;
  followUpsRunning = true;
  try {
    await settleCallbacks(now);
    closeFinishedVisits();
    await sendDueTwoHourReminders(now);
    const ownerId = dataOwnerId();
    if (!ownerId || !insideReminderHours(ownerId, now)) return;
    await sendDueFeedback(ownerId, now, sendToCustomer);
    const today = todayIso();
    const interval = Number(getUserSettings(ownerId).serviceIntervalDays || 180);
    const customers = db
      .prepare("SELECT * FROM customers WHERE owner_id = ? AND mobile != '' AND opted_out = 0 AND mobile_bad = 0")
      .all(ownerId);
    for (const row of customers) {
      const dueDate = dueDateFor(row, interval);
      if (!dueDate) continue;
      const days = diffDays(today, dueDate);
      if (!dueTemplateName(days) && !missedTemplateName(days)) continue;
      // Read again: the customer may have booked while earlier messages were going out.
      const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(row.id);
      if (customer) await sendReminder(customer, null, { once: true, automatic: true });
    }
  } finally {
    followUpsRunning = false;
  }
}

function findCustomerByMobile(mobile) {
  const digits = String(mobile || "").replace(/\D/g, "").slice(-10);
  if (digits.length < 10) return undefined;
  const matches = db
    .prepare("SELECT * FROM customers WHERE owner_id = ? AND replace(replace(replace(mobile, ' ', ''), '-', ''), '+', '') LIKE ?")
    .all(dataOwnerId(), `%${digits}`);
  if (matches.length <= 1) return matches[0];
  return matches
    .map((row) => ({ row, last: lastMessage(row.id) }))
    .sort((a, b) => String((b.last && b.last.created_at) || "").localeCompare(String((a.last && a.last.created_at) || "")))[0].row;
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
  const everyone = allCustomers(ownerId);
  const due = listDue(ownerId, filter, everyone);
  const allDue = listDue(ownerId, "all", everyone);
  const bookings = listDue(ownerId, "booked", everyone);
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
    webhookProtected: webhookProtected(),
    sampleCustomers: sampleCount(ownerId),
    connections: {
      insights: insightsStatus(),
      whatsapp: whatsappStatus(),
    },
  };
}

function crmPayload(user) {
  const ownerId = dataOwnerId(user);
  const customers = allCustomers(ownerId);
  const bookings = listDue(ownerId, "booked", customers);
  const active = bookings.filter((row) => row.booking);
  const unread = threadSummaries(ownerId).reduce((sum, thread) => sum + thread.unread, 0);
  return {
    user: publicUser(user),
    stats: {
      unread,
      ...bookingStats(active),
      notArrived: bookings.filter((row) => (row.booking && row.booking.arrival === "not_arrived") || row.noShow).length,
    },
    bookings,
    customers,
    dueCustomers: listDue(ownerId, "all", customers),
    campaigns: db.prepare("SELECT * FROM campaigns WHERE owner_id = ? ORDER BY id DESC").all(ownerId),
    whatsapp: whatsappStatus(),
  };
}

function sampleCount(ownerId) {
  return db.prepare("SELECT COUNT(*) AS n FROM customers WHERE owner_id = ? AND source = 'sample'").get(ownerId).n;
}

// Made-up customers are only for trying the app out. A hosted or WhatsApp-connected install starts empty.
function seedWorkshop() {
  const ownerId = dataOwnerId();
  if (!ownerId) return;
  const customers = db.prepare("SELECT COUNT(*) AS n FROM customers WHERE owner_id = ?").get(ownerId).n;
  if (!customers && !whatsappStatus().live && !hostedInstall) {
    upsertVehicles(ownerId, vehiclesFromCsv(readFileSync(samplePath, "utf8")).vehicles, "sample");
  }
  const campaigns = db.prepare("SELECT COUNT(*) AS n FROM campaigns WHERE owner_id = ?").get(ownerId).n;
  if (campaigns === 0) {
    const add = db.prepare(
      "INSERT INTO campaigns (owner_id, name, audience, status, sent_count, created_at) VALUES (?, ?, ?, 'draft', 0, ?)"
    );
    add.run(ownerId, "Service due reminders", "due", nowIso());
    add.run(ownerId, "Overdue service leak", "overdue", nowIso());
  }
}

function removeSampleCustomers(ownerId) {
  const mine = "(SELECT id FROM customers WHERE owner_id = ? AND source = 'sample')";
  return transaction(() => {
    for (const table of ["messages", "bookings", "booking_tokens", "staff_alert_log", "due_reminder_sends", "reminder_attempts", "call_logs", "thread_reads", "cre_leads", "feedback"]) {
      db.prepare(`DELETE FROM ${table} WHERE customer_id IN ${mine}`).run(ownerId);
    }
    return Number(db.prepare("DELETE FROM customers WHERE owner_id = ? AND source = 'sample'").run(ownerId).changes);
  });
}

function campaignAudience(ownerId, audience) {
  return listDue(ownerId, audience).filter((row) => row.status === "due" || row.status === "overdue");
}

// Who a campaign would really reach, worked out before anyone presses Send.
function audienceSummary(items) {
  const summary = {};
  for (const audience of ["due", "overdue", "all"]) summary[audience] = { total: 0, ready: 0, skipped: {} };
  for (const { customer, status } of items) {
    if (status !== "due" && status !== "overdue") continue;
    const plan = reminderPlan(customer, { manual: true });
    const reason = plan.skip ? plan.reason : remindedRecently(customer.id) ? "recently-sent" : "";
    for (const target of [summary.all, summary[status]]) {
      target.total += 1;
      if (reason) target.skipped[reason] = (target.skipped[reason] || 0) + 1;
      else target.ready += 1;
    }
  }
  return summary;
}

// What the admin screens need besides the report figures.
function adminOverview(ownerId) {
  return {
    reminderSends: reminderSends(ownerId),
    staffAlertSends: staffAlertSends(ownerId),
    teamNumbers: listTeamNumbers().length,
    settings: getUserSettings(ownerId),
    sampleCustomers: sampleCount(ownerId),
    webhookProtected: webhookProtected(),
    workshopStaff: listWorkshopStaff(ownerId),
    storage: storageStatus(),
    connections: { insights: insightsStatus(), whatsapp: whatsappStatus() },
  };
}

const APPROVED_DUE_TEMPLATES = new Set(["service_due_7_day", "service_due_3_days", "service_due_1_day", "service_due_today"]);
const sendAllState = { running: false, sent: 0, skipped: 0, failed: 0, reasons: {}, firstError: "", mode: "", status: "" };

async function sendRemindersToAll(ownerId) {
  sendAllState.running = true;
  sendAllState.sent = 0;
  sendAllState.skipped = 0;
  sendAllState.failed = 0;
  sendAllState.reasons = {};
  sendAllState.firstError = "";
  sendAllState.mode = whatsappStatus().mode;
  sendAllState.status = "sending";
  try {
    const rows = db.prepare("SELECT * FROM customers WHERE owner_id = ? ORDER BY id").all(ownerId);
    for (const row of rows) {
      const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(row.id);
      if (!customer) continue;
      const plan = reminderPlan(customer, { approvedOnly: true });
      if (!plan.skip && !APPROVED_DUE_TEMPLATES.has(plan.templateName)) {
        sendAllState.skipped += 1;
        sendAllState.reasons["no-matching-step"] = (sendAllState.reasons["no-matching-step"] || 0) + 1;
        continue;
      }
      const one = await sendReminder(customer, null, { approvedOnly: true, notToday: true });
      if (one.skipped) {
        sendAllState.skipped += 1;
        sendAllState.reasons[one.reason] = (sendAllState.reasons[one.reason] || 0) + 1;
      } else if (one.ok) sendAllState.sent += 1;
      else {
        sendAllState.failed += 1;
        sendAllState.firstError = sendAllState.firstError || one.error || "";
      }
    }
    sendAllState.status = sendAllState.sent ? "sent" : sendAllState.failed ? "failed" : "draft";
    return { ...sendAllState, running: false };
  } finally {
    sendAllState.running = false;
  }
}

async function runCampaign(campaign) {
  const customers = campaignAudience(campaign.owner_id, campaign.audience);
  const result = { sent: 0, failed: 0, skipped: 0, reasons: {}, firstError: "" };
  const save = (status) =>
    db
      .prepare("UPDATE campaigns SET status = ?, sent_count = ?, failed_count = ?, skipped_count = ?, sent_at = ? WHERE id = ?")
      .run(status, result.sent, result.failed, result.skipped, result.sent ? nowIso() : campaign.sent_at || null, campaign.id);
  try {
    for (const row of customers) {
      const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(row.id);
      if (!customer) continue;
      const one = await sendReminder(customer, campaign.id, { manual: true, notRecently: true });
      if (one.skipped) {
        result.skipped += 1;
        result.reasons[one.reason] = (result.reasons[one.reason] || 0) + 1;
      } else if (one.ok) result.sent += 1;
      else {
        result.failed += 1;
        result.firstError = result.firstError || one.error || "";
      }
      save("sending");
    }
  } finally {
    result.status = result.sent ? "sent" : result.failed ? "failed" : "draft";
    save(result.status);
  }
  return { ...result, mode: whatsappStatus().mode };
}

function listUsers() {
  return db.prepare("SELECT * FROM users ORDER BY role DESC, user_id").all().map(publicUser);
}

const ACCOUNT_ROLES = new Set(["admin", "user", "cre"]);

// A CRE login shows the customers of one saved team number, so it cannot exist without one.
function creForLogin(body, userId = 0) {
  const team = db.prepare("SELECT * FROM team_numbers WHERE id = ? AND owner_id = ?").get(Number(body.teamNumberId) || 0, dataOwnerId());
  if (!team) return { error: "Choose which CRE this login is for", status: 400 };
  const taken = db.prepare("SELECT user_id FROM users WHERE team_number_id = ? AND id != ?").get(team.id, userId);
  return taken ? { error: `${team.name} already has the login ${taken.user_id}`, status: 409 } : { id: team.id };
}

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
  if (path.startsWith("/rate/")) path = "/rate.html";
  const file = resolve(publicDir, `.${path}`);
  if (!file.startsWith(publicDir) || !existsSync(file)) {
    send(res, 404, "Not found");
    return;
  }
  const body = readFileSync(file);
  send(res, 200, body, {
    "Content-Type": MIME[extname(file)] || "application/octet-stream",
    // Pages and scripts must match each other after an update, so browsers always ask again.
    "Cache-Control": extname(file) === ".woff2" ? "public, max-age=31536000, immutable" : "no-cache",
  });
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
    const wait = loginBlockedMinutes(req, body.userId);
    if (wait) {
      send(res, 429, { error: `Too many wrong passwords. Try again in ${wait} minute${wait === 1 ? "" : "s"}.` });
      return;
    }
    const result = authenticateLogin({
      userId: body.userId,
      password: body.password,
    });
    noteLogin(req, body.userId, Boolean(result));
    if (!result) {
      send(res, 401, { error: "Login failed. Check the user id and password." });
      return;
    }
    const token = signJwt(result.user);
    send(res, 200, { token, user: publicUser(result.user), method: result.method }, { "Set-Cookie": sessionCookie(token, { secure: isHttps(req) }) });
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
    const saved = upsertVehicles(dataOwnerId(), vehicles, source === "xlsx" ? "connector-xlsx" : "connector-csv");
    send(res, 200, importPayload(saved, skipped, source, { ownerId: dataOwnerId() }));
    return;
  }

  const bookMatch = pathname.match(/^\/api\/book\/([a-f0-9]+)(\/change|\/cancel)?$/);
  if (bookMatch) {
    const row = db.prepare("SELECT * FROM booking_tokens WHERE token = ? AND created_at >= ?").get(bookMatch[1], daysAgo(LINK_DAYS));
    const customer = row && db.prepare("SELECT * FROM customers WHERE id = ?").get(row.customer_id);
    if (!customer) {
      send(res, 404, { error: "Booking link is not valid" });
      return;
    }
    const settings = getUserSettings(customer.owner_id);
    const existing = desk.currentBooking(customer.id);

    if (req.method === "GET" && !bookMatch[2]) {
      // Anyone holding the link can read this, so it has no phone number, chassis or history.
      send(res, 200, {
        customer: {
          name: firstName(customer.name),
          model: customer.model,
          registration: customer.registration,
          dueDate: decorateCustomer(customer).dueDate,
        },
        dealership: settings.dealership,
        workshopPhone: settings.workshopPhone || "",
        mapsUrl: settings.mapsUrl || "",
        pickupOffered: settings.pickupOffered === "1",
        language: customer.language || "",
        slots: openSlots(customer.owner_id, { exceptCustomer: customer.id }),
        booking: existing
          ? {
              date: existing.slot_date,
              time: existing.slot_time,
              status: existing.status,
              arrival: existing.arrival || "waiting",
              transport: existing.transport || "drive",
              canChange: desk.customerCanChange(existing),
              slot_date: existing.slot_date,
              slot_time: existing.slot_time,
            }
          : null,
      });
      return;
    }

    if (req.method === "POST") {
      const body = parseJson(await readBody(req));
      if (["en", "hi"].includes(body.language)) {
        db.prepare("UPDATE customers SET language = ? WHERE id = ?").run(body.language, customer.id);
      }
      const label = customer.registration || customer.chassis;
      // Read again: the body took time to arrive, and another tap may have booked meanwhile.
      const current = desk.currentBooking(customer.id);

      if (bookMatch[2]) {
        if (!current) {
          send(res, 404, { error: "You have no booking to change" });
          return;
        }
        if (!desk.customerCanChange(current)) {
          send(res, 409, { error: "This booking can no longer be changed here. Please call the workshop." });
          return;
        }
      } else if (current) {
        send(res, 409, { error: `Already booked for ${current.slot_date} at ${current.slot_time}` });
        return;
      }

      if (bookMatch[2] === "/cancel") {
        bookingClosedByCustomer(current.id, "cancelled");
        recordMessage({
          customerId: customer.id,
          direction: "in",
          body: `Cancelled the booking for ${current.slot_date} at ${current.slot_time} (${label}).`,
          status: "web",
        });
        send(res, 200, { ok: true });
        return;
      }

      const date = String(body.date || "");
      const time = clockTime(body.time);
      if (current && current.slot_date === date && current.slot_time === time) {
        send(res, 409, { error: `Already booked for ${date} at ${time}` });
        return;
      }
      const problem = slotProblem(customer.owner_id, date, time, { exceptCustomer: customer.id });
      if (problem) {
        send(res, problem.status, { error: problem.error, slots: openSlots(customer.owner_id, { exceptCustomer: customer.id }) });
        return;
      }
      const transport = settings.pickupOffered === "1" && body.transport === "pickup" ? "pickup" : "drive";
      if (current) bookingClosedByCustomer(current.id, "moved");
      const bookingId = desk.insertBooking(customer.id, { date, time, transport });
      const followUpReminderAt = scheduleBookingFollowUp(bookingId, date, time);
      recordMessage({
        customerId: customer.id,
        direction: "in",
        body: `Please book ${date} at ${time} for ${label}.${transport === "pickup" ? " Please collect the car from home." : ""}`,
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
        transport,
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
  }

  const rateApi = pathname.match(/^\/api\/rate\/([a-f0-9]+)$/);
  if (rateApi && (req.method === "GET" || req.method === "POST")) {
    const result = req.method === "POST" ? saveRating(rateApi[1], parseJson(await readBody(req)), recordMessage) : {};
    const page = ratePage(rateApi[1]);
    if (result.error || !page) send(res, result.status || 404, { error: result.error || "This rating link is not valid" });
    else send(res, 200, page);
    return;
  }

  const staffLeadApi = pathname.match(/^\/api\/staff\/lead\/([a-f0-9]+)$/);
  if (staffLeadApi && (req.method === "GET" || req.method === "POST")) {
    const result = req.method === "POST" ? saveLeadResult(staffLeadApi[1], parseJson(await readBody(req))) : {};
    const page = leadPage(staffLeadApi[1], { dueDateFor, bookingLink: (customer) => bookingUrl(customer, ensureToken(customer.id)) });
    if (result.error || !page) send(res, result.status || 404, { error: result.error || "This staff link is not valid", page: page || undefined });
    else send(res, 200, page);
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

  const staffConfirmApi = pathname.match(/^\/api\/staff\/contact\/([a-f0-9]+)\/confirm$/);
  if (staffConfirmApi && req.method === "POST") {
    const result = confirmStaffBooking(staffConfirmApi[1]);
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
    const result = markStaffArrival(staffArrivalApi[1], body.arrival, body);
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
      const alerts = await processStaffAlerts();
      const callbacks = await settleCallbacks();
      send(res, 200, { ...alerts, ...callbacks });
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

  if (isCre(user)) {
    // Checked before every other route, so a new route is closed to CRE logins until it is listed.
    const refused = creRefusal(user, req.method, pathname, dataOwnerId());
    if (refused) {
      send(res, refused.status, { error: refused.error });
      return;
    }
    const page = creDesk.handle({ method: req.method, url, user, ownerId: dataOwnerId() });
    if (page) {
      send(res, 200, page);
      return;
    }
  }

  if (await handleDesk(req, res, url, user)) return;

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
      send(res, 400, { error: "Role must be admin, CRM staff or CRE" });
      return;
    }
    if (findUserByLogin(userId)) {
      send(res, 409, { error: "That user id already exists" });
      return;
    }
    const cre = role === "cre" ? creForLogin(body) : { id: null };
    if (cre.error) {
      send(res, cre.status, { error: cre.error });
      return;
    }
    db.prepare(
      "INSERT INTO users (user_id, password_hash, role, team_number_id, active, created_at) VALUES (?, ?, ?, ?, 1, ?)"
    ).run(userId, hashPassword(password), role, cre.id, nowIso());
    const created = findUserByLogin(userId);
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
      db.prepare("UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?").run(
        hashPassword(body.password),
        target.id
      );
    }
    if (body.role != null && body.role !== "") {
      const nextRole = parseAccountRole(body.role, null);
      if (!nextRole) {
        send(res, 400, { error: "Role must be admin, CRM staff or CRE" });
        return;
      }
      if (nextRole !== target.role && isLastActiveAdmin(target) && nextRole !== "admin") {
        send(res, 400, { error: "The last admin cannot be demoted" });
        return;
      }
      const cre = nextRole === "cre" ? creForLogin(body, target.id) : { id: null };
      if (cre.error) {
        send(res, cre.status, { error: cre.error });
        return;
      }
      db.prepare("UPDATE users SET role = ?, team_number_id = ? WHERE id = ?").run(nextRole, cre.id, target.id);
      // Chats are assigned to a CRE by name, not by login.
      if (nextRole === "cre") db.prepare("UPDATE customers SET assigned_to = NULL WHERE assigned_to = ?").run(target.id);
    }
    if (body.active != null) {
      if (!body.active && isLastActiveAdmin(findUserById(target.id))) {
        send(res, 400, { error: "The last admin cannot be disabled" });
        return;
      }
      db.prepare("UPDATE users SET active = ? WHERE id = ?").run(body.active ? 1 : 0, target.id);
    }
    const saved = findUserById(target.id);
    if (body.password && target.id === user.id) {
      // Keep this browser signed in; every other session of this account has ended.
      const token = signJwt(saved);
      send(res, 200, { user: publicUser(saved), token }, { "Set-Cookie": sessionCookie(token, { secure: isHttps(req) }) });
      return;
    }
    send(res, 200, { user: publicUser(saved) });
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
    db.prepare("UPDATE customers SET assigned_to = NULL WHERE assigned_to = ?").run(target.id);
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

  const workshopStaffApi = pathname.match(/^\/api\/workshop-staff(?:\/(\d+))?$/);
  if (workshopStaffApi && (req.method === "GET" || req.method === "POST" || req.method === "PATCH" || req.method === "DELETE")) {
    const id = workshopStaffApi[1];
    if (req.method === "GET" && !id) {
      if (requireStaff(user, res)) send(res, 200, { staff: listWorkshopStaff(dataOwnerId()) });
      return;
    }
    if (!requireAdmin(user, res)) return;
    let result = { error: "Not found", status: 404 };
    if (req.method === "POST" && !id) result = addWorkshopStaff(dataOwnerId(), parseJson(await readBody(req)));
    if (req.method === "PATCH" && id) result = renameWorkshopStaff(dataOwnerId(), id, parseJson(await readBody(req)));
    if (req.method === "DELETE" && id) result = removeWorkshopStaff(dataOwnerId(), id);
    send(res, result.error ? result.status : 200, result.error ? { error: result.error } : result);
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
    if (whatsappStatus().live) {
      send(res, 409, { error: "WhatsApp is connected, so made-up sample customers cannot be added." });
      return;
    }
    const csv = readFileSync(samplePath, "utf8");
    const { vehicles, skipped } = vehiclesFromCsv(csv);
    const saved = upsertVehicles(dataOwnerId(), vehicles, "sample");
    send(res, 200, importPayload(saved, skipped, "sample"));
    return;
  }

  if (req.method === "DELETE" && pathname === "/api/import/sample") {
    if (!requireAdmin(user, res)) return;
    send(res, 200, { removed: removeSampleCustomers(dataOwnerId()) });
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
    const saved = upsertVehicles(dataOwnerId(user), vehicles, source);
    send(res, 200, importPayload(saved, skipped, source));
    return;
  }

  if (req.method === "POST" && pathname === "/api/customers") {
    const body = parseJson(await readBody(req));
    const name = String(body.name || "").trim();
    const rawMobile = String(body.mobile || "").replace(/\D/g, "");
    const mobile = mobileKey(body.mobile) || (rawMobile.length >= 10 ? rawMobile.slice(-10) : "");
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
    const ownerId = dataOwnerId(user);
    if (customerWithMobile(ownerId, mobile)) {
      send(res, 409, { error: `Mobile ${mobile} is already stored. The existing customer was not changed.`, mobile });
      return;
    }
    const saved = upsertVehicles(
      ownerId,
      [
        {
          chassis,
          registration,
          name,
          mobile,
          model,
          lastService: lastService ? toIso(lastService) : "",
          nextService: toIso(dueDate),
        },
      ],
      "manual"
    );
    if (saved.duplicates.length) {
      send(res, 409, { error: `Mobile ${mobile} is already stored. The existing customer was not changed.`, mobile, duplicates: saved.duplicates });
      return;
    }
    const customer = db.prepare("SELECT * FROM customers WHERE owner_id = ? AND chassis = ?").get(ownerId, chassis);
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
      const saved = result.vehicles.length ? upsertVehicles(dataOwnerId(), result.vehicles, "insights") : { imported: 0, duplicates: [], rejectedMobiles: [] };
      send(res, 200, {
        imported: saved.imported,
        skipped: result.skipped || 0,
        duplicates: saved.duplicates,
        rejectedMobiles: saved.rejectedMobiles,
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
    const problem = settingsProblem(body) || feedbackProblem(body);
    if (problem) {
      send(res, 400, { error: problem });
      return;
    }
    REQUIRED_SETTINGS.forEach((key) => {
      if (body[key] != null && String(body[key]).trim() !== "") setUserSetting(dataOwnerId(), key, String(body[key]).trim());
    });
    OPTIONAL_SETTINGS.forEach((key) => {
      if (body[key] != null) setUserSetting(dataOwnerId(), key, String(body[key]).trim());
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
    send(res, 200, { settings: getUserSettings(dataOwnerId()), connections: { insights: insightsStatus() } });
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
    if (campaign.status === "sending") {
      send(res, 409, { error: "This campaign is already being sent" });
      return;
    }
    db.prepare("UPDATE campaigns SET status = 'sending', sent_count = 0, failed_count = 0, skipped_count = 0 WHERE id = ?").run(campaign.id);
    const running = runCampaign(campaign);
    running.catch((error) => console.error(error && error.message ? error.message : error));
    // A long list keeps sending after this reply. The screen follows the counts saved on the campaign.
    let timer;
    const later = new Promise((done) => {
      timer = setTimeout(() => done({ running: true, status: "sending" }), 15000);
    });
    const result = await Promise.race([running, later]);
    clearTimeout(timer);
    send(res, 200, result);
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
    // Confirmed, but the WhatsApp did not go: pressing again sends only the message.
    const again = booking.status === "confirmed";
    if (again && bookingAlreadyReceivedConfirmation(customer, booking)) {
      send(res, 409, { error: "This booking is already confirmed" });
      return;
    }
    // A CRE confirms because the customer said so on the call.
    if (booking.contact_status !== "contacted") noteCreCall(user, customer.id, "talked");
    if (!again) db.prepare("UPDATE bookings SET status = 'confirmed', confirmed_at = ? WHERE id = ?").run(nowIso(), booking.id);
    clearCallbackIfDone(booking.id);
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
      again,
      mode: result.mode,
      status: result.status,
      error: result.ok ? "" : result.error || "The confirmation WhatsApp was not sent.",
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
    const open = bookingFor(customer.id);
    const booking = open || unmarkedBookingFor(customer.id);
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
    if (!open && arrival === "waiting") {
      send(res, 409, { error: "This booking is closed" });
      return;
    }
    const staff = arrival === "arrived" ? chosenStaff(customer.owner_id, body) : { chosen: {} };
    if (staff.error) {
      send(res, 400, { error: staff.error });
      return;
    }
    saveChosenStaff(booking.id, staff.chosen);
    if (!open) markLateArrival(booking, arrival);
    if (arrival === "not_arrived") {
      if (open) closeNoShow(booking);
      const reminder = await restartCustomerFollowUp(customer);
      const latest = latestBookingFor(customer.id);
      send(res, 200, {
        ok: true,
        reminder: { sent: reminder.ok, mode: reminder.mode || "", error: reminder.ok ? "" : reminder.error || "" },
        booking: publicBooking(latest),
        customer: decorateCustomer(customer),
      });
      return;
    }
    if (!open) {
      send(res, 200, { ok: true, booking: publicBooking(latestBookingFor(customer.id)), customer: decorateCustomer(ownedCustomer(user, customer.id)) });
      return;
    }
    db.prepare("UPDATE bookings SET arrival = ?, arrived_at = ? WHERE id = ?").run(
      arrival,
      arrival === "arrived" ? appNow().toISOString() : null,
      booking.id
    );
    send(res, 200, { ok: true, booking: publicBooking(bookingFor(customer.id)), customer: decorateCustomer(customer) });
    return;
  }

  if (req.method === "GET" && pathname === "/api/reminders/all") {
    send(res, 200, sendAllState);
    return;
  }

  if (req.method === "POST" && pathname === "/api/reminders/all") {
    if (sendAllState.running) {
      send(res, 409, { error: "Reminders to all customers are already being sent" });
      return;
    }
    const running = sendRemindersToAll(dataOwnerId(user));
    running.catch((error) => console.error(error && error.message ? error.message : error));
    let timer;
    const later = new Promise((done) => {
      timer = setTimeout(() => done({ running: true, status: "sending" }), 15000);
    });
    const result = await Promise.race([running, later]);
    clearTimeout(timer);
    send(res, 200, result);
    return;
  }

  const remindOne = pathname.match(/^\/api\/customers\/(\d+)\/remind$/);
  if (req.method === "POST" && remindOne) {
    const customer = ownedCustomer(user, remindOne[1]);
    if (!customer) {
      send(res, 404, { error: "Customer not found" });
      return;
    }
    const body = parseJson(await readBody(req));
    const result = await sendReminder(customer, null, { manual: true, notToday: !body.again });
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
        error: message.error || "",
        sentBy: message.sent_by || "",
        createdAt: message.created_at,
      })),
      window: whatsappStatus().live ? replyWindow(customer.id) : { open: true, until: "" },
      ...desk.chatDetails(customer),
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
    if (whatsappStatus().live && !replyWindow(customer.id).open) {
      send(res, 409, {
        error: "WhatsApp allows a typed reply only within 24 hours of the customer's last message. Send a reminder or call instead.",
      });
      return;
    }
    const result = await sendToCustomer(customer, { body: outbound, bookingUrl: booking || undefined }, { body: text, bookingToken: token, sentBy: user.user_id });
    // Answering a chat nobody has makes it yours. A CRE's customer stays with the CRE, whoever replies.
    if (result.ok && !isCre(user) && !customer.assigned_to && !customer.assigned_cre && !latestBookingFor(customer.id)?.assigned_team_number_id) {
      db.prepare("UPDATE customers SET assigned_to = ? WHERE id = ?").run(user.id, customer.id);
    }
    send(res, result.ok ? 200 : 502, {
      ok: result.ok,
      mode: result.mode,
      status: result.status,
      error: result.ok ? undefined : `The reply was not sent. ${result.error || ""}`.trim(),
    });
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
    receiveMessage(customer, text);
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
      whatsappName: getUserSettings(dataOwnerId()).whatsappName,
    });
    return;
  }

  send(res, 404, { error: "Not found" });
}

const REQUIRED_SETTINGS = [
  "dealership",
  "whatsappName",
  "reminderWindowDays",
  "serviceIntervalDays",
  "publicBaseUrl",
  "slotCapacity",
  "reminderFromHour",
  "reminderUntilHour",
];
const OPTIONAL_SETTINGS = ["dayCapacity", "weeklyOff", "closedDates", "dueSoonTemplate", "overdueTemplate", "pickupOffered", "workshopPhone", "mapsUrl", "feedbackOn"];

// WhatsApp only delivers approved messages. Turning this on too early would fail for every customer.
function feedbackProblem(body) {
  if (body.feedbackOn == null || String(body.feedbackOn) === "0") return "";
  if (String(body.feedbackOn) !== "1") return "Feedback must be on or off";
  const { live, provider } = whatsappStatus();
  if (!live || provider !== "botspace" || getUserSettings(dataOwnerId()).feedbackOn === "1") return "";
  if (listStoredTemplates().some((row) => row.name === FEEDBACK_TEMPLATE)) return "";
  return `The WhatsApp template ${FEEDBACK_TEMPLATE} is not approved yet. After Botspace shows it as approved, open Messages, press Check with Botspace, and turn this on again.`;
}

function settingsProblem(body) {
  for (const key of ["closedDates", "weeklyOff", "slotCapacity", "dayCapacity"]) {
    if (body[key] == null || (body[key] === "" && REQUIRED_SETTINGS.includes(key))) continue;
    const problem = validSlotSetting(key, body[key]);
    if (problem) return problem;
  }
  for (const [key, max, label] of [["reminderWindowDays", 365, "Reminder window"], ["serviceIntervalDays", 1000, "Service interval"]]) {
    if (body[key] == null || body[key] === "") continue;
    const days = Number(body[key]);
    if (!Number.isInteger(days) || days < 1 || days > max) return `${label} must be a whole number of days from 1 to ${max}`;
  }
  if (body.reminderFromHour != null || body.reminderUntilHour != null) {
    const saved = getUserSettings(dataOwnerId());
    const from = Number(body.reminderFromHour || saved.reminderFromHour);
    const until = Number(body.reminderUntilHour || saved.reminderUntilHour);
    if (!Number.isInteger(from) || !Number.isInteger(until) || from < 0 || until > 24 || from >= until) {
      return "The reminder start time must be before the end time";
    }
  }
  for (const key of ["publicBaseUrl", "mapsUrl"]) {
    if (body[key] && !/^https?:\/\/\S+$/i.test(String(body[key]).trim())) return "Web links must start with https://";
  }
  for (const key of ["dueSoonTemplate", "overdueTemplate"]) {
    if (body[key] && !/^[a-z0-9_]+$/.test(String(body[key]).trim())) return "Template names use small letters, numbers and _ only";
  }
  return "";
}

function receiveMessage(customer, text, waId = "") {
  // WhatsApp repeats a webhook when it did not get a quick answer.
  if (waId && db.prepare("SELECT 1 FROM messages WHERE wa_id = ? AND direction = 'in'").get(waId)) return;
  recordMessage({ customerId: customer.id, direction: "in", body: text, waId, status: "received" });
  const digits = String(customer.mobile || "").replace(/\D/g, "").slice(-10);
  if (isStopText(text) || isStartText(text)) {
    db.prepare("UPDATE customers SET chat_done_id = (SELECT MAX(id) FROM messages WHERE customer_id = ?) WHERE id = ?").run(customer.id, customer.id);
    // One person can own several cars. Stop means stop for that phone.
    if (isStartText(text)) forgetStop(customer.owner_id, digits);
    db.prepare("UPDATE customers SET opted_out = ? WHERE owner_id = ? AND (id = ? OR (? != '' AND mobile LIKE ?))").run(
      isStopText(text) ? 1 : 0,
      customer.owner_id,
      customer.id,
      digits,
      `%${digits}`
    );
  }
}

const DELIVERY_ORDER = ["accepted", "sent", "delivered", "read"];

function applyDeliveryUpdate(update) {
  const message = db.prepare("SELECT * FROM messages WHERE wa_id = ? AND direction = 'out' ORDER BY id DESC LIMIT 1").get(update.waId);
  if (!message) {
    if (update.status === "failed") noteStaffDeliveryFailure(update.waId, update.failedReason || "WhatsApp delivery failed.");
    return;
  }
  if (update.status !== "failed") {
    // Updates can arrive out of order. "Read" must not fall back to "delivered".
    if (DELIVERY_ORDER.indexOf(update.status) > DELIVERY_ORDER.indexOf(message.status)) {
      db.prepare("UPDATE messages SET status = ? WHERE id = ?").run(update.status, message.id);
    }
    return;
  }
  if (message.status === "failed") return;
  db.prepare("UPDATE messages SET status = 'failed', error = ? WHERE id = ?").run(update.failedReason || "WhatsApp delivery failed.", message.id);
  // The customer never got the confirmation, so staff can send it again.
  if (message.template_name === BOOKING_CONFIRMATION_TEMPLATE) {
    db.prepare(
      `UPDATE bookings SET confirmation_sent_at = NULL, confirmation_status = 'failed'
       WHERE id = (SELECT MAX(id) FROM bookings WHERE customer_id = ? AND created_at <= ?)`
    ).run(message.customer_id, message.created_at);
  }
  if (message.template_name === FEEDBACK_TEMPLATE) noteFeedbackFailure(message.customer_id);
  const step =
    message.template_name &&
    db
      .prepare("SELECT * FROM due_reminder_sends WHERE customer_id = ? AND template_name = ? ORDER BY sent_at DESC LIMIT 1")
      .get(message.customer_id, message.template_name);
  if (!step) return;
  // Counts as a failed try, so the retry limit also covers messages refused after sending.
  db.prepare("DELETE FROM due_reminder_sends WHERE customer_id = ? AND due_date = ? AND template_name = ?").run(
    step.customer_id,
    step.due_date,
    step.template_name
  );
  noteReminderFailure(step.customer_id, step.due_date, step.template_name);
}

const desk = createDesk({
  decorateCustomer,
  publicBooking,
  dueDateFor,
  scheduleBookingFollowUp,
  sendBookingConfirmation,
  afterCustomerBooked,
  audienceSummary,
  adminOverview,
});

const creDesk = createCreDesk(desk);

async function handleDesk(req, res, url, user) {
  const body = req.method === "GET" || !desk.matches(req.method, url.pathname) ? {} : parseJson(await readBody(req));
  const result = await desk.handle({ method: req.method, url, user, body, ownerId: dataOwnerId() });
  if (!result) return false;
  send(res, result.status || 200, result.body);
  return true;
}

const admin = ensureBootstrapAdmin();
if (admin) assignOrphanRows(admin.id);
seedWorkshop();
closeFinishedVisits();
repairFollowUpTimes();
repairStaffConfirmations();
repairBookingAssignments();
repairMobiles();
// A restart in the middle of a campaign: pressing Send again reaches only the customers who were missed.
db.prepare("UPDATE campaigns SET status = 'stopped' WHERE status = 'sending'").run();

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
      const raw = await readBody(req);
      if (!webhookAllowed(req, url, raw)) {
        send(res, 401, "Unauthorized");
        return;
      }
      const payload = parseJson(raw);
      parseDeliveryUpdates(payload).forEach(applyDeliveryUpdate);
      parseInbound(payload).forEach((message) => {
        const customer = findCustomerByMobile(message.mobile);
        if (customer) receiveMessage(customer, message.text, message.waId);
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
async function runStaffAlerts() {
  await processStaffAlerts();
  await settleCallbacks();
}
setInterval(() => {
  runStaffAlerts().catch((error) => {
    console.error(error && error.message ? error.message : error);
  });
}, staffAlertEveryMs);
runStaffAlerts().catch((error) => {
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
