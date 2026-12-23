import { db, getSetting, setSetting, transaction } from "./db.js";

// Every account works on one workshop. The owner id is a data key: once chosen it stays the same,
// so disabling or deleting the first admin never hides the customers.
function moveCustomers(ownerId) {
  const others = db.prepare("SELECT * FROM customers WHERE owner_id != ? AND source != 'sample'").all(ownerId);
  for (const row of others) {
    const kept = db.prepare("SELECT * FROM customers WHERE owner_id = ? AND chassis = ?").get(ownerId, row.chassis);
    if (!kept) {
      db.prepare("UPDATE customers SET owner_id = ? WHERE id = ?").run(ownerId, row.id);
      continue;
    }
    for (const table of ["messages", "bookings", "booking_tokens", "staff_alert_log"]) {
      db.prepare(`UPDATE ${table} SET customer_id = ? WHERE customer_id = ?`).run(kept.id, row.id);
    }
    db.prepare(
      `INSERT OR IGNORE INTO due_reminder_sends (customer_id, due_date, template_name, sent_at)
       SELECT ?, due_date, template_name, sent_at FROM due_reminder_sends WHERE customer_id = ?`
    ).run(kept.id, row.id);
  }
  db.prepare("UPDATE campaigns SET owner_id = ? WHERE owner_id != ? AND status = 'sent'").run(ownerId, ownerId);
}

export function workshopOwnerId() {
  const saved = Number(getSetting("workshopOwnerId") || 0);
  if (saved) return saved;
  const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1").get();
  if (!admin) return 0;
  transaction(() => {
    moveCustomers(admin.id);
    setSetting("workshopOwnerId", admin.id);
  });
  return admin.id;
}
