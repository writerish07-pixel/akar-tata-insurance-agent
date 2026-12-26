// What a CRE sees after signing in: only the customers given to them.
import { addDaysIso, todayIso } from "./csv.js";
import { db, getUserSettings, nowIso } from "./db.js";
import { creLeadFigures } from "./cre-leads.js";
import { serviceFigures, UNHAPPY } from "./feedback.js";
import { recentVisit } from "./repeats.js";
import { activeBookingFor, appNow, callbackState, indiaParts, latestBookingFor, markContact } from "./staff-alerts.js";
import { whatsappStatus } from "./whatsapp.js";

// Everything a CRE login may ask the server for. Anything not on these two lists is refused.
const SHARED = [
  ["GET", /^\/api\/(counts|slots|workshop-staff|chats)$/],
  ["GET", /^\/api\/my\/(day|customers|bookings|numbers)$/],
];
const OWN = [
  ["GET", /^\/api\/my\/customers\/(\d+)$/],
  ["GET", /^\/api\/threads\/(\d+)$/],
  ["POST", /^\/api\/threads\/(\d+)\/(?:reply|done)$/],
  ["PATCH", /^\/api\/customers\/(\d+)$/],
  ["POST", /^\/api\/customers\/(\d+)\/(?:call|book|cancel-booking|confirm-booking|arrival|remind)$/],
];

export const isCre = (user) => user.role === "cre";
const teamOf = (user) => (user.team_number_id ? db.prepare("SELECT * FROM team_numbers WHERE id = ?").get(user.team_number_id) : undefined);

// Given by the admin, or holding their latest booking. Once a customer without an open booking
// is given to someone at the desk, they are no longer the CRE's.
function isMine(teamId, customer, last) {
  if (customer.assigned_cre) return customer.assigned_cre === teamId;
  if (!last || last.assigned_team_number_id !== teamId) return false;
  return !customer.assigned_to || (["booked", "confirmed"].includes(last.status) && !last.closed_at);
}

export function creRefusal(user, method, pathname, ownerId) {
  const team = teamOf(user);
  if (!team) return { status: 403, error: "This login is not linked to a CRE. Ask the admin to choose the CRE for it under Users." };
  if (SHARED.some(([verb, path]) => verb === method && path.test(pathname))) return null;
  const id = OWN.map(([verb, path]) => verb === method && pathname.match(path)).find(Boolean)?.[1];
  if (!id) return { status: 403, error: "This is not open to a CRE login" };
  const customer = db.prepare("SELECT * FROM customers WHERE id = ? AND owner_id = ?").get(Number(id), ownerId);
  // The same answer for "someone else's" and "does not exist".
  return customer && isMine(team.id, customer, latestBookingFor(customer.id)) ? null : { status: 404, error: "This customer is not given to you" };
}

const openLead = (teamId, customerId) =>
  db.prepare("SELECT * FROM cre_leads WHERE customer_id = ? AND team_number_id = ? AND closed_at IS NULL ORDER BY id DESC LIMIT 1").get(customerId, teamId);

// A call saved here counts in the same figures as one marked on the CRE's WhatsApp link.
export function noteCreCall(user, customerId, result, note = "") {
  if (!isCre(user)) return;
  const reached = !["no_answer", "wrong_number"].includes(result);
  const lead = openLead(user.team_number_id, customerId);
  if (lead) db.prepare("UPDATE cre_leads SET result = ?, note = ?, result_at = ? WHERE id = ?").run(reached ? "contacted" : "not_contacted", String(note).slice(0, 500), nowIso(), lead.id);
  const booking = activeBookingFor(customerId);
  if (booking && (booking.arrival || "waiting") === "waiting" && result !== "wrong_number") markContact(booking, reached ? "contacted" : "not_contacted");
}

export function createCreDesk(desk) {
  const mine = (ownerId, teamId) => desk.scan(ownerId).filter((item) => isMine(teamId, item.customer, item.last));

  function facts(teamId, item) {
    const id = item.customer.id;
    return {
      call: db.prepare("SELECT * FROM call_logs WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(id),
      lead: openLead(teamId, id),
      bad: db.prepare("SELECT * FROM feedback WHERE customer_id = ? AND rating <= ? AND solved_at IS NULL ORDER BY rated_at DESC LIMIT 1").get(id, UNHAPPY),
      inbound: item.waiting ? db.prepare("SELECT body, created_at FROM messages WHERE id = ?").get(item.chat.last_in) : null,
    };
  }

  // Why this customer needs a call now. Rank decides the order on the page. Null: nothing to do.
  function task(teamId, item) {
    const { call, lead, bad, inbound } = facts(teamId, item);
    const { active, customer } = item;
    const now = indiaParts(appNow());
    const calledSince = (stamp) => Boolean(call && call.created_at >= stamp);
    const calledToday = Boolean(call && indiaParts(new Date(call.created_at)).date === now.date);
    const waiting = active && (active.arrival || "waiting") === "waiting";
    const callback = waiting ? callbackState(active) : null;
    const toConfirm = waiting && active.status === "booked" && active.slot_date >= now.date;
    if (callback?.open && active.contact_status !== "contacted") {
      return callback.due ? { kind: "callback", rank: 0, again: true } : { kind: "later", rank: 6, at: active.callback_next_at };
    }
    if (item.callbackDue) {
      const clock = call?.result === "callback" && call.callback_on === now.date ? call.callback_time || "" : "";
      const early = clock && clock > `${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}`;
      return { kind: early ? "later" : "callback", rank: early ? 6 : 0, clock, again: call?.result !== "callback" };
    }
    if (bad && !calledSince(bad.rated_at)) return { kind: "unhappy", rank: 1, rating: bad.rating, text: bad.comment };
    if (lead && !lead.result && !active) return { kind: "lead", rank: 2, text: inbound?.body || "", reason: lead.reason };
    if (toConfirm) return { kind: "confirm", rank: 3 };
    if (inbound && !calledSince(inbound.created_at)) return { kind: "reply", rank: 4, text: inbound.body };
    if (!active && item.queues.includes("call") && !calledToday) return { kind: item.noShow ? "noshow" : customer.snooze_until ? "callback" : "overdue", rank: 5 };
    return null;
  }

  const rowFor = (item, work) => ({ ...desk.rowFor(item), task: work });

  function calls(items, teamId) {
    return items
      .map((item) => ({ item, work: task(teamId, item) }))
      .filter((row) => row.work)
      .sort((a, b) => a.work.rank - b.work.rank || String(a.item.active?.slot_date || "").localeCompare(String(b.item.active?.slot_date || "")) || (b.item.days ?? 999) - (a.item.days ?? 999));
  }

  const arrivals = (items) =>
    items
      .filter((item) => item.active && item.active.slot_date <= todayIso())
      .sort((a, b) => `${a.active.slot_date} ${a.active.slot_time}`.localeCompare(`${b.active.slot_date} ${b.active.slot_time}`));

  const countsOf = (list, arriving) => ({
    all: list.filter((row) => row.work.kind !== "later").length,
    callback: list.filter((row) => row.work.kind === "callback").length,
    unhappy: list.filter((row) => row.work.kind === "unhappy").length,
    arriving: arriving.filter((item) => item.active.arrival !== "arrived").length,
  });

  function numbers(ownerId, teamId, days) {
    const today = todayIso();
    const first = addDaysIso(today, 1 - days);
    const own = desk.crePerformance(ownerId, first, today).people.find((row) => row.id === teamId) || {};
    const leads = creLeadFigures(ownerId, first, today).find((row) => row.id === teamId) || {};
    const rating = serviceFigures(ownerId, first, today).cres.find((row) => row.id === teamId) || {};
    const pick = (row, ...keys) => Object.fromEntries(keys.map((key) => [key, row[key] || 0]));
    return {
      days,
      from: first,
      bookings: { ...pick(own, "assigned", "connected", "couldNotReach", "notMarked", "confirmed", "arrived", "noShow", "cancelled"), avgCallTatMs: own.avgCallTatMs ?? null },
      leads: pick(leads, "given", "called", "notReached", "notMarked", "booked"),
      rating: { rated: rating.rated || 0, average: rating.average ?? null, unhappy: rating.unhappy || 0 },
    };
  }

  function day(ownerId, team) {
    const items = mine(ownerId, team.id);
    const list = calls(items, team.id);
    const arriving = arrivals(items);
    return {
      date: todayIso(),
      counts: countsOf(list, arriving),
      calls: list.map(({ item, work }) => rowFor(item, work)),
      arriving: arriving.map((item) => ({ ...rowFor(item, null), recent: recentVisit(item.customer.id, item.active.slot_date) })),
      numbers: numbers(ownerId, team.id, 30),
      customers: items.length,
    };
  }

  function record(ownerId, team, id) {
    const customer = db.prepare("SELECT * FROM customers WHERE id = ? AND owner_id = ?").get(id, ownerId);
    const lead = openLead(team.id, id);
    const rated = db.prepare("SELECT rating, comment, solved_at FROM feedback WHERE customer_id = ? AND rated_at IS NOT NULL ORDER BY rated_at DESC LIMIT 1").get(id);
    return {
      ...desk.customerRecord(customer),
      lead: lead ? { by: lead.assigned_by, at: lead.created_at, reason: lead.reason, result: lead.result } : null,
      rating: rated ? { rating: rated.rating, comment: rated.comment, unhappy: rated.rating <= UNHAPPY && !rated.solved_at } : null,
      messages: db.prepare("SELECT body, created_at AS at FROM messages WHERE customer_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 3").all(id).reverse(),
    };
  }

  // Runs after creRefusal has let the request through.
  function handle({ method, url, user, ownerId }) {
    const { pathname, searchParams } = url;
    if (method !== "GET") return null;
    const team = teamOf(user);
    if (pathname === "/api/counts") {
      const items = mine(ownerId, team.id);
      return { counts: { ...countsOf(calls(items, team.id), arrivals(items)), reply: items.filter((item) => item.waiting).length }, whatsapp: { live: whatsappStatus().live }, dealership: getUserSettings(ownerId).dealership };
    }
    if (pathname === "/api/chats") return desk.chats(ownerId, user, searchParams, (item) => isMine(team.id, item.customer, item.last));
    if (pathname === "/api/my/day") return day(ownerId, team);
    if (pathname === "/api/my/numbers") return numbers(ownerId, team.id, [7, 30, 90].includes(Number(searchParams.get("days"))) ? Number(searchParams.get("days")) : 30);
    if (pathname === "/api/my/customers") {
      const query = String(searchParams.get("q") || "").trim();
      const found = mine(ownerId, team.id)
        .filter((item) => desk.matchesText(item.customer, query))
        .sort((a, b) => a.customer.name.localeCompare(b.customer.name));
      const limit = 50 * Math.max(1, Number(searchParams.get("page")) || 1);
      return { total: found.length, rows: found.slice(0, limit).map((item) => rowFor(item, task(team.id, item))) };
    }
    if (pathname === "/api/my/bookings") {
      const rows = mine(ownerId, team.id)
        .filter((item) => item.active)
        .sort((a, b) => `${a.active.slot_date} ${a.active.slot_time}`.localeCompare(`${b.active.slot_date} ${b.active.slot_time}`));
      return { date: todayIso(), rows: rows.map((item) => ({ ...rowFor(item, null), recent: recentVisit(item.customer.id, item.active.slot_date) })) };
    }
    const one = pathname.match(/^\/api\/my\/customers\/(\d+)$/);
    return one ? record(ownerId, team, Number(one[1])) : null;
  }

  return { handle };
}
