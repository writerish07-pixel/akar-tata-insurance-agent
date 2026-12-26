// The rating a customer gives after a visit, and what it says about who worked on the car.
import { randomBytes } from "node:crypto";
import { addDaysIso } from "./csv.js";
import { db, getUserSettings, nowIso } from "./db.js";
import { repeatVisits } from "./repeats.js";
import { indiaParts } from "./staff-alerts.js";
import { firstName, fillTemplate, vehicleLabel } from "./templates.js";
import { whatsappStatus } from "./whatsapp.js";

export const FEEDBACK_TEMPLATE = "service_feedback";
export const FEEDBACK_BODY =
  "Hello {{1}}, thank you for bringing your {{2}} for service. How was it? Please give a rating from 1 to 5 here: {{3}}. It takes less than a minute. Akar Tata, Jaipur, Rajasthan";
// This many stars or fewer needs a call.
export const UNHAPPY = 3;

const LINK_DAYS = 30;
const MAX_TRIES = 3;
const RETRY_MS = 30 * 60 * 1000;

function feedbackUrl(ownerId, token) {
  const base = (getUserSettings(ownerId).publicBaseUrl || process.env.PUBLIC_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/$/, "");
  return `${base}/rate/${token}`;
}

// Runs with the reminders. A visit is closed the day after the car came, and is asked about then,
// or up to two days later if the app was off. Older visits are never asked about.
export async function sendDueFeedback(ownerId, now, sendToCustomer) {
  if (getUserSettings(ownerId).feedbackOn !== "1") return 0;
  const today = indiaParts(now).date;
  const rows = db
    .prepare(
      `SELECT b.id AS booking_id, b.arrived_at, b.slot_date, c.id AS customer_id
       FROM bookings b JOIN customers c ON c.id = b.customer_id LEFT JOIN feedback f ON f.booking_id = b.id
       WHERE c.owner_id = ? AND b.arrival = 'arrived' AND b.status = 'completed' AND b.slot_date >= ?
         AND c.mobile != '' AND c.opted_out = 0 AND c.mobile_bad = 0 AND (c.source != 'sample' OR ? = 0)
         AND (f.id IS NULL OR (f.sent_at IS NULL AND f.rated_at IS NULL AND f.attempts < ?))`
    )
    .all(ownerId, addDaysIso(today, -30), whatsappStatus().live ? 1 : 0, MAX_TRIES);
  let sent = 0;
  for (const row of rows) {
    const visit = row.arrived_at ? indiaParts(new Date(row.arrived_at)).date : row.slot_date;
    if (visit >= today || visit < addDaysIso(today, -3)) continue;
    db.prepare("INSERT OR IGNORE INTO feedback (booking_id, customer_id, token, created_at) VALUES (?, ?, ?, ?)").run(
      row.booking_id,
      row.customer_id,
      randomBytes(12).toString("hex"),
      nowIso()
    );
    const feedback = db.prepare("SELECT * FROM feedback WHERE booking_id = ?").get(row.booking_id);
    if (feedback.last_try_at && Date.now() - Date.parse(feedback.last_try_at) < RETRY_MS) continue;
    // Read again: they may have written STOP while earlier messages were going out.
    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(row.customer_id);
    if (!customer || customer.opted_out || customer.mobile_bad) continue;
    const variables = [firstName(customer.name), vehicleLabel(customer) || "car", feedbackUrl(ownerId, feedback.token)];
    db.prepare("UPDATE feedback SET attempts = attempts + 1, last_try_at = ? WHERE id = ?").run(nowIso(), feedback.id);
    const result = await sendToCustomer(customer, {
      body: fillTemplate(FEEDBACK_BODY, variables),
      useTemplate: true,
      templateName: FEEDBACK_TEMPLATE,
      templateVariables: variables,
    });
    if (result.ok) {
      db.prepare("UPDATE feedback SET sent_at = ? WHERE id = ?").run(nowIso(), feedback.id);
      sent += 1;
    } else if (result.uncertain) {
      // It may have reached them. Do not ask twice.
      db.prepare("UPDATE feedback SET attempts = ? WHERE id = ?").run(MAX_TRIES, feedback.id);
    }
  }
  return sent;
}

// WhatsApp took the message and refused it later. The next round tries again, up to the limit.
export function noteFeedbackFailure(customerId) {
  db.prepare(
    "UPDATE feedback SET sent_at = NULL WHERE rated_at IS NULL AND id = (SELECT MAX(id) FROM feedback WHERE customer_id = ? AND sent_at IS NOT NULL)"
  ).run(customerId);
}

function byToken(token) {
  return db
    .prepare(
      `SELECT f.*, b.slot_date, c.name, c.model, c.registration, c.owner_id, c.language FROM feedback f
       JOIN bookings b ON b.id = f.booking_id JOIN customers c ON c.id = f.customer_id WHERE f.token = ? AND f.created_at >= ?`
    )
    .get(String(token || ""), new Date(Date.now() - LINK_DAYS * 86400000).toISOString());
}

export function ratePage(token) {
  const row = byToken(token);
  if (!row) return null;
  const settings = getUserSettings(row.owner_id);
  return {
    customer: { name: firstName(row.name), model: row.model, registration: row.registration },
    visit: row.slot_date,
    rating: row.rating || 0,
    unhappy: UNHAPPY,
    language: row.language || "",
    dealership: settings.dealership,
    workshopPhone: settings.workshopPhone || "",
  };
}

export function saveRating(token, body, recordMessage) {
  const row = byToken(token);
  if (!row) return { error: "This rating link is not valid", status: 404 };
  if (row.rated_at) return { error: "You have already given a rating. Thank you.", status: 409 };
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: "Choose 1 to 5 stars", status: 400 };
  const comment = String(body.comment || "").trim().slice(0, 1000);
  db.prepare("UPDATE feedback SET rating = ?, comment = ?, rated_at = ? WHERE id = ?").run(rating, comment, nowIso(), row.id);
  recordMessage({
    customerId: row.customer_id,
    direction: "in",
    body: `Rated the service ${rating} out of 5.${comment ? ` ${comment}` : ""}`,
    // A message with a token is only information. One without puts the chat on the waiting list.
    bookingToken: rating <= UNHAPPY ? "" : row.token,
    status: "rated",
  });
  return { ok: true };
}

export function solveFeedback(ownerId, id, by) {
  return db
    .prepare(
      `UPDATE feedback SET solved_at = ?, solved_by = ? WHERE id = ? AND solved_at IS NULL AND rated_at IS NOT NULL
         AND customer_id IN (SELECT id FROM customers WHERE owner_id = ?)`
    )
    .run(nowIso(), by, Number(id), ownerId).changes > 0;
}

const JOINED = `FROM bookings b JOIN customers c ON c.id = b.customer_id
  LEFT JOIN feedback f ON f.booking_id = b.id AND f.rated_at IS NOT NULL
  LEFT JOIN workshop_staff a ON a.id = b.advisor_id LEFT JOIN workshop_staff m ON m.id = b.mechanic_id`;
const DETAILS = `f.id, f.rating, f.comment, f.rated_at, f.solved_at, f.solved_by, c.id AS customer_id, c.name, c.model, c.registration, b.slot_date,
  b.assigned_name, COALESCE(a.name, b.advisor_name) AS advisor, COALESCE(m.name, b.mechanic_name) AS mechanic`;
const publicRating = (row) => ({
  id: row.id,
  customerId: row.customer_id,
  name: row.name,
  model: row.model,
  registration: row.registration,
  visit: row.slot_date,
  rating: row.rating,
  comment: row.comment,
  ratedAt: row.rated_at,
  advisor: row.advisor || "",
  mechanic: row.mechanic || "",
  cre: row.assigned_name || "",
  solvedAt: row.solved_at || "",
  solvedBy: row.solved_by || "",
});

export function serviceFigures(ownerId, first, today) {
  const visits = db
    .prepare(
      `SELECT b.advisor_id, b.mechanic_id, b.assigned_team_number_id AS cre_id, b.assigned_name AS cre, COALESCE(a.name, b.advisor_name) AS advisor, COALESCE(m.name, b.mechanic_name) AS mechanic, f.rating
       ${JOINED} WHERE c.owner_id = ? AND b.arrival = 'arrived' AND b.slot_date BETWEEN ? AND ?`
    )
    .all(ownerId, first, today);
  const average = (values) => (values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10 : null);
  const repeats = repeatVisits(ownerId, first, today);
  const people = (role) => {
    const groups = new Map();
    const add = (id, name) => groups.has(id) || groups.set(id, { id, name, cars: 0, cameBack: 0, ratings: [] });
    for (const visit of visits) {
      const id = visit[`${role}_id`];
      if (!id) continue;
      add(id, visit[role]);
      groups.get(id).cars += 1;
      if (visit.rating) groups.get(id).ratings.push(visit.rating);
    }
    for (const row of repeats) {
      const id = row[`${role}Id`];
      if (!id || row.clearedBy) continue;
      add(id, row[role]);
      groups.get(id).cameBack += 1;
    }
    return [...groups.values()]
      .map(({ ratings, ...person }) => ({ ...person, rated: ratings.length, average: average(ratings), unhappy: ratings.filter((value) => value <= UNHAPPY).length }))
      .sort((a, b) => b.cars - a.cars || a.name.localeCompare(b.name));
  };
  const ratings = visits.map((visit) => visit.rating).filter(Boolean);
  return {
    on: getUserSettings(ownerId).feedbackOn === "1",
    cars: visits.length,
    notRecorded: visits.filter((visit) => !visit.advisor_id || !visit.mechanic_id).length,
    asked: db
      .prepare(
        `SELECT COUNT(*) AS n FROM feedback f JOIN bookings b ON b.id = f.booking_id JOIN customers c ON c.id = f.customer_id
         WHERE c.owner_id = ? AND (f.sent_at IS NOT NULL OR f.rated_at IS NOT NULL) AND b.slot_date BETWEEN ? AND ?`
      )
      .get(ownerId, first, today).n,
    rated: ratings.length,
    average: average(ratings),
    spread: [5, 4, 3, 2, 1].map((stars) => ({ stars, n: ratings.filter((value) => value === stars).length })),
    advisors: people("advisor"),
    mechanics: people("mechanic"),
    cres: people("cre"),
    repeats,
    // Every unhappy customer still open, however long ago. Solving it takes it off the list.
    unhappy: db
      .prepare(`SELECT ${DETAILS} ${JOINED} WHERE c.owner_id = ? AND f.rating <= ? AND f.solved_at IS NULL ORDER BY f.rated_at DESC LIMIT 50`)
      .all(ownerId, UNHAPPY)
      .map(publicRating),
    latest: db
      .prepare(`SELECT ${DETAILS} ${JOINED} WHERE c.owner_id = ? AND f.rating IS NOT NULL AND b.slot_date BETWEEN ? AND ? ORDER BY f.rated_at DESC LIMIT 30`)
      .all(ownerId, first, today)
      .map(publicRating),
  };
}
