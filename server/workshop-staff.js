// Service advisors and mechanics. They have no login: they are names to choose when a car arrives.
import { db, nowIso } from "./db.js";

export const ROLES = { advisor: "service advisor", mechanic: "mechanic" };

const publicPerson = (row) => ({ id: row.id, role: row.role, name: row.name });

export function listWorkshopStaff(ownerId) {
  return db.prepare("SELECT * FROM workshop_staff WHERE owner_id = ? AND active = 1 ORDER BY name COLLATE NOCASE, id").all(ownerId).map(publicPerson);
}

const byName = (ownerId, role, name) =>
  db.prepare("SELECT * FROM workshop_staff WHERE owner_id = ? AND role = ? AND name = ? COLLATE NOCASE ORDER BY active DESC, id").get(ownerId, role, name);

export function addWorkshopStaff(ownerId, body) {
  const role = String(body.role || "");
  const name = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!ROLES[role]) return { error: "Choose service advisor or mechanic", status: 400 };
  if (!name) return { error: "Name is required", status: 400 };
  const same = byName(ownerId, role, name);
  if (same?.active) return { error: `${same.name} is already saved as a ${ROLES[role]}`, status: 409 };
  // Someone who left and came back keeps their old figures.
  if (same) db.prepare("UPDATE workshop_staff SET active = 1, name = ? WHERE id = ?").run(name, same.id);
  else db.prepare("INSERT INTO workshop_staff (owner_id, role, name, created_at) VALUES (?, ?, ?, ?)").run(ownerId, role, name, nowIso());
  return { person: publicPerson(byName(ownerId, role, name)) };
}

export function renameWorkshopStaff(ownerId, id, body) {
  const row = db.prepare("SELECT * FROM workshop_staff WHERE id = ? AND owner_id = ? AND active = 1").get(Number(id), ownerId);
  if (!row) return { error: "Person not found", status: 404 };
  const name = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!name) return { error: "Name is required", status: 400 };
  const same = byName(ownerId, row.role, name);
  if (same && same.id !== row.id) return { error: `${same.name} is already saved, or was saved before, as a ${ROLES[row.role]}`, status: 409 };
  db.prepare("UPDATE workshop_staff SET name = ? WHERE id = ?").run(name, row.id);
  return { person: { ...publicPerson(row), name } };
}

// Kept in the database, so the cars they worked on still show their name.
export function removeWorkshopStaff(ownerId, id) {
  const changed = db.prepare("UPDATE workshop_staff SET active = 0 WHERE id = ? AND owner_id = ? AND active = 1").run(Number(id), ownerId).changes;
  return changed ? { ok: true } : { error: "Person not found", status: 404 };
}

// Both people are required for "arrived". A list nobody has filled in yet cannot be asked for,
// otherwise no car could be marked as arrived at all. The dashboard tells the admin to fill it.
export function chosenStaff(ownerId, body = {}) {
  const people = listWorkshopStaff(ownerId);
  const chosen = {};
  for (const role of Object.keys(ROLES)) {
    const list = people.filter((row) => row.role === role);
    if (!list.length) continue;
    chosen[role] = list.find((row) => row.id === Number(body[`${role}Id`]));
    if (!chosen[role]) return { error: `Choose the ${ROLES[role]} who attended this car`, needsStaff: true };
  }
  return { chosen };
}

export function saveChosenStaff(bookingId, { advisor, mechanic } = {}) {
  db.prepare("UPDATE bookings SET advisor_id = ?, advisor_name = ?, mechanic_id = ?, mechanic_name = ? WHERE id = ?").run(
    advisor?.id ?? null,
    advisor?.name ?? "",
    mechanic?.id ?? null,
    mechanic?.name ?? "",
    bookingId
  );
}
