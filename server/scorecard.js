// One month of figures for every CRE, service advisor and mechanic, beside the month before.
import { addDaysIso, todayIso } from "./csv.js";
import { db } from "./db.js";
import { creLeadFigures } from "./cre-leads.js";
import { serviceFigures } from "./feedback.js";

const monthOf = (iso) => iso.slice(0, 7);
const before = (month) => monthOf(addDaysIso(`${month}-01`, -1));
const lastDay = (month) => addDaysIso(`${monthOf(addDaysIso(`${month}-01`, 31))}-01`, -1);

function figures(ownerId, month, crePerformance) {
  const first = `${month}-01`;
  const last = lastDay(month) < todayIso() ? lastDay(month) : todayIso();
  const service = serviceFigures(ownerId, first, last);
  const people = new Map();
  const person = (id, name) => {
    const key = id || `gone:${name}`;
    if (!people.has(key)) people.set(key, { id: id || 0, name, given: 0, connected: 0, confirmed: 0, arrived: 0, noShow: 0, avgCallTatMs: null, leads: 0, leadsCalled: 0, leadsBooked: 0, rated: 0, average: null, unhappy: 0 });
    return people.get(key);
  };
  for (const row of crePerformance(ownerId, first, last).people) {
    Object.assign(person(row.id, row.name || row.mobile), { given: row.assigned, connected: row.connected, confirmed: row.confirmed, arrived: row.arrived, noShow: row.noShow, avgCallTatMs: row.avgCallTatMs });
  }
  for (const row of creLeadFigures(ownerId, first, last)) Object.assign(person(row.id, row.name), { leads: row.given, leadsCalled: row.called, leadsBooked: row.booked });
  for (const row of service.cres) Object.assign(person(row.id, row.name), { rated: row.rated, average: row.average, unhappy: row.unhappy });
  return {
    from: first,
    to: last,
    cars: service.cars,
    rated: service.rated,
    average: service.average,
    cameBack: service.repeats.filter((row) => !row.clearedBy).length,
    cres: [...people.values()].sort((a, b) => b.given + b.leads - a.given - a.leads || a.name.localeCompare(b.name)),
    advisors: service.advisors,
    mechanics: service.mechanics,
  };
}

export function scorecard(ownerId, wanted, crePerformance) {
  const now = monthOf(todayIso());
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(wanted || "") && wanted <= now ? wanted : now;
  const oldest = db
    .prepare("SELECT MIN(date(b.created_at, '+330 minutes')) AS day FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE c.owner_id = ?")
    .get(ownerId).day;
  const months = [now];
  while (months.length < 24 && oldest && months.at(-1) > monthOf(oldest)) months.push(before(months.at(-1)));
  return { month, months, running: month === now, now: figures(ownerId, month, crePerformance), before: { month: before(month), ...figures(ownerId, before(month), crePerformance) } };
}
