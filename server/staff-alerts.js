import { randomBytes } from "node:crypto";
import { db, getUserSettings, nowIso } from "./db.js";
import { BOOKING_CONFIRMATION_TEMPLATE } from "./templates.js";
import { sendWhatsApp } from "./whatsapp.js";

export const STAFF_TEMPLATES = {
  booking: {
    name: "staff_booking_alert",
    body: "Hello team, a customer booked a service slot. Customer {{1}}, mobile {{2}}, vehicle {{3}}, date {{4}}, time {{5}}. Open this link to confirm whether you have contacted the customer: {{6}}. Akar Tata, Jaipur, Rajasthan",
  },
  today: {
    name: "staff_booking_today",
    body: "Hello team, {{1}} must arrive today at {{2}} for {{3}} service. Contact the customer and confirm arrival here: {{4}}. Akar Tata, Jaipur, Rajasthan",
  },
  showup: {
    name: "staff_booking_showup",
    body: "Hello team, the booked time for {{1}} at {{2}} has passed. Open this link to confirm whether the customer showed up: {{3}}. Akar Tata, Jaipur, Rajasthan",
  },
};

const ALERT_PORT = Number(process.env.PORT || 3000);
let testNow = process.env.SERVICE_NOW ? new Date(process.env.SERVICE_NOW) : null;

export function appNow() {
  return testNow ? new Date(testNow.getTime()) : new Date();
}

export function setTestNow(iso) {
  const next = new Date(iso);
  if (Number.isNaN(next.getTime())) throw new Error("Clock time is not valid");
  testNow = next;
  return testNow.toISOString();
}

export function indiaParts(now = appNow()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

export function indiaSlotInstant(date, time) {
  return new Date(`${date}T${String(time || "00:00")}:00+05:30`);
}

export function workshopOwnerId() {
  const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1").get();
  return admin ? admin.id : 0;
}

export function normalizeTeamMobile(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith("91") && /^[6-9]/.test(digits.slice(2))) return digits;
  return "";
}

function displayMobile(mobile) {
  const value = String(mobile || "");
  return value.startsWith("91") && value.length === 12 ? value.slice(2) : value;
}

export function publicTeamNumber(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    mobile: displayMobile(row.mobile),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listTeamNumbers(ownerId = workshopOwnerId()) {
  return db.prepare("SELECT * FROM team_numbers WHERE owner_id = ? ORDER BY name, id").all(ownerId).map(publicTeamNumber);
}

export function createTeamNumber({ name, mobile }) {
  const ownerId = workshopOwnerId();
  const trimmed = String(name || "").trim();
  const normalized = normalizeTeamMobile(mobile);
  if (!ownerId) return { error: "Workshop admin is required", status: 400 };
  if (!trimmed) return { error: "Team member name is required", status: 400 };
  if (!normalized) return { error: "Enter a 10-digit Indian mobile, or the same number with country code 91", status: 400 };
  const existing = db.prepare("SELECT id FROM team_numbers WHERE owner_id = ? AND mobile = ?").get(ownerId, normalized);
  if (existing) return { error: "That WhatsApp number is already saved", status: 409 };
  const stamp = nowIso();
  const result = db
    .prepare("INSERT INTO team_numbers (owner_id, name, mobile, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run(ownerId, trimmed.slice(0, 80), normalized, stamp, stamp);
  return { number: publicTeamNumber(db.prepare("SELECT * FROM team_numbers WHERE id = ?").get(Number(result.lastInsertRowid))) };
}

export function updateTeamNumber(id, { name, mobile }) {
  const ownerId = workshopOwnerId();
  const row = db.prepare("SELECT * FROM team_numbers WHERE id = ? AND owner_id = ?").get(Number(id), ownerId);
  if (!row) return { error: "Team number not found", status: 404 };
  const trimmed = name == null ? row.name : String(name).trim();
  const normalized = mobile == null || mobile === "" ? row.mobile : normalizeTeamMobile(mobile);
  if (!trimmed) return { error: "Team member name is required", status: 400 };
  if (!normalized) return { error: "Enter a 10-digit Indian mobile, or the same number with country code 91", status: 400 };
  const clash = db
    .prepare("SELECT id FROM team_numbers WHERE owner_id = ? AND mobile = ? AND id != ?")
    .get(ownerId, normalized, row.id);
  if (clash) return { error: "That WhatsApp number is already saved", status: 409 };
  db.prepare("UPDATE team_numbers SET name = ?, mobile = ?, updated_at = ? WHERE id = ?").run(
    trimmed.slice(0, 80),
    normalized,
    nowIso(),
    row.id
  );
  return { number: publicTeamNumber(db.prepare("SELECT * FROM team_numbers WHERE id = ?").get(row.id)) };
}

export function deleteTeamNumber(id) {
  const ownerId = workshopOwnerId();
  const row = db.prepare("SELECT * FROM team_numbers WHERE id = ? AND owner_id = ?").get(Number(id), ownerId);
  if (!row) return { error: "Team number not found", status: 404 };
  db.prepare("DELETE FROM team_numbers WHERE id = ?").run(row.id);
  return { ok: true };
}

function tokenValue() {
  return randomBytes(16).toString("hex");
}

export function publicStaffUrl(customer, path, token) {
  const settings = getUserSettings(customer.owner_id);
  const base = (settings.publicBaseUrl || process.env.PUBLIC_BASE_URL || `http://127.0.0.1:${ALERT_PORT}`).replace(/\/$/, "");
  return `${base}${path}/${token}`;
}

export function vehicleLabel(customer) {
  return [customer.model, customer.registration || customer.chassis].filter(Boolean).join(" · ");
}

function fillTemplate(body, variables) {
  return String(body).replace(/\{\{(\d+)\}\}/g, (_, index) => String(variables[Number(index) - 1] ?? ""));
}

export function isActiveBooking(booking) {
  return Boolean(
    booking &&
      ["booked", "confirmed"].includes(booking.status) &&
      (!booking.closed_at || booking.closed_at === "")
  );
}

export function activeBookingFor(customerId) {
  return db
    .prepare(
      `SELECT * FROM bookings
       WHERE customer_id = ? AND status IN ('booked', 'confirmed')
         AND (closed_at IS NULL OR closed_at = '')
       ORDER BY id DESC LIMIT 1`
    )
    .get(customerId);
}

export function latestBookingFor(customerId) {
  return db.prepare("SELECT * FROM bookings WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(customerId);
}

export function noShowBookingFor(customerId) {
  const latest = latestBookingFor(customerId);
  if (!latest || isActiveBooking(latest)) return null;
  if (latest.arrival === "not_arrived") return latest;
  return null;
}

export function ensureStaffTokens(booking) {
  if (!booking) return booking;
  let contact = booking.contact_token;
  let arrival = booking.arrival_token;
  if (!contact) contact = tokenValue();
  if (!arrival) arrival = tokenValue();
  if (contact !== booking.contact_token || arrival !== booking.arrival_token) {
    db.prepare("UPDATE bookings SET contact_token = ?, arrival_token = ? WHERE id = ?").run(contact, arrival, booking.id);
  }
  return db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);
}

function bookingByToken(kind, token) {
  const column = kind === "arrival" ? "arrival_token" : "contact_token";
  return db.prepare(`SELECT * FROM bookings WHERE ${column} = ?`).get(String(token || ""));
}

export function bookingConfirmationSent(booking) {
  return Boolean(booking && booking.confirmation_sent_at);
}

function confirmationPayload(booking) {
  const sent = bookingConfirmationSent(booking);
  const closed = !isActiveBooking(booking) || booking.arrival === "arrived" || booking.arrival === "not_arrived";
  return {
    sent,
    sentAt: booking.confirmation_sent_at || "",
    status: booking.confirmation_status || "",
    templateName: BOOKING_CONFIRMATION_TEMPLATE,
    canSend: !sent && !closed && booking.contact_status === "contacted",
  };
}

function staffPagePayload(kind, booking) {
  if (!booking) return null;
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(booking.customer_id);
  if (!customer) return null;
  const closed = !isActiveBooking(booking);
  return {
    kind,
    closed,
    customer: {
      name: customer.name,
      mobile: customer.mobile || "",
      vehicle: vehicleLabel(customer),
    },
    booking: {
      date: booking.slot_date,
      time: booking.slot_time,
      status: booking.status,
      arrival: booking.arrival || "waiting",
      contactStatus: booking.contact_status || "",
      closed: closed,
    },
    confirmation: confirmationPayload(booking),
    dealership: getUserSettings(customer.owner_id).dealership,
  };
}

export function getStaffPage(kind, token) {
  return staffPagePayload(kind, bookingByToken(kind, token));
}

export function markStaffContact(token, mark) {
  const booking = bookingByToken("contact", token);
  if (!booking) return { error: "This staff link is not valid", status: 404 };
  if (!isActiveBooking(booking) || booking.arrival === "arrived") {
    return { error: "This booking is closed", status: 409, page: staffPagePayload("contact", booking) };
  }
  const value = String(mark || "");
  if (value !== "contacted" && value !== "not_contacted") {
    return { error: "Mark contacted or not_contacted", status: 400 };
  }
  db.prepare("UPDATE bookings SET contact_status = ?, contacted_at = ? WHERE id = ?").run(value, nowIso(), booking.id);
  const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);
  return { ok: true, page: staffPagePayload("contact", updated) };
}

export function closeNoShow(booking) {
  const stamp = nowIso();
  if (booking.follow_up_sent_at) {
    db.prepare("UPDATE bookings SET arrival = 'not_arrived', closed_at = ? WHERE id = ?").run(stamp, booking.id);
  } else {
    db.prepare(
      "UPDATE bookings SET arrival = 'not_arrived', closed_at = ?, follow_up_reminder_at = NULL WHERE id = ?"
    ).run(stamp, booking.id);
  }
  return db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);
}

export function markStaffArrival(token, arrival) {
  const booking = bookingByToken("arrival", token);
  if (!booking) return { error: "This staff link is not valid", status: 404 };
  const value = String(arrival || "");
  if (value !== "arrived" && value !== "not_arrived") {
    return { error: "Mark arrived or not_arrived", status: 400 };
  }
  if (!isActiveBooking(booking)) {
    return { ok: true, alreadySaved: true, page: staffPagePayload("arrival", booking), customerId: booking.customer_id };
  }
  if (booking.arrival === "arrived" || booking.arrival === "not_arrived") {
    return { ok: true, alreadySaved: true, page: staffPagePayload("arrival", booking), customerId: booking.customer_id };
  }
  if (value === "arrived") {
    db.prepare("UPDATE bookings SET arrival = 'arrived' WHERE id = ?").run(booking.id);
    const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);
    return { ok: true, page: staffPagePayload("arrival", updated), customerId: booking.customer_id };
  }
  const closed = closeNoShow(booking);
  return {
    ok: true,
    restartFollowUp: true,
    page: staffPagePayload("arrival", closed),
    customerId: booking.customer_id,
  };
}

async function sendStaffKind(booking, kind) {
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(booking.customer_id);
  if (!customer) return 0;
  const ready = ensureStaffTokens(booking);
  const template = STAFF_TEMPLATES[kind];
  const contactUrl = publicStaffUrl(customer, "/staff/contact", ready.contact_token);
  const arrivalUrl = publicStaffUrl(customer, "/staff/arrival", ready.arrival_token);
  let variables = [];
  let staffUrl = "";
  if (kind === "booking") {
    variables = [
      customer.name,
      customer.mobile || "",
      vehicleLabel(customer),
      ready.slot_date,
      ready.slot_time,
      contactUrl,
    ];
    staffUrl = contactUrl;
  } else if (kind === "today") {
    variables = [customer.name, ready.slot_time, vehicleLabel(customer), arrivalUrl];
    staffUrl = arrivalUrl;
  } else {
    variables = [customer.name, ready.slot_time, arrivalUrl];
    staffUrl = arrivalUrl;
  }
  const body = fillTemplate(template.body, variables);
  const numbers = db.prepare("SELECT * FROM team_numbers WHERE owner_id = ? ORDER BY id").all(workshopOwnerId());
  let sent = 0;
  for (const number of numbers) {
    const result = await sendWhatsApp({
      mobile: number.mobile,
      body,
      templateName: template.name,
      templateVariables: variables,
    });
    db.prepare(
      `INSERT INTO staff_alert_log (
         booking_id, customer_id, team_number_id, mobile, kind, template_name, body, staff_url, wa_id, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ready.id,
      customer.id,
      number.id,
      number.mobile,
      kind,
      template.name,
      body,
      staffUrl,
      result.waId || "",
      result.status,
      nowIso()
    );
    if (result.ok) sent += 1;
  }
  const column =
    kind === "booking" ? "staff_booking_alert_at" : kind === "today" ? "staff_today_alert_at" : "staff_showup_alert_at";
  db.prepare(`UPDATE bookings SET ${column} = ? WHERE id = ?`).run(nowIso(), ready.id);
  return sent;
}

function todayAlertDue(booking, now = appNow()) {
  const india = indiaParts(now);
  if (india.date > booking.slot_date) return true;
  if (india.date < booking.slot_date) return false;
  return india.hour > 8 || (india.hour === 8 && india.minute >= 0);
}

function showupAlertDue(booking, now = appNow()) {
  const dueAt = new Date(indiaSlotInstant(booking.slot_date, booking.slot_time).getTime() + 4 * 60 * 60 * 1000);
  return now.getTime() >= dueAt.getTime();
}

export async function processStaffAlerts(now = appNow()) {
  const bookings = db
    .prepare(
      `SELECT * FROM bookings
       WHERE status IN ('booked', 'confirmed')
         AND (closed_at IS NULL OR closed_at = '')`
    )
    .all();
  let todaySent = 0;
  let showupSent = 0;
  for (const booking of bookings) {
    if (!isActiveBooking(booking) || booking.arrival !== "waiting") continue;
    if (!booking.staff_today_alert_at && todayAlertDue(booking, now)) {
      todaySent += await sendStaffKind(booking, "today");
    }
    const latest = db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);
    if (latest && isActiveBooking(latest) && latest.arrival === "waiting" && !latest.staff_showup_alert_at && showupAlertDue(latest, now)) {
      showupSent += await sendStaffKind(latest, "showup");
    }
  }
  return { todaySent, showupSent };
}

export async function afterCustomerBooked(bookingId) {
  const booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(Number(bookingId));
  if (!booking) return { booking: null, sent: 0 };
  const ready = ensureStaffTokens(booking);
  const sent = await sendStaffKind(ready, "booking");
  await processStaffAlerts();
  return { booking: db.prepare("SELECT * FROM bookings WHERE id = ?").get(ready.id), sent };
}

export function listStaffAlertLog() {
  return db.prepare("SELECT * FROM staff_alert_log ORDER BY id").all();
}
