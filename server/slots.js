import { addDaysIso, parseDate } from "./csv.js";
import { db, getUserSettings } from "./db.js";
import { indiaParts } from "./staff-alerts.js";

export const BOOK_FROM = "09:30";
export const BOOK_UNTIL = "17:00";

function list(value) {
  return String(value || "").split(/[\s,]+/).filter(Boolean);
}

export function clockTime(value) {
  const match = String(value || "").trim().match(/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return match ? `${match[1]}:${match[2]}` : "";
}

export function inBookingHours(value) {
  const time = clockTime(value);
  return Boolean(time && time >= BOOK_FROM && time <= BOOK_UNTIL);
}

export function slotSettings(ownerId) {
  const settings = getUserSettings(ownerId);
  return {
    from: BOOK_FROM,
    until: BOOK_UNTIL,
    capacity: Math.max(1, Number(settings.slotCapacity) || 3),
    weeklyOff: list(settings.weeklyOff).map(Number),
    closedDates: list(settings.closedDates),
  };
}

export function validSlotSetting(key, value) {
  const items = list(value);
  if (key === "closedDates") return items.every((item) => /^\d{4}-\d{2}-\d{2}$/.test(item) && parseDate(item)) ? "" : "Write closed dates like 2027-01-26";
  if (key === "weeklyOff") return items.every((item) => /^[0-6]$/.test(item)) && items.length < 7 ? "" : "Choose the weekly off days";
  if (key === "slotCapacity") return Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 200 ? "" : "Cars per time must be 1 to 200";
  return "";
}

export function dayClosed(iso, slots) {
  return slots.weeklyOff.includes(new Date(`${iso}T00:00:00Z`).getUTCDay()) || slots.closedDates.includes(iso);
}

export function slotCounts(ownerId, fromIso, toIso) {
  const rows = db
    .prepare(
      `SELECT b.slot_date, b.slot_time, COUNT(*) AS n FROM bookings b
       JOIN customers c ON c.id = b.customer_id
       WHERE c.owner_id = ? AND b.slot_date BETWEEN ? AND ?
         AND (b.status = 'completed' OR (b.status IN ('booked', 'confirmed') AND (b.closed_at IS NULL OR b.closed_at = '')))
       GROUP BY b.slot_date, b.slot_time`
    )
    .all(ownerId, fromIso, toIso);
  return new Map(rows.map((row) => [`${row.slot_date} ${row.slot_time}`, row.n]));
}

function placesLeft(capacity, used) {
  return Math.max(0, capacity - (used || 0));
}

// Customers book from tomorrow. Staff can also use the rest of today.
export function openSlots(ownerId, { staff = false } = {}) {
  const slots = slotSettings(ownerId);
  const now = indiaParts();
  const clock = `${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}`;
  const days = [];
  const maxDays = staff ? 12 : 6;
  for (let i = staff ? 0 : 1; i <= 21 && days.length < maxDays; i += 1) {
    const iso = addDaysIso(now.date, i);
    if (dayClosed(iso, slots)) continue;
    if (i === 0 && clock >= slots.until) continue;
    days.push(iso);
  }
  const counts = days.length ? slotCounts(ownerId, days[0], days.at(-1)) : new Map();
  const taken = [];
  const left = {};
  for (const [key, used] of counts) {
    const [day, time] = key.split(" ");
    if (!days.includes(day) || !inBookingHours(time)) continue;
    const past = day === now.date && time <= clock;
    left[key] = past ? 0 : placesLeft(slots.capacity, used);
    if (!left[key]) taken.push(key);
  }
  return { days, from: slots.from, until: slots.until, taken, left, capacity: slots.capacity, today: now.date, clock };
}

export function slotProblem(ownerId, date, time, options) {
  const chosen = clockTime(time);
  const slots = openSlots(ownerId, options);
  if (!slots.days.includes(date) || !inBookingHours(chosen)) {
    return { status: 400, error: "Choose an open day and a time from 9:30 am to 5:00 pm" };
  }
  if (date === slots.today && chosen <= slots.clock) {
    return { status: 400, error: "Choose an open day and a time from 9:30 am to 5:00 pm" };
  }
  const used = slotCounts(ownerId, date, date).get(`${date} ${chosen}`) || 0;
  if (placesLeft(slotSettings(ownerId).capacity, used) < 1) {
    return { status: 409, error: "That time is full now. Please choose another time." };
  }
  return null;
}
