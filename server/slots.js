import { addDaysIso, parseDate } from "./csv.js";
import { db, getUserSettings } from "./db.js";
import { indiaParts } from "./staff-alerts.js";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function list(value) {
  return String(value || "").split(/[\s,]+/).filter(Boolean);
}

export function slotSettings(ownerId) {
  const settings = getUserSettings(ownerId);
  const times = [...new Set(list(settings.slotTimes).filter((time) => TIME.test(time)))].sort();
  return {
    times: times.length ? times : ["09:30", "11:00", "15:30"],
    capacity: Math.max(1, Number(settings.slotCapacity) || 3),
    weeklyOff: list(settings.weeklyOff).map(Number),
    closedDates: list(settings.closedDates),
  };
}

export function validSlotSetting(key, value) {
  const items = list(value);
  if (key === "slotTimes") return items.length && items.every((item) => TIME.test(item)) ? "" : "Write booking times like 09:30, 11:00, 15:30";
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
    if (i === 0 && !slots.times.some((time) => time > clock)) continue;
    days.push(iso);
  }
  const counts = days.length ? slotCounts(ownerId, days[0], days.at(-1)) : new Map();
  const taken = [];
  const left = {};
  for (const day of days) {
    for (const time of slots.times) {
      const key = `${day} ${time}`;
      const past = day === now.date && time <= clock;
      left[key] = past ? 0 : Math.max(0, slots.capacity - (counts.get(key) || 0));
      if (!left[key]) taken.push(key);
    }
  }
  return { days, times: slots.times, taken, left, capacity: slots.capacity };
}

export function slotProblem(ownerId, date, time, options) {
  const slots = openSlots(ownerId, options);
  if (!slots.days.includes(date) || !slots.times.includes(time)) return { status: 400, error: "Choose an available day and time" };
  if (slots.taken.includes(`${date} ${time}`)) return { status: 409, error: "That time is full now. Please choose another time." };
  return null;
}
