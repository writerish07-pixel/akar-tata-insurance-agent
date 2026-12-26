import { randomBytes, randomInt } from "node:crypto";
import { db, getUserSettings, nowIso } from "./db.js";
import { BOOKING_CONFIRMATION_TEMPLATE } from "./templates.js";
import { addDaysIso } from "./csv.js";
import { markLateArrival, unmarkedBookingFor } from "./visits.js";
import { sendWhatsApp } from "./whatsapp.js";
import { workshopOwnerId } from "./workshop.js";
import { chosenStaff, listWorkshopStaff, saveChosenStaff } from "./workshop-staff.js";

export const STAFF_TEMPLATES = {
  booking: {
    name: "service_booking_confirmed",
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

export const CRE_LEAD_TEMPLATE = {
  name: "staff_lead_assigned",
  body: "Hello team, a customer has been given to you to call. Customer {{1}}, mobile {{2}}, vehicle {{3}}, reason {{4}}. Open this link to call the customer and save the result: {{5}}. Akar Tata, Jaipur, Rajasthan",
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
  db.prepare("UPDATE customers SET assigned_cre = NULL WHERE assigned_cre = ?").run(row.id);
  // The database can give this id to the next number that is added. Nothing of this CRE may point at it.
  db.prepare("UPDATE cre_leads SET closed_at = COALESCE(closed_at, ?), team_number_id = 0 WHERE team_number_id = ?").run(nowIso(), row.id);
  db.prepare("UPDATE bookings SET assigned_team_number_id = NULL WHERE assigned_team_number_id = ?").run(row.id);
  db.prepare("UPDATE users SET team_number_id = NULL WHERE team_number_id = ?").run(row.id);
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

// Team links open without a sign-in, so they stop working a month after the booked day.
const STAFF_LINK_DAYS = 30;

function bookingByToken(kind, token) {
  const column = kind === "arrival" ? "arrival_token" : "contact_token";
  return db
    .prepare(`SELECT * FROM bookings WHERE ${column} = ? AND slot_date >= ?`)
    .get(String(token || ""), addDaysIso(indiaParts().date, -STAFF_LINK_DAYS));
}

export function bookingConfirmationSent(booking) {
  return Boolean(booking && booking.confirmation_sent_at);
}

export function callbackIntervalMs() {
  const raw = process.env.CALLBACK_INTERVAL_MS;
  if (raw == null || raw === "") return 15 * 60 * 1000;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 15 * 60 * 1000;
}

function slotInstant(booking) {
  return indiaSlotInstant(booking.slot_date, booking.slot_time);
}

function callAndBookingConfirmed(booking) {
  return booking.contact_status === "contacted" && booking.status === "confirmed";
}

export function callbackState(booking, now = appNow()) {
  if (!booking) {
    return { open: false, due: false, nextAt: "", lastAt: "", assignedName: "", assignedMobile: "" };
  }
  const open =
    Number(booking.callback_open) === 1 &&
    isActiveBooking(booking) &&
    booking.arrival !== "arrived" &&
    booking.arrival !== "not_arrived" &&
    !callAndBookingConfirmed(booking) &&
    now.getTime() < slotInstant(booking).getTime();
  const nextAt = booking.callback_next_at || "";
  const started = booking.contacted_at ? Date.parse(booking.contacted_at) : NaN;
  return {
    open,
    due: Boolean(open && Number.isFinite(started) && now.getTime() >= started + callbackIntervalMs()),
    nextAt,
    lastAt: booking.callback_last_at || "",
    assignedName: booking.assigned_name || "",
    assignedMobile: booking.assigned_mobile || "",
  };
}

function nextCallbackAt(now, booking) {
  const next = new Date(now.getTime() + callbackIntervalMs());
  const slot = slotInstant(booking);
  return (next.getTime() < slot.getTime() ? next : slot).toISOString();
}

function startCallback(booking, now = appNow()) {
  const stamp = now.toISOString();
  db.prepare(
    `UPDATE bookings
     SET callback_open = 1, callback_last_at = ?, callback_next_at = ?
     WHERE id = ?`
  ).run(stamp, nextCallbackAt(now, booking), booking.id);
}

export function clearCallbackIfDone(bookingId) {
  const booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(bookingId);
  if (!booking || !callAndBookingConfirmed(booking)) return;
  db.prepare("UPDATE bookings SET callback_open = 0, callback_next_at = NULL WHERE id = ?").run(bookingId);
}

function confirmationPayload(booking, customer) {
  const sent = bookingConfirmationSent(booking);
  const closed = !isActiveBooking(booking) || booking.arrival === "arrived" || booking.arrival === "not_arrived";
  const called = booking.contact_status === "contacted";
  return {
    sent,
    sentAt: booking.confirmation_sent_at || "",
    status: booking.confirmation_status || "",
    templateName: BOOKING_CONFIRMATION_TEMPLATE,
    canConfirm: !closed && called && booking.status === "booked",
    canSend: !sent && !closed && called && booking.status === "confirmed" && !customer.opted_out && !customer.mobile_bad,
  };
}

function staffPagePayload(kind, booking) {
  if (!booking) return null;
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(booking.customer_id);
  if (!customer) return null;
  const unmarked = kind === "arrival" && unmarkedBookingFor(customer.id);
  const closed = !isActiveBooking(booking) && !(unmarked && unmarked.id === booking.id);
  return {
    kind,
    closed,
    customer: {
      name: customer.name,
      // A closed booking needs no call, so its link stops showing the number.
      mobile: closed ? "" : customer.mobile || "",
      vehicle: vehicleLabel(customer),
    },
    booking: {
      date: booking.slot_date,
      time: booking.slot_time,
      status: booking.status,
      arrival: booking.arrival || "waiting",
      contactStatus: booking.contact_status || "",
      contactedAt: booking.contacted_at || "",
      closed: closed,
      assignedName: booking.assigned_name || "",
      advisorName: booking.advisor_name || "",
      mechanicName: booking.mechanic_name || "",
    },
    staff: kind === "arrival" && !closed ? listWorkshopStaff(customer.owner_id) : [],
    confirmation: confirmationPayload(booking, customer),
    callback: callbackState(booking),
    dealership: getUserSettings(customer.owner_id).dealership,
  };
}

export function getStaffPage(kind, token) {
  return staffPagePayload(kind, bookingByToken(kind, token));
}

export function markContact(booking, value) {
  const now = appNow();
  db.prepare("UPDATE bookings SET contact_status = ?, contacted_at = ? WHERE id = ?").run(value, now.toISOString(), booking.id);
  if (value === "not_contacted") startCallback(booking, now);
  else clearCallbackIfDone(booking.id);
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
  markContact(booking, value);
  const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);
  return { ok: true, page: staffPagePayload("contact", updated) };
}

// Desk-only callback until the call connects and the booking is confirmed, or the slot time.
// No staff WhatsApp: the approved team templates are a new booking, arrive today, and show-up.
export function processCallbacks(now = appNow()) {
  const bookings = db
    .prepare(
      `SELECT * FROM bookings
       WHERE callback_open = 1
         AND status IN ('booked', 'confirmed')
         AND (closed_at IS NULL OR closed_at = '')`
    )
    .all();
  const restartIds = [];
  let reminded = 0;
  for (const booking of bookings) {
    const settled = !isActiveBooking(booking) || callAndBookingConfirmed(booking) || booking.arrival === "arrived" || booking.arrival === "not_arrived";
    // The desk can confirm a booking the CRE could not reach. The customer has been told to come, so never cancel it.
    const slotPassed = now.getTime() >= slotInstant(booking).getTime();
    if (settled || (slotPassed && booking.status === "confirmed")) {
      db.prepare("UPDATE bookings SET callback_open = 0, callback_next_at = NULL WHERE id = ?").run(booking.id);
      continue;
    }
    if (slotPassed) {
      db.prepare(
        `UPDATE bookings
         SET callback_open = 0, callback_next_at = NULL, status = 'cancelled', closed_at = ?, follow_up_reminder_at = NULL
         WHERE id = ?`
      ).run(now.toISOString(), booking.id);
      restartIds.push(booking.customer_id);
      continue;
    }
    const lastMs = booking.callback_last_at ? Date.parse(booking.callback_last_at) : 0;
    if (Number.isFinite(lastMs) && now.getTime() - lastMs < callbackIntervalMs()) continue;
    db.prepare("UPDATE bookings SET callback_last_at = ? WHERE id = ?").run(now.toISOString(), booking.id);
    reminded += 1;
  }
  return { reminded, restartIds };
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

export function markStaffArrival(token, arrival, people = {}) {
  const booking = bookingByToken("arrival", token);
  if (!booking) return { error: "This staff link is not valid", status: 404 };
  const value = String(arrival || "");
  if (value !== "arrived" && value !== "not_arrived") {
    return { error: "Mark arrived or not_arrived", status: 400 };
  }
  const unmarked = unmarkedBookingFor(booking.customer_id);
  const late = Boolean(unmarked && unmarked.id === booking.id);
  if (value === "arrived" && (late || (isActiveBooking(booking) && (booking.arrival || "waiting") === "waiting"))) {
    const staff = chosenStaff(workshopOwnerId(), people);
    if (staff.error) return { error: staff.error, status: 400, page: staffPagePayload("arrival", booking) };
    saveChosenStaff(booking.id, staff.chosen);
  }
  if (late) {
    const updated = markLateArrival(booking, value);
    return { ok: true, restartFollowUp: value === "not_arrived", page: staffPagePayload("arrival", updated), customerId: booking.customer_id };
  }
  if (!isActiveBooking(booking)) {
    return { ok: true, alreadySaved: true, page: staffPagePayload("arrival", booking), customerId: booking.customer_id };
  }
  if (booking.arrival === "arrived" || booking.arrival === "not_arrived") {
    return { ok: true, alreadySaved: true, page: staffPagePayload("arrival", booking), customerId: booking.customer_id };
  }
  if (value === "arrived") {
    db.prepare("UPDATE bookings SET arrival = 'arrived', arrived_at = ? WHERE id = ?").run(appNow().toISOString(), booking.id);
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

const MAX_ALERT_ATTEMPTS = 6;
const alertsInFlight = new Set();
const SUCCESS_STATUSES = new Set(["sent", "recorded"]);

function retryWaitMs() {
  const raw = process.env.STAFF_ALERT_RETRY_MS;
  if (raw == null || raw === "") return 5 * 60 * 1000;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function latestStaffAlert(bookingId, kind, mobile) {
  return db
    .prepare(
      `SELECT * FROM staff_alert_log
       WHERE booking_id = ? AND kind = ? AND mobile = ?
       ORDER BY id DESC LIMIT 1`
    )
    .get(bookingId, kind, mobile);
}

function bookingAlertDelivered(bookingId) {
  return Boolean(
    db
      .prepare(
        `SELECT id FROM staff_alert_log
         WHERE booking_id = ? AND kind = 'booking' AND status IN ('sent', 'recorded')
         LIMIT 1`
      )
      .get(bookingId)
  );
}

function teamNumbersForSend() {
  return db.prepare("SELECT * FROM team_numbers WHERE owner_id = ? ORDER BY id").all(workshopOwnerId());
}

function assignmentCounts(numbers) {
  const counts = new Map(numbers.map((row) => [row.id, 0]));
  const rows = db
    .prepare(
      `SELECT assigned_team_number_id AS id, COUNT(*) AS n
       FROM bookings
       WHERE assigned_team_number_id IS NOT NULL
       GROUP BY assigned_team_number_id`
    )
    .all();
  for (const row of rows) {
    if (counts.has(row.id)) counts.set(row.id, row.n);
  }
  return counts;
}

// Prefer numbers that currently have the fewest bookings, then pick one of those at random.
function pickTeamNumber(numbers) {
  if (!numbers.length) return null;
  const counts = assignmentCounts(numbers);
  const fewest = Math.min(...numbers.map((row) => counts.get(row.id) || 0));
  const pool = numbers.filter((row) => (counts.get(row.id) || 0) === fewest);
  return pool[randomInt(pool.length)];
}

function saveAssignment(bookingId, number) {
  db.prepare("UPDATE bookings SET assigned_team_number_id = ?, assigned_name = ?, assigned_mobile = ? WHERE id = ?").run(
    number ? number.id : null,
    number ? number.name : "",
    number ? number.mobile : "",
    bookingId
  );
  return db.prepare("SELECT * FROM bookings WHERE id = ?").get(bookingId);
}

export function ensureBookingAssignment(booking) {
  if (!booking) return booking;
  const numbers = teamNumbersForSend();
  const current = booking.assigned_team_number_id
    ? numbers.find((row) => row.id === booking.assigned_team_number_id)
    : null;
  if (current) {
    if (booking.assigned_name !== current.name || booking.assigned_mobile !== current.mobile) {
      return saveAssignment(booking.id, current);
    }
    return booking;
  }
  // The admin gave this customer to one CRE, so their new booking goes to the same person.
  const { assigned_cre: chosen } = db.prepare("SELECT assigned_cre FROM customers WHERE id = ?").get(booking.customer_id) || {};
  return saveAssignment(booking.id, numbers.find((row) => row.id === chosen) || pickTeamNumber(numbers));
}

export function giveBookingTo(bookingId, number) {
  return saveAssignment(bookingId, number);
}

export function creAlertFor(customerId, teamNumberId) {
  return db
    .prepare("SELECT * FROM staff_alert_log WHERE customer_id = ? AND team_number_id = ? AND kind IN ('booking', 'lead') ORDER BY created_at DESC, id DESC LIMIT 1")
    .get(customerId, teamNumberId);
}

// Pressed by a person, so it goes now even if the last try just failed.
export async function alertCre(booking, number) {
  const before = latestStaffAlert(booking.id, "booking", number.mobile);
  if (before && SUCCESS_STATUSES.has(before.status)) return { sent: true, alreadySent: true };
  await sendStaffKind(booking, "booking", { now: true });
  const alert = latestStaffAlert(booking.id, "booking", number.mobile);
  return { sent: Boolean(alert && SUCCESS_STATUSES.has(alert.status)), mode: alert?.status === "recorded" ? "local" : "live", error: alert?.error || "" };
}

export async function sendCreLead(customer, lead, number) {
  const url = publicStaffUrl(customer, "/staff/lead", lead.token);
  // WhatsApp refuses an empty value in a template.
  const variables = [customer.name, customer.mobile || "not saved", vehicleLabel(customer) || "not saved", lead.reason || "call the customer", url];
  const body = fillTemplate(CRE_LEAD_TEMPLATE.body, variables);
  const result = await sendWhatsApp({ mobile: number.mobile, body, templateName: CRE_LEAD_TEMPLATE.name, templateVariables: variables });
  db.prepare(
    `INSERT INTO staff_alert_log (customer_id, team_number_id, mobile, kind, template_name, body, staff_url, wa_id, status, error, created_at)
     VALUES (?, ?, ?, 'lead', ?, ?, ?, ?, ?, ?, ?)`
  ).run(customer.id, number.id, number.mobile, CRE_LEAD_TEMPLATE.name, body, url, result.waId || "", result.status, result.error || "", nowIso());
  return { sent: result.ok, mode: result.mode, error: result.ok ? "" : result.error || "WhatsApp did not send it." };
}

function firstSuccessfulBookingAlert(bookingId) {
  return db
    .prepare(
      `SELECT * FROM staff_alert_log
       WHERE booking_id = ? AND kind = 'booking' AND status IN ('sent', 'recorded')
       ORDER BY id LIMIT 1`
    )
    .get(bookingId);
}

// Older bookings alerted every saved number. Keep the first successful send as the CRE.
export function repairBookingAssignments() {
  const rows = db
    .prepare(
      `SELECT * FROM bookings
       WHERE assigned_team_number_id IS NULL OR assigned_team_number_id = ''`
    )
    .all();
  for (const booking of rows) {
    const alert = firstSuccessfulBookingAlert(booking.id);
    if (!alert) continue;
    const number = alert.team_number_id
      ? db.prepare("SELECT * FROM team_numbers WHERE id = ?").get(alert.team_number_id)
      : db.prepare("SELECT * FROM team_numbers WHERE mobile = ?").get(alert.mobile);
    db.prepare("UPDATE bookings SET assigned_team_number_id = ?, assigned_name = ?, assigned_mobile = ? WHERE id = ?").run(
      number ? number.id : alert.team_number_id || null,
      number ? number.name : "",
      number ? number.mobile : alert.mobile,
      booking.id
    );
  }
}

export function bookingAlertSentAt(booking) {
  if (!booking) return "";
  return firstSuccessfulBookingAlert(booking.id)?.created_at || "";
}

function shouldSendStaffAlert(booking, kind, number, { retrying = false, now = false } = {}) {
  const latest = latestStaffAlert(booking.id, kind, number.mobile);
  if (latest && SUCCESS_STATUSES.has(latest.status)) return false;
  if (retrying && kind === "booking" && booking.assigned_mobile && booking.assigned_mobile !== number.mobile) return false;
  if (!now && latest && latest.status === "failed") {
    if ((latest.attempts || 1) >= MAX_ALERT_ATTEMPTS) return false;
    const wait = retryWaitMs();
    const attemptedAt = Date.parse(latest.created_at);
    if (wait > 0 && Number.isFinite(attemptedAt) && Date.now() - attemptedAt < wait) return false;
  }
  return true;
}

async function sendStaffKind(booking, kind, options = {}) {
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
  const assigned = ensureBookingAssignment(ready);
  const numbers = assigned.assigned_team_number_id
    ? teamNumbersForSend().filter((row) => row.id === assigned.assigned_team_number_id)
    : [];
  let sent = 0;
  let attempted = 0;
  for (const number of numbers) {
    if (!shouldSendStaffAlert(assigned, kind, number, options)) continue;
    const flightKey = `${assigned.id}:${kind}:${number.mobile}`;
    if (alertsInFlight.has(flightKey)) continue;
    alertsInFlight.add(flightKey);
    attempted += 1;
    let result;
    try {
      result = await sendWhatsApp({
        mobile: number.mobile,
        body,
        templateName: template.name,
        templateVariables: variables,
      });
    } finally {
      alertsInFlight.delete(flightKey);
    }
    const previous = latestStaffAlert(assigned.id, kind, number.mobile);
    if (previous && previous.status === "failed") {
      db.prepare(
        `UPDATE staff_alert_log
         SET team_number_id = ?, body = ?, staff_url = ?, wa_id = ?, status = ?, error = ?, created_at = ?, attempts = attempts + 1
         WHERE id = ?`
      ).run(
        number.id,
        body,
        staffUrl,
        result.waId || "",
        result.status,
        result.error || "",
        nowIso(),
        previous.id
      );
    } else {
      db.prepare(
        `INSERT INTO staff_alert_log (
           booking_id, customer_id, team_number_id, mobile, kind, template_name, body, staff_url, wa_id, status, error, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        assigned.id,
        customer.id,
        number.id,
        number.mobile,
        kind,
        template.name,
        body,
        staffUrl,
        result.waId || "",
        result.status,
        result.error || "",
        nowIso()
      );
    }
    if (result.ok) sent += 1;
  }
  if (attempted || numbers.length) {
    const column =
      kind === "booking" ? "staff_booking_alert_at" : kind === "today" ? "staff_today_alert_at" : "staff_showup_alert_at";
    db.prepare(`UPDATE bookings SET ${column} = ? WHERE id = ?`).run(nowIso(), assigned.id);
  }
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
  let bookingSent = 0;
  let todaySent = 0;
  let showupSent = 0;
  for (const booking of bookings) {
    if (!isActiveBooking(booking)) continue;
    bookingSent += await sendStaffKind(booking, "booking", { retrying: true });
    const current = db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);
    if (!current || !isActiveBooking(current) || current.arrival !== "waiting") continue;
    if (todayAlertDue(current, now)) {
      todaySent += await sendStaffKind(current, "today", { retrying: true });
    }
    const latest = db.prepare("SELECT * FROM bookings WHERE id = ?").get(current.id);
    if (latest && isActiveBooking(latest) && latest.arrival === "waiting" && showupAlertDue(latest, now)) {
      showupSent += await sendStaffKind(latest, "showup", { retrying: true });
    }
  }
  return { bookingSent, todaySent, showupSent };
}

// Open bookings the team was never told about, for the CRM screens.
export function failedTeamAlerts(ownerId) {
  return db
    .prepare(
      `SELECT c.id, c.name, b.slot_date AS date, b.slot_time AS time, MAX(a.error) AS error
       FROM staff_alert_log a JOIN bookings b ON b.id = a.booking_id JOIN customers c ON c.id = b.customer_id
       WHERE c.owner_id = ? AND a.status = 'failed' AND b.status IN ('booked', 'confirmed')
         AND (b.closed_at IS NULL OR b.closed_at = '') AND COALESCE(b.arrival, 'waiting') = 'waiting'
         AND NOT EXISTS (SELECT 1 FROM staff_alert_log ok WHERE ok.booking_id = a.booking_id AND ok.kind = a.kind AND ok.status != 'failed')
       GROUP BY b.id ORDER BY b.slot_date, b.slot_time`
    )
    .all(ownerId);
}

// Botspace can accept a message and report the failure later. The usual retry then picks it up.
export function noteStaffDeliveryFailure(waId, reason) {
  if (!waId) return;
  db.prepare("UPDATE staff_alert_log SET status = 'failed', error = ? WHERE wa_id = ? AND status != 'failed'").run(reason, waId);
}

export async function afterCustomerBooked(bookingId) {
  const booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(Number(bookingId));
  if (!booking) return { booking: null, sent: 0 };
  const ready = ensureBookingAssignment(ensureStaffTokens(booking));
  const sent = await sendStaffKind(ready, "booking");
  await processStaffAlerts();
  return { booking: db.prepare("SELECT * FROM bookings WHERE id = ?").get(ready.id), sent };
}

export function listStaffAlertLog() {
  return db.prepare("SELECT * FROM staff_alert_log ORDER BY id").all();
}
