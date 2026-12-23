import { addDaysIso } from "./csv.js";
import { db, getUserSettings, nowIso } from "./db.js";
import { activeBookingFor, closeNoShow, indiaParts, latestBookingFor } from "./staff-alerts.js";

// Days staff have to mark a visit before the booking is closed as never marked.
const UNMARKED_DAYS = 2;

export function serviceInterval(ownerId) {
  const days = Number(getUserSettings(ownerId).serviceIntervalDays);
  return Number.isFinite(days) && days >= 1 ? days : 180;
}

// Roll the customer on to the next service after a visit. A due date that is already
// well past this visit came from a newer import, so it is kept.
export function recordVisit(customerId, visitIso) {
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
  if (!customer || !visitIso) return;
  const interval = serviceInterval(customer.owner_id);
  const cutoff = addDaysIso(visitIso, Math.floor(interval / 2));
  const keepNext = customer.next_service && customer.next_service > cutoff;
  db.prepare("UPDATE customers SET last_service = ?, next_service = ?, last_visit = ?, snooze_until = NULL, updated_at = ? WHERE id = ?").run(
    customer.last_service > visitIso ? customer.last_service : visitIso,
    keepNext ? customer.next_service : addDaysIso(visitIso, interval),
    visitIso,
    nowIso(),
    customerId
  );
}

// A report exported before the visit was entered still shows the old due date.
export function staleAfterVisit(customer, vehicle) {
  if (!customer || !customer.last_visit) return false;
  if (vehicle.lastService && vehicle.lastService >= customer.last_visit) return false;
  if (!vehicle.nextService) return true;
  return vehicle.nextService <= addDaysIso(customer.last_visit, Math.floor(serviceInterval(customer.owner_id) / 2));
}

// "Arrived" can be corrected all day. The next day the visit is finished: the booking
// closes, so the customer gets reminders and can book again.
export function closeFinishedVisits(today = indiaParts().date) {
  const rows = db
    .prepare(
      `SELECT * FROM bookings
       WHERE arrival = 'arrived' AND status IN ('booked', 'confirmed') AND (closed_at IS NULL OR closed_at = '')`
    )
    .all();
  let closed = 0;
  for (const booking of rows) {
    const visit = booking.arrived_at ? indiaParts(new Date(booking.arrived_at)).date : booking.slot_date;
    if (visit >= today) continue;
    db.prepare("UPDATE bookings SET status = 'completed', closed_at = ? WHERE id = ?").run(nowIso(), booking.id);
    recordVisit(booking.customer_id, visit);
    closed += 1;
  }
  return closed + closeUnmarkedBookings(today);
}

// Nobody said whether the customer came. An open booking would stop their reminders for good.
function closeUnmarkedBookings(today) {
  return Number(
    db
      .prepare(
        `UPDATE bookings SET status = 'lapsed', closed_at = ?, follow_up_reminder_at = NULL
         WHERE COALESCE(arrival, 'waiting') = 'waiting' AND status IN ('booked', 'confirmed')
           AND (closed_at IS NULL OR closed_at = '') AND slot_date <= ?`
      )
      .run(nowIso(), addDaysIso(today, -UNMARKED_DAYS)).changes
  );
}

// The last booking, when it was closed without anyone marking the visit.
export function unmarkedBookingFor(customerId) {
  if (activeBookingFor(customerId)) return null;
  const latest = latestBookingFor(customerId);
  return latest && latest.status === "lapsed" && (latest.arrival || "waiting") === "waiting" ? latest : null;
}

// Staff can still say what happened after the booking was closed as never marked.
export function markLateArrival(booking, arrival) {
  if (arrival === "arrived") {
    db.prepare("UPDATE bookings SET status = 'completed', arrival = 'arrived', arrived_at = ? WHERE id = ?").run(
      new Date(`${booking.slot_date}T${booking.slot_time}:00+05:30`).toISOString(),
      booking.id
    );
    recordVisit(booking.customer_id, booking.slot_date);
  } else {
    db.prepare("UPDATE bookings SET status = ? WHERE id = ?").run(booking.confirmed_at ? "confirmed" : "booked", booking.id);
    closeNoShow(booking);
  }
  return latestBookingFor(booking.customer_id);
}
