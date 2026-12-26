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
    dayCapacity: Number(settings.dayCapacity) || 0,
    weeklyOff: list(settings.weeklyOff).map(Number),
    closedDates: list(settings.closedDates),
  };
}

export function validSlotSetting(key, value) {
  const items = list(value);
  if (key === "closedDates") return items.every((item) => /^\d{4}-\d{2}-\d{2}$/.test(item) && parseDate(item)) ? "" : "Write closed dates like 2027-01-26";
  if (key === "weeklyOff") return items.every((item) => /^[0-6]$/.test(item)) && items.length < 7 ? "" : "Choose the weekly off days";
  if (key === "slotCapacity") return Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 200 ? "" : "Cars each hour must be 1 to 200";
  if (key === "dayCapacity") return !String(value).trim() || (Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 2000) ? "" : "Cars in one day must be 1 to 2000, or blank";
  return "";
}

export function dayClosed(iso, slots) {
  return slots.weeklyOff.includes(new Date(`${iso}T00:00:00Z`).getUTCDay()) || slots.closedDates.includes(iso);
}

// Cars per day and per hour: "2027-01-05" and "2027-01-05 09". Customers choose any minute, so
// counting one exact minute would let 9:31 follow a full 9:30. exceptCustomer leaves out the
// person moving a booking, whose old place becomes free.
export function slotCounts(ownerId, fromIso, toIso, exceptCustomer = 0) {
  const rows = db
    .prepare(
      `SELECT b.slot_date AS day, substr(b.slot_time, 1, 2) AS hour, COUNT(*) AS n FROM bookings b
       JOIN customers c ON c.id = b.customer_id
       WHERE c.owner_id = ? AND c.id != ? AND b.slot_date BETWEEN ? AND ?
         AND (b.status = 'completed' OR (b.status IN ('booked', 'confirmed') AND (b.closed_at IS NULL OR b.closed_at = '')))
       GROUP BY 1, 2`
    )
    .all(ownerId, exceptCustomer, fromIso, toIso);
  const counts = new Map();
  for (const row of rows) {
    counts.set(`${row.day} ${row.hour}`, row.n);
    counts.set(row.day, (counts.get(row.day) || 0) + row.n);
  }
  return counts;
}

export function placesLeft(slots, counts, day, time) {
  const hour = slots.capacity - (counts.get(`${day} ${time.slice(0, 2)}`) || 0);
  const whole = slots.dayCapacity ? slots.dayCapacity - (counts.get(day) || 0) : hour;
  return Math.max(0, Math.min(hour, whole));
}

const HOURS = Array.from({ length: Number(BOOK_UNTIL.slice(0, 2)) - Number(BOOK_FROM.slice(0, 2)) + 1 }, (_, i) =>
  String(Number(BOOK_FROM.slice(0, 2)) + i).padStart(2, "0")
);

// Customers book from tomorrow. Staff can also use the rest of today.
export function openSlots(ownerId, { staff = false, exceptCustomer = 0 } = {}) {
  const slots = slotSettings(ownerId);
  const now = indiaParts();
  const clock = `${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}`;
  const days = [];
  const maxDays = staff ? 12 : 6;
  const counts = slotCounts(ownerId, now.date, addDaysIso(now.date, 21), exceptCustomer);
  for (let i = staff ? 0 : 1; i <= 21 && days.length < maxDays; i += 1) {
    const iso = addDaysIso(now.date, i);
    if (dayClosed(iso, slots)) continue;
    if (i === 0 && clock >= slots.until) continue;
    // A full day is not offered, so the next open day takes its place.
    if (!HOURS.some((hour) => placesLeft(slots, counts, iso, hour))) continue;
    days.push(iso);
  }
  const left = {};
  for (const day of days) {
    for (const hour of HOURS) left[`${day} ${hour}`] = placesLeft(slots, counts, day, hour);
  }
  return { days, from: slots.from, until: slots.until, left, capacity: slots.capacity, dayCapacity: slots.dayCapacity, today: now.date, clock };
}

export function slotProblem(ownerId, date, time, options = {}) {
  const chosen = clockTime(time);
  const slots = slotSettings(ownerId);
  const open = openSlots(ownerId, options);
  const closed = { status: 400, error: "Choose an open day and a time from 9:30 am to 5:00 pm" };
  if (!inBookingHours(chosen) || (date === open.today && chosen <= open.clock)) return closed;
  if (!open.days.includes(date)) {
    const counts = slotCounts(ownerId, date, date, options.exceptCustomer);
    const offered = date >= open.today && date <= (open.days.at(-1) || "") && !dayClosed(date, slots) && (options.staff || date > open.today);
    return offered && !HOURS.some((hour) => placesLeft(slots, counts, date, hour))
      ? { status: 409, error: "That day is full now. Please choose another day." }
      : closed;
  }
  if (!open.left[`${date} ${chosen.slice(0, 2)}`]) return { status: 409, error: "That hour is full now. Please choose another time." };
  return null;
}
