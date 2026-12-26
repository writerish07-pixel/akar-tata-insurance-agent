// A car that comes back soon after a visit. It counts against the people who worked on the earlier visit.
import { addDaysIso } from "./csv.js";
import { db } from "./db.js";

export const REPEAT_DAYS = 30;

const EARLIER = `SELECT x.id FROM bookings x WHERE x.customer_id = b.customer_id AND x.arrival = 'arrived' AND x.slot_date < b.slot_date
  ORDER BY x.slot_date DESC, x.id DESC LIMIT 1`;

// Counted in the period the car came back, so a finished month never changes later.
export function repeatVisits(ownerId, first, last) {
  return db
    .prepare(
      `SELECT b.id, b.customer_id, b.slot_date AS back, b.repeat_cleared_by, p.slot_date AS visit, p.advisor_id, p.mechanic_id,
         COALESCE(a.name, p.advisor_name) AS advisor, COALESCE(m.name, p.mechanic_name) AS mechanic,
         CAST(julianday(b.slot_date) - julianday(p.slot_date) AS INTEGER) AS days, c.name, c.model, c.registration
       FROM bookings b JOIN customers c ON c.id = b.customer_id JOIN bookings p ON p.id = (${EARLIER})
       LEFT JOIN workshop_staff a ON a.id = p.advisor_id LEFT JOIN workshop_staff m ON m.id = p.mechanic_id
       WHERE c.owner_id = ? AND b.arrival = 'arrived' AND b.slot_date BETWEEN ? AND ? AND p.slot_date >= date(b.slot_date, '-${REPEAT_DAYS} days')
       ORDER BY b.slot_date DESC, b.id DESC`
    )
    .all(ownerId, first, last)
    .map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      name: row.name,
      model: row.model,
      registration: row.registration,
      visit: row.visit,
      back: row.back,
      days: row.days,
      advisorId: row.advisor_id,
      mechanicId: row.mechanic_id,
      advisor: row.advisor || "",
      mechanic: row.mechanic || "",
      clearedBy: row.repeat_cleared_by || "",
    }));
}

// For a car that is booked or has just come: was it here in the last 30 days, and who worked on it?
export function recentVisit(customerId, date) {
  const row = db
    .prepare(
      `SELECT b.slot_date, COALESCE(a.name, b.advisor_name) AS advisor, COALESCE(m.name, b.mechanic_name) AS mechanic
       FROM bookings b LEFT JOIN workshop_staff a ON a.id = b.advisor_id LEFT JOIN workshop_staff m ON m.id = b.mechanic_id
       WHERE b.customer_id = ? AND b.arrival = 'arrived' AND b.slot_date < ? AND b.slot_date >= ? ORDER BY b.slot_date DESC, b.id DESC LIMIT 1`
    )
    .get(customerId, date, addDaysIso(date, -REPEAT_DAYS));
  return row
    ? { date: row.slot_date, days: Math.round((Date.parse(date) - Date.parse(row.slot_date)) / 86400000), advisor: row.advisor || "", mechanic: row.mechanic || "" }
    : null;
}

// The admin can say the car came for something else. It then stops counting against anyone.
export function clearRepeat(ownerId, bookingId, by) {
  return (
    db
      .prepare("UPDATE bookings SET repeat_cleared_by = ? WHERE id = ? AND arrival = 'arrived' AND customer_id IN (SELECT id FROM customers WHERE owner_id = ?)")
      .run(by, Number(bookingId), ownerId).changes > 0
  );
}
