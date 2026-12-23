import { addDaysIso } from "./csv.js";
import { db, getUserSettings, nowIso } from "./db.js";
import { indiaParts } from "./staff-alerts.js";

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
  return closed;
}
