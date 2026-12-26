import { addDaysIso, diffDays, parseDate, toIso, todayIso } from "./csv.js";
import { db, forgetStop, getUserSettings, nowIso, rememberStop, transaction } from "./db.js";
import { clockTime, dayClosed, openSlots, placesLeft, slotCounts, slotProblem, slotSettings } from "./slots.js";
import { activeBookingFor, appNow, failedTeamAlerts, giveBookingTo, indiaParts, listTeamNumbers } from "./staff-alerts.js";
import { slotDateTime } from "./templates.js";
import { recordVisit } from "./visits.js";
import { closeLeads, creLeadFigures, creStatus, giveToCre } from "./cre-leads.js";
import { isCre, noteCreCall } from "./cre-desk.js";
import { clearRepeat, recentVisit } from "./repeats.js";
import { scorecard } from "./scorecard.js";
import { FEEDBACK_TEMPLATE, serviceFigures, solveFeedback } from "./feedback.js";
import { whatsappStatus } from "./whatsapp.js";

const QUEUES = ["reply", "confirm", "arriving", "call", "failed"];
const CALL_RESULTS = {
  booked: "Booked on the call",
  callback: "Asked to be called later",
  no_answer: "No answer",
  talked: "Spoke to the customer",
  serviced_elsewhere: "Serviced elsewhere",
  wrong_number: "Wrong number",
  stop: "Asked for no more messages",
};
const DROPPED = "('cancelled', 'moved', 'lapsed')";
const PAGE_SIZE = 50;
const CUSTOMER_TABLES = ["messages", "bookings", "booking_tokens", "staff_alert_log", "due_reminder_sends", "reminder_attempts", "call_logs", "thread_reads", "cre_leads", "feedback"];

function deleteCustomer(customerId) {
  transaction(() => {
    const customer = db.prepare("SELECT owner_id, mobile, opted_out FROM customers WHERE id = ?").get(customerId);
    if (customer?.opted_out) rememberStop(customer.owner_id, customer.mobile);
    for (const table of CUSTOMER_TABLES) {
      db.prepare(`DELETE FROM ${table} WHERE customer_id = ?`).run(customerId);
    }
    db.prepare("DELETE FROM customers WHERE id = ?").run(customerId);
  });
}

const plain = (text) => String(text || "").trim().toLowerCase().replace(/[.!।]+$/, "");
export const isStopText = (text) => /^(stop|unsubscribe|stop (messages?|msg)|band karo|बंद|बंद (करो|करें)|रोको)$/.test(plain(text));
export const isStartText = (text) => /^(start|शुरू|शुरू (करो|करें))$/.test(plain(text));

export function bookingClosedByCustomer(bookingId, status) {
  db.prepare("UPDATE bookings SET status = ?, closed_at = ?, follow_up_reminder_at = NULL WHERE id = ?").run(status, nowIso(), bookingId);
}

function fail(status, error) {
  return { status, body: { error } };
}

function group(rows, key) {
  return Object.fromEntries(rows.map((row) => [row[key], row.n]));
}

export function createDesk(app) {
  // A slot from an earlier day that nobody marked must not lock the customer out of booking again.
  function currentBooking(customerId) {
    const booking = activeBookingFor(customerId);
    if (!booking) return null;
    if (booking.slot_date < todayIso() && (booking.arrival || "waiting") === "waiting") return null;
    return booking;
  }

  function customerCanChange(booking) {
    return (booking.arrival || "waiting") === "waiting" && appNow() < slotDateTime(booking.slot_date, booking.slot_time);
  }

  function insertBooking(customerId, { date, time, transport = "drive", confirmed = false }) {
    const old = activeBookingFor(customerId);
    if (old) bookingClosedByCustomer(old.id, old.slot_date < todayIso() ? "lapsed" : "moved");
    db.prepare("UPDATE customers SET snooze_until = NULL WHERE id = ?").run(customerId);
    const stamp = nowIso();
    const inserted = db
      .prepare(
        `INSERT INTO bookings (customer_id, slot_date, slot_time, status, arrival, transport, created_at, confirmed_at)
         VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?)`
      )
      .run(customerId, date, time, confirmed ? "confirmed" : "booked", transport, stamp, confirmed ? stamp : null);
    return Number(inserted.lastInsertRowid);
  }

  // One pass over the list with everything the screens filter on, without a query per customer.
  function scan(ownerId) {
    const settings = getUserSettings(ownerId);
    const interval = Number(settings.serviceIntervalDays || 180);
    const windowDays = Number(settings.reminderWindowDays || 30);
    const today = todayIso();
    const latest = new Map(
      db
        .prepare(
          `SELECT b.* FROM bookings b JOIN (SELECT MAX(id) AS id FROM bookings GROUP BY customer_id) m ON m.id = b.id`
        )
        .all()
        .map((row) => [row.customer_id, row])
    );
    const talk = new Map(
      db
        .prepare(
          `SELECT customer_id,
             MAX(CASE WHEN direction = 'in' AND booking_token IS NULL THEN id END) AS last_in,
             MAX(CASE WHEN direction = 'out' AND template_name IS NULL AND status != 'failed' THEN id END) AS last_reply,
             MAX(CASE WHEN direction = 'out' THEN id END) AS last_out,
             MAX(id) AS last_id
           FROM messages GROUP BY customer_id`
        )
        .all()
        .map((row) => [row.customer_id, row])
    );
    const failed = new Set(
      db
        .prepare("SELECT id FROM messages WHERE direction = 'out' AND status = 'failed' AND created_at >= ?")
        .all(new Date(Date.now() - 14 * 86400000).toISOString())
        .map((row) => row.id)
    );
    const oldest = db
      .prepare("SELECT MIN(id) AS id FROM messages WHERE created_at >= ?")
      .get(new Date(Date.now() - 30 * 86400000).toISOString()).id;
    return db
      .prepare("SELECT * FROM customers WHERE owner_id = ?")
      .all(ownerId)
      .map((customer) => {
        const last = latest.get(customer.id);
        const active = last && ["booked", "confirmed"].includes(last.status) && !last.closed_at ? last : null;
        const noShow = !active && last && last.arrival === "not_arrived" ? last : null;
        const dueDate = app.dueDateFor(customer, interval);
        const days = dueDate ? diffDays(today, dueDate) : null;
        const chat = talk.get(customer.id) || {};
        let status = "later";
        if (active) status = active.status;
        else if (days == null) status = "nodate";
        else if (days < 0) status = "overdue";
        else if (days <= windowDays) status = "due";

        const queues = [];
        const waiting = Boolean(chat.last_in && oldest && chat.last_in >= oldest && chat.last_in > Math.max(chat.last_reply || 0, customer.chat_done_id || 0));
        if (waiting) queues.push("reply");
        if (active && active.status === "booked" && active.slot_date >= today && active.arrival !== "arrived") queues.push("confirm");
        if (active && Number(active.callback_open) === 1 && active.contact_status !== "contacted") queues.push("call");
        if (active && active.arrival !== "arrived" && active.slot_date <= today) queues.push("arriving");
        const snoozed = customer.snooze_until && customer.snooze_until > today;
        // Closed without anyone saying whether they came. Shown for two weeks, or until it is known.
        const unmarked = !active && last && last.status === "lapsed" && last.arrival !== "arrived" && last.arrival !== "not_arrived" &&
          last.slot_date >= addDaysIso(today, -14) && (customer.last_service || "") < last.slot_date ? last : null;
        const callable = !active && customer.mobile && !customer.mobile_bad && !snoozed;
        const callbackDue = Boolean(callable && customer.snooze_until);
        if (callable && (callbackDue || noShow || unmarked || status === "overdue")) queues.push("call");
        if (chat.last_out && failed.has(chat.last_out) && chat.last_out > (customer.failed_done_id || 0)) queues.push("failed");
        return { customer, last, active, noShow, dueDate, days, status, chat, waiting, callbackDue, queues };
      });
  }

  function rowFor(item) {
    const row = app.decorateCustomer(item.customer);
    const lastIn = item.waiting ? db.prepare("SELECT body, created_at FROM messages WHERE id = ?").get(item.chat.last_in) : null;
    const problem = item.queues.includes("failed") ? db.prepare("SELECT error, template_name, created_at FROM messages WHERE id = ?").get(item.chat.last_out) : null;
    const call = db.prepare("SELECT * FROM call_logs WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(item.customer.id);
    return {
      ...row,
      queues: item.queues,
      callbackDue: item.callbackDue,
      lastInbound: lastIn ? { body: lastIn.body, at: lastIn.created_at } : null,
      sendProblem: problem ? { error: problem.error || "WhatsApp could not deliver it", templateName: problem.template_name || "", at: problem.created_at } : null,
      lastCall: call ? { result: call.result, label: CALL_RESULTS[call.result] || call.result, by: call.user_name, at: call.created_at, callbackTime: call.callback_time || "" } : null,
    };
  }

  function counts(items) {
    const totals = { all: items.filter((item) => item.queues.length).length };
    for (const queue of QUEUES) totals[queue] = items.filter((item) => item.queues.includes(queue)).length;
    return totals;
  }

  function urgency(item) {
    const first = Math.min(...item.queues.map((queue) => QUEUES.indexOf(queue)));
    if (item.queues.includes("reply")) return [0, -item.chat.last_in];
    if (item.active) return [first, 0, `${item.active.slot_date} ${item.active.slot_time}`];
    // Callbacks promised for today, then no-shows, then the most recently overdue, who are easiest to win back.
    return [first, item.callbackDue ? -2 : item.noShow ? -1 : -(item.days || 0)];
  }

  function matchesText(customer, query) {
    if (!query) return true;
    const text = query.toLowerCase();
    const squeezed = text.replace(/[\s-]/g, "");
    return (
      String(customer.name).toLowerCase().includes(text) ||
      String(customer.model).toLowerCase().includes(text) ||
      [customer.mobile, customer.registration, customer.chassis].some((value) =>
        String(value || "").toLowerCase().replace(/[\s-]/g, "").includes(squeezed)
      )
    );
  }

  function compare(left, right) {
    for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
      if ((left[i] ?? "") < (right[i] ?? "")) return -1;
      if ((left[i] ?? "") > (right[i] ?? "")) return 1;
    }
    return 0;
  }

  function today(ownerId, params) {
    const items = scan(ownerId);
    const queue = QUEUES.includes(params.get("queue")) ? params.get("queue") : "all";
    const query = String(params.get("q") || "").trim();
    // Searching looks through every customer, not only those with work waiting.
    const picked = items
      .filter((item) => (query ? matchesText(item.customer, query) : queue === "all" ? item.queues.length : item.queues.includes(queue)))
      .map((item) => ({ item, key: item.queues.length ? urgency(item) : [9] }))
      .sort((a, b) => compare(a.key, b.key));
    const page = Math.max(1, Number(params.get("page")) || 1);
    const rows = picked.slice(0, page * PAGE_SIZE).map(({ item }) => rowFor(item));
    return { counts: counts(items), rows, total: picked.length, date: todayIso(), customers: items.length, teamFailed: failedTeamAlerts(ownerId) };
  }

  const STATUS_FILTERS = {
    all: () => true,
    overdue: (item) => item.status === "overdue",
    due: (item) => item.status === "due",
    booked: (item) => Boolean(item.active),
    noshow: (item) => Boolean(item.noShow),
    later: (item) => item.status === "later",
    nodate: (item) => item.status === "nodate",
    problem: (item) => !item.customer.mobile || item.customer.mobile_bad || item.customer.opted_out,
  };

  function customers(ownerId, params) {
    const items = scan(ownerId);
    const status = STATUS_FILTERS[params.get("status")] ? params.get("status") : "all";
    const query = String(params.get("q") || "").trim();
    const found = items
      .filter((item) => STATUS_FILTERS[status](item) && matchesText(item.customer, query))
      .sort((a, b) =>
        status === "all" || query
          ? a.customer.name.localeCompare(b.customer.name)
          : String(a.dueDate).localeCompare(String(b.dueDate))
      );
    const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
    const page = Math.min(pages, Math.max(1, Number(params.get("page")) || 1));
    return {
      rows: found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(rowFor),
      total: found.length,
      page,
      pages,
      counts: Object.fromEntries(Object.entries(STATUS_FILTERS).map(([key, test]) => [key, items.filter(test).length])),
    };
  }

  function history(customer) {
    const events = [];
    for (const call of db.prepare("SELECT * FROM call_logs WHERE customer_id = ? ORDER BY id DESC LIMIT 15").all(customer.id)) {
      const later = call.callback_on ? ` for ${call.callback_on}${call.callback_time ? ` at ${call.callback_time}` : ""}` : "";
      events.push({ at: call.created_at, kind: "call", text: `${CALL_RESULTS[call.result] || call.result}${later}`, by: call.user_name, note: call.note });
    }
    for (const row of db.prepare("SELECT * FROM bookings WHERE customer_id = ? ORDER BY id DESC LIMIT 15").all(customer.id)) {
      const slot = `${row.slot_date} ${row.slot_time}`;
      events.push({ at: row.created_at, kind: "booking", text: "Booked for", slot });
      const people = [row.advisor_name && `Advisor ${row.advisor_name}`, row.mechanic_name && `mechanic ${row.mechanic_name}`].filter(Boolean).join(", ");
      if (row.arrival === "arrived") events.push({ at: row.arrived_at || row.closed_at || row.created_at, kind: "booking", text: "Arrived for", slot, note: people });
      if (row.arrival === "not_arrived") events.push({ at: row.closed_at || row.created_at, kind: "booking", text: "Did not come for", slot });
      if (row.status === "cancelled") events.push({ at: row.closed_at, kind: "booking", text: "Cancelled", slot });
    }
    for (const row of db
      .prepare("SELECT * FROM messages WHERE customer_id = ? AND direction = 'out' AND template_name IS NOT NULL ORDER BY id DESC LIMIT 15")
      .all(customer.id)) {
      events.push({ at: row.created_at, kind: "message", text: "WhatsApp", templateName: row.template_name, status: row.status, error: row.error || "" });
    }
    return events.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 20);
  }

  function staffNames() {
    return db.prepare("SELECT id, user_id AS name FROM users WHERE active = 1 AND role != 'cre' ORDER BY user_id").all();
  }

  function chatDetails(customer) {
    const assigned = customer.assigned_to ? db.prepare("SELECT user_id FROM users WHERE id = ?").get(customer.assigned_to) : null;
    return {
      assignedTo: assigned ? customer.assigned_to : null,
      assignedName: assigned ? assigned.user_id : "",
      cre: creStatus(customer),
      note: customer.note || "",
      noteBy: customer.note_by || "",
      noteAt: customer.note_at || "",
      language: customer.language || "",
    };
  }

  function customerRecord(customer) {
    const current = currentBooking(customer.id);
    return {
      recent: current ? recentVisit(customer.id, current.slot_date) : null,
      customer: {
        ...app.decorateCustomer(customer),
        warrantyEnd: customer.warranty_end || "",
        extendedEnd: customer.extended_end || "",
      },
      ...chatDetails(customer),
      history: history(customer),
    };
  }

  // A CRE gets the same page with only their own customers in it, and nobody to assign to.
  function chats(ownerId, user, params, isOwn = () => true) {
    const items = scan(ownerId).filter((item) => item.chat.last_id && isOwn(item));
    const view = ["waiting", "mine", "all"].includes(params.get("view")) ? params.get("view") : "waiting";
    const query = String(params.get("q") || "").trim();
    const tests = {
      waiting: (item) => item.waiting,
      mine: (item) => item.customer.assigned_to === user.id,
      all: () => true,
    };
    const names = new Map(staffNames().map((row) => [row.id, row.name]));
    const cres = listTeamNumbers(ownerId).map(({ id, name }) => ({ id, name }));
    const creNames = new Map(cres.map((row) => [row.id, row.name]));
    const read = new Map(db.prepare("SELECT * FROM thread_reads").all().map((row) => [row.customer_id, row.last_read_id]));
    return {
      counts: Object.fromEntries(Object.entries(tests).map(([key, test]) => [key, items.filter(test).length])),
      chats: items
        .filter((item) => (query ? matchesText(item.customer, query) : tests[view](item)))
        .sort((a, b) => b.chat.last_id - a.chat.last_id)
        .slice(0, 100)
        .map((item) => {
          const last = db.prepare("SELECT * FROM messages WHERE id = ?").get(item.chat.last_id);
          return {
            id: item.customer.id,
            name: item.customer.name,
            registration: item.customer.registration,
            model: item.customer.model,
            preview: last.body,
            lastDir: last.direction,
            lastStatus: last.status,
            lastAt: last.created_at,
            waiting: item.waiting,
            unread: Boolean(item.chat.last_in && item.chat.last_in > (read.get(item.customer.id) || 0)),
            assignedTo: item.customer.assigned_to,
            assignedName: names.get(item.customer.assigned_to) || creNames.get(item.customer.assigned_cre) || "",
            booking: app.publicBooking(item.active),
          };
        }),
      staff: isCre(user) ? [] : staffNames(),
      cres: isCre(user) ? [] : cres,
      whatsapp: whatsappStatus(),
    };
  }

  function week(ownerId, params) {
    const wanted = parseDate(params.get("from")) ? params.get("from") : todayIso();
    const weekday = (new Date(`${wanted}T00:00:00Z`).getUTCDay() + 6) % 7;
    const from = addDaysIso(wanted, -weekday);
    const to = addDaysIso(from, 6);
    const slots = slotSettings(ownerId);
    const used = slotCounts(ownerId, from, to);
    const rows = db
      .prepare(
        `SELECT b.*, c.name, c.registration, c.model, c.mobile FROM bookings b JOIN customers c ON c.id = b.customer_id
         WHERE c.owner_id = ? AND b.slot_date BETWEEN ? AND ? AND b.status NOT IN ${DROPPED}
         ORDER BY b.slot_date, b.slot_time, b.id`
      )
      .all(ownerId, from, to);
    return {
      from,
      to,
      today: todayIso(),
      times: [...new Set(rows.map((row) => row.slot_time))].sort(),
      bookFrom: slots.from,
      bookUntil: slots.until,
      capacity: slots.capacity,
      dayCapacity: slots.dayCapacity,
      days: Array.from({ length: 7 }, (_, i) => {
        const date = addDaysIso(from, i);
        const times = [...new Set(rows.filter((row) => row.slot_date === date).map((row) => row.slot_time))];
        return {
          date,
          closed: dayClosed(date, slots),
          left: Object.fromEntries(times.map((time) => [time, placesLeft(slots, used, date, time)])),
          bookings: rows
            .filter((row) => row.slot_date === date)
            .map((row) => ({
              ...app.publicBooking(row),
              customerId: row.customer_id,
              name: row.name,
              registration: row.registration,
              model: row.model,
              mobile: row.mobile,
              recent: row.arrival === "not_arrived" ? null : recentVisit(row.customer_id, row.slot_date),
              confirmationStatus: row.confirmation_status || "",
              confirmationSent: Boolean(row.confirmation_sent_at),
            })),
        };
      }),
    };
  }

  function msBetween(from, to) {
    const start = Date.parse(from);
    const end = Date.parse(to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
    return end - start;
  }

  function averageMs(values) {
    const known = values.filter((value) => value != null);
    if (!known.length) return null;
    return Math.round(known.reduce((sum, value) => sum + value, 0) / known.length);
  }

  function crePerformance(ownerId, first, last = "9999-12-31") {
    const rows = db
      .prepare(
        `SELECT b.*, c.name AS customer_name
         FROM bookings b JOIN customers c ON c.id = b.customer_id
         WHERE c.owner_id = ? AND b.status != 'moved'
           AND date(b.created_at, '+330 minutes') BETWEEN ? AND ?
           AND (b.assigned_name != '' OR b.assigned_mobile != '')
         ORDER BY b.id DESC`
      )
      .all(ownerId, first, last);
    const groups = new Map();
    const leads = [];
    for (const booking of rows) {
      const alertAt =
        db
          .prepare(
            `SELECT created_at FROM staff_alert_log
             WHERE booking_id = ? AND kind = 'booking' AND status IN ('sent', 'recorded')
             ORDER BY mobile = ? DESC, id LIMIT 1`
          )
          .get(booking.id, booking.assigned_mobile || "")?.created_at || "";
      const callTatMs = booking.contacted_at && alertAt ? msBetween(alertAt, booking.contacted_at) : null;
      const confirmAt = booking.confirmation_sent_at || booking.confirmed_at || "";
      const confirmTatMs = confirmAt && alertAt ? msBetween(alertAt, confirmAt) : null;
      const key = `${booking.assigned_team_number_id || ""}:${booking.assigned_mobile || booking.assigned_name}`;
      if (!groups.has(key)) {
        groups.set(key, {
          id: booking.assigned_team_number_id || null,
          name: booking.assigned_name || "",
          mobile: booking.assigned_mobile || "",
          assigned: 0,
          connected: 0,
          couldNotReach: 0,
          notMarked: 0,
          confirmed: 0,
          arrived: 0,
          noShow: 0,
          cancelled: 0,
          callTats: [],
          confirmTats: [],
        });
      }
      const group = groups.get(key);
      group.assigned += 1;
      if (booking.contact_status === "contacted") group.connected += 1;
      else if (booking.contact_status === "not_contacted") group.couldNotReach += 1;
      else group.notMarked += 1;
      if (booking.status === "confirmed" || booking.confirmed_at) group.confirmed += 1;
      if (booking.arrival === "arrived") group.arrived += 1;
      if (booking.arrival === "not_arrived") group.noShow += 1;
      if (booking.status === "cancelled") group.cancelled += 1;
      group.callTats.push(callTatMs);
      group.confirmTats.push(confirmTatMs);
      leads.push({
        bookingId: booking.id,
        customerId: booking.customer_id,
        name: booking.customer_name,
        creName: booking.assigned_name || "",
        creMobile: booking.assigned_mobile || "",
        slotDate: booking.slot_date,
        slotTime: booking.slot_time,
        alertAt,
        contactedAt: booking.contacted_at || "",
        confirmedAt: confirmAt,
        contactStatus: booking.contact_status || "",
        arrival: booking.arrival || "waiting",
        status: booking.status,
        callTatMs,
        confirmTatMs,
      });
    }
    return {
      people: [...groups.values()]
        .map((group) => {
          const markedVisits = group.arrived + group.noShow;
          return {
            id: group.id,
            name: group.name,
            mobile: group.mobile,
            assigned: group.assigned,
            connected: group.connected,
            couldNotReach: group.couldNotReach,
            notMarked: group.notMarked,
            confirmed: group.confirmed,
            arrived: group.arrived,
            noShow: group.noShow,
            cancelled: group.cancelled,
            connectedRate: group.assigned ? Math.round((group.connected / group.assigned) * 100) : 0,
            confirmedRate: group.assigned ? Math.round((group.confirmed / group.assigned) * 100) : 0,
            showUpRate: markedVisits ? Math.round((group.arrived / markedVisits) * 100) : 0,
            avgCallTatMs: averageMs(group.callTats),
            avgConfirmTatMs: averageMs(group.confirmTats),
          };
        })
        .sort((a, b) => b.assigned - a.assigned || a.name.localeCompare(b.name)),
      leads: leads.slice(0, 40),
    };
  }

  function reports(ownerId, params) {
    const days = [7, 30, 90].includes(Number(params.get("days"))) ? Number(params.get("days")) : 30;
    const today = todayIso();
    const first = addDaysIso(today, 1 - days);
    // Stored times are UTC. A day on this page is a day in India.
    const day = (column) => `date(${column}, '+330 minutes')`;
    const mine = "customer_id IN (SELECT id FROM customers WHERE owner_id = ?)";
    const range = [ownerId, first];
    const due = `m.template_name IS NOT NULL AND m.template_name NOT LIKE 'booking%' AND m.template_name NOT LIKE 'service_booking%' AND m.template_name != '${FEEDBACK_TEMPLATE}'`;
    const reminders = db
      .prepare(
        `SELECT ${day("m.created_at")} AS day, m.status, COUNT(*) AS n FROM messages m
         WHERE m.${mine} AND m.direction = 'out' AND ${due} AND ${day("m.created_at")} >= ? GROUP BY 1, 2`
      )
      .all(...range);
    const booked = db
      .prepare(`SELECT ${day("created_at")} AS day, COUNT(*) AS n FROM bookings WHERE ${mine} AND status != 'moved' AND ${day("created_at")} >= ? GROUP BY 1`)
      .all(...range);
    const visits = db
      .prepare(
        `SELECT
           SUM(arrival = 'arrived') AS arrived,
           SUM(arrival = 'not_arrived') AS noShow,
           SUM(status = 'cancelled') AS cancelled,
           SUM(arrival = 'waiting' AND status IN ('booked', 'confirmed', 'lapsed')) AS unmarked,
           COUNT(*) AS total
         FROM bookings WHERE ${mine} AND status != 'moved' AND slot_date BETWEEN ? AND ?`
      )
      .get(ownerId, first, today);
    const reached = db
      .prepare(
        `SELECT COUNT(DISTINCT m.customer_id) AS people,
           COUNT(DISTINCT CASE WHEN EXISTS (
             SELECT 1 FROM bookings b WHERE b.customer_id = m.customer_id AND b.created_at >= m.created_at
           ) THEN m.customer_id END) AS booked
         FROM messages m WHERE m.${mine} AND m.direction = 'out' AND m.status != 'failed' AND ${due} AND ${day("m.created_at")} >= ?`
      )
      .get(...range);
    const templates = db
      .prepare(
        `SELECT m.template_name AS name, SUM(m.status != 'failed') AS sent, SUM(m.status = 'failed') AS failed,
           SUM(m.status IN ('delivered', 'read')) AS delivered, SUM(m.status = 'read') AS read
         FROM messages m WHERE m.${mine} AND m.direction = 'out' AND m.template_name IS NOT NULL AND ${day("m.created_at")} >= ?
         GROUP BY 1 ORDER BY 2 DESC`
      )
      .all(...range);
    const calls = db
      .prepare(`SELECT result, COUNT(*) AS n FROM call_logs WHERE ${mine} AND ${day("created_at")} >= ? GROUP BY 1`)
      .all(...range);
    const people = db
      .prepare(
        `SELECT user_name AS name, COUNT(*) AS calls, SUM(result = 'booked') AS booked FROM call_logs
         WHERE ${mine} AND ${day("created_at")} >= ? GROUP BY 1 ORDER BY 2 DESC`
      )
      .all(...range);
    const cre = crePerformance(ownerId, first);
    const sentByDay = group(
      Object.values(
        reminders
          .filter((row) => row.status !== "failed")
          .reduce((sum, row) => ({ ...sum, [row.day]: { day: row.day, n: ((sum[row.day] && sum[row.day].n) || 0) + row.n } }), {})
      ),
      "day"
    );
    const bookedByDay = group(booked, "day");
    const items = scan(ownerId);
    return {
      days,
      from: first,
      to: today,
      series: Array.from({ length: days }, (_, i) => {
        const date = addDaysIso(first, i);
        return { date, reminders: sentByDay[date] || 0, bookings: bookedByDay[date] || 0 };
      }),
      reminders: {
        sent: reminders.filter((row) => row.status !== "failed").reduce((sum, row) => sum + row.n, 0),
        failed: reminders.filter((row) => row.status === "failed").reduce((sum, row) => sum + row.n, 0),
        people: reached.people,
        booked: reached.booked,
      },
      bookings: booked.reduce((sum, row) => sum + row.n, 0),
      visits: Object.fromEntries(Object.entries(visits).map(([key, value]) => [key, value || 0])),
      templates,
      calls: calls.map((row) => ({ result: row.result, label: CALL_RESULTS[row.result] || row.result, n: row.n })),
      people,
      cre: cre.people,
      creLeads: cre.leads,
      creGiven: creLeadFigures(ownerId, first),
      service: serviceFigures(ownerId, first, today),
      now: {
        customers: items.length,
        overdue: items.filter((item) => item.status === "overdue").length,
        due: items.filter((item) => item.status === "due").length,
        booked: items.filter((item) => item.active).length,
        stopped: items.filter((item) => item.customer.opted_out).length,
        badNumber: items.filter((item) => item.customer.mobile_bad || !item.customer.mobile).length,
      },
    };
  }

  function bookingFigures(ownerId) {
    const items = scan(ownerId);
    const active = items.filter((item) => item.active).map((item) => item.active);
    return {
      ...app.adminOverview(ownerId),
      counts: counts(items),
      bookings: {
        booked: active.length,
        confirmed: active.filter((row) => row.status === "confirmed").length,
        waiting: active.filter((row) => (row.arrival || "waiting") === "waiting").length,
        arrived: active.filter((row) => row.arrival === "arrived").length,
        noShows: items.filter((item) => item.noShow).length,
        contacted: active.filter((row) => row.contact_status === "contacted").length,
        confirmationsSent: active.filter((row) => row.confirmation_sent_at).length,
        twoHourSent: active.filter((row) => row.follow_up_sent_at).length,
        twoHourScheduled: active.filter((row) => row.follow_up_reminder_at && !row.follow_up_sent_at).length,
      },
    };
  }

  // Goes into the WhatsApp to the CRE, so it is one short line.
  function leadReason(ownerId, customer) {
    const item = scan(ownerId).find((row) => row.customer.id === customer.id);
    if (item.waiting) return "waiting for a reply on WhatsApp";
    if (item.noShow) return `did not come on ${item.noShow.slot_date}`;
    if (item.days == null) return "service reminder call";
    return item.days < 0 ? `service was due on ${item.dueDate}` : `service due on ${item.dueDate}`;
  }

  function logCall(customer, user, result, { note = "", callbackOn = "", callbackTime = "" } = {}) {
    db.prepare(
      "INSERT INTO call_logs (customer_id, user_id, user_name, result, note, callback_on, callback_time, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(customer.id, user.id, user.user_id, result, String(note).slice(0, 500), callbackOn || null, callbackTime || null, nowIso());
    noteCreCall(user, customer.id, result, note);
  }

  function saveCall(customer, user, body) {
    const result = String(body.result || "");
    if (!CALL_RESULTS[result] || result === "booked") return fail(400, "Choose what happened on the call");
    const today = todayIso();
    const set = (sql, ...values) => db.prepare(`UPDATE customers SET ${sql} WHERE id = ?`).run(...values, customer.id);
    let callbackOn = "";
    let callbackTime = "";
    if (result === "callback") {
      const date = parseDate(body.callbackOn);
      callbackOn = date ? toIso(date) : "";
      callbackTime = body.callbackTime ? clockTime(body.callbackTime) : "";
      const now = indiaParts(appNow());
      const laterToday = callbackOn === today && callbackTime > `${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}`;
      if (!callbackOn || (callbackOn <= today && !laterToday)) return fail(400, "Choose a day after today to call back, or a later time today");
      set("snooze_until = ?", callbackOn);
    }
    if (result === "talked") set("snooze_until = NULL");
    if (result === "no_answer") set("snooze_until = ?", addDaysIso(today, 1));
    if (result === "serviced_elsewhere") {
      if (currentBooking(customer.id)) return fail(409, "Cancel this customer's booking first");
      const date = body.servicedOn ? parseDate(body.servicedOn) : null;
      if (body.servicedOn && !date) return fail(400, "The service date is not valid");
      const visit = date ? toIso(date) : today;
      if (visit > today) return fail(400, "The service date cannot be in the future");
      recordVisit(customer.id, visit);
    }
    if (result === "wrong_number") set("mobile_bad = 1, snooze_until = NULL");
    if (result === "stop") set("opted_out = 1, snooze_until = ?", addDaysIso(today, 90));
    logCall(customer, user, result, { note: body.note || "", callbackOn, callbackTime });
    return null;
  }

  async function staffBook(customer, user, ownerId, body) {
    const date = String(body.date || "");
    const time = clockTime(body.time);
    const old = currentBooking(customer.id);
    if (old && old.arrival === "arrived") return fail(409, "This customer has already arrived");
    if (old && old.slot_date === date && old.slot_time === time) return fail(409, `Already booked for ${date} at ${time}`);
    const problem = slotProblem(ownerId, date, time, { staff: true, exceptCustomer: customer.id });
    if (problem) return fail(problem.status, problem.error);
    const bookingId = insertBooking(customer.id, { date, time, transport: body.transport === "pickup" ? "pickup" : "drive", confirmed: true });
    app.scheduleBookingFollowUp(bookingId, date, time);
    if (isCre(user)) {
      // Booked by a CRE: it stays theirs, and it was made on a call.
      giveBookingTo(bookingId, db.prepare("SELECT * FROM team_numbers WHERE id = ?").get(user.team_number_id));
      noteCreCall(user, customer.id, "booked", body.note);
    }
    if (body.viaCall) logCall(customer, user, "booked", { note: body.note || "" });
    const booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(bookingId);
    let sent = { ok: false, error: "Messages are stopped for this customer." };
    if (!customer.opted_out && customer.mobile && !customer.mobile_bad) sent = await app.sendBookingConfirmation(customer, booking);
    await app.afterCustomerBooked(bookingId).catch((error) => console.error(error.message || error));
    return {
      body: { ok: true, booking: app.publicBooking(activeBookingFor(customer.id)), confirmationSent: sent.ok, confirmationError: sent.ok ? "" : sent.error || "" },
    };
  }

  function editCustomer(customer, user, changes) {
    const body = isCre(user) ? { note: changes.note } : changes;
    const next = { ...customer };
    if (body.name != null) {
      next.name = String(body.name).trim();
      if (!next.name) return fail(400, "Customer name is required");
    }
    if (body.mobile != null) {
      const digits = String(body.mobile).replace(/\D/g, "");
      if (digits.length < 10) return fail(400, "A 10-digit mobile number is required");
      next.mobile = digits.slice(-10);
      if (next.mobile !== customer.mobile) next.mobile_bad = 0;
      const taken = db
        .prepare("SELECT id, mobile FROM customers WHERE owner_id = ? AND id != ? AND mobile != ''")
        .all(customer.owner_id, customer.id)
        .find((row) => String(row.mobile).replace(/\D/g, "").slice(-10) === next.mobile);
      if (taken) return fail(409, `Mobile ${next.mobile} is already stored. The existing customer was not changed.`);
    }
    if (body.model != null) next.model = String(body.model).trim();
    if (body.registration != null) next.registration = String(body.registration).trim().toUpperCase();
    for (const [key, column, label] of [["dueDate", "next_service", "Service due date"], ["lastService", "last_service", "Last service date"]]) {
      if (body[key] == null) continue;
      const date = body[key] ? parseDate(body[key]) : null;
      if (body[key] && !date) return fail(400, `${label} is not valid`);
      next[column] = date ? toIso(date) : "";
    }
    if (body.optedOut != null) {
      next.opted_out = body.optedOut ? 1 : 0;
      if (!next.opted_out) forgetStop(customer.owner_id, next.mobile);
      next.snooze_until = null;
    }
    if (body.mobileBad != null) next.mobile_bad = body.mobileBad ? 1 : 0;
    if (body.note != null) {
      next.note = String(body.note).slice(0, 1000).trim();
      next.note_by = user.user_id;
      next.note_at = nowIso();
    }
    db.prepare(
      `UPDATE customers SET name = ?, mobile = ?, model = ?, registration = ?, next_service = ?, last_service = ?, opted_out = ?,
         mobile_bad = ?, snooze_until = ?, note = ?, note_by = ?, note_at = ?, updated_at = ? WHERE id = ?`
    ).run(
      next.name, next.mobile, next.model, next.registration, next.next_service, next.last_service, next.opted_out,
      next.mobile_bad, next.snooze_until, next.note, next.note_by, next.note_at, nowIso(), customer.id
    );
    return null;
  }

  const CUSTOMER = /^\/api\/customers\/(\d+)(?:\/(call|book|cancel-booking|dismiss))?$/;
  const SOLVE = /^\/api\/feedback\/(\d+)\/solve$/;
  const REPEAT = /^\/api\/repeats\/(\d+)$/;
  const THREAD = /^\/api\/threads\/(\d+)\/(assign|done)$/;

  function matches(method, pathname) {
    const customer = pathname.match(CUSTOMER);
    return Boolean(
      (method === "POST" && pathname === "/api/customers/bulk-delete") ||
        (customer && ((method === "PATCH" || method === "DELETE") ? !customer[2] : method === "POST" && customer[2])) ||
        (method === "POST" && (THREAD.test(pathname) || SOLVE.test(pathname) || REPEAT.test(pathname)))
    );
  }

  async function handle({ method, url, user, body, ownerId }) {
    const { pathname, searchParams } = url;
    if (method === "POST" && pathname === "/api/customers/bulk-delete") {
      if (user.role !== "admin") return fail(403, "Only an admin can delete several customers at once");
      const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))] : [];
      if (!ids.length) return fail(400, "Select at least one customer");
      let deleted = 0;
      for (const id of ids) {
        const customer = db.prepare("SELECT id FROM customers WHERE id = ? AND owner_id = ?").get(id, ownerId);
        if (!customer) continue;
        deleteCustomer(customer.id);
        deleted += 1;
      }
      return { body: { ok: true, deleted } };
    }
    if (method === "POST" && SOLVE.test(pathname)) {
      if (user.role !== "admin") return fail(403, "Admin access is required");
      return solveFeedback(ownerId, pathname.match(SOLVE)[1], user.user_id) ? { body: { ok: true } } : fail(404, "This rating is not open");
    }
    if (method === "POST" && REPEAT.test(pathname)) {
      if (user.role !== "admin") return fail(403, "Admin access is required");
      return clearRepeat(ownerId, pathname.match(REPEAT)[1], body.counts ? "" : user.user_id) ? { body: { ok: true } } : fail(404, "This visit was not found");
    }
    if (method === "GET") {
      if (pathname === "/api/scorecard") {
        if (user.role !== "admin") return fail(403, "Admin access is required");
        return { body: scorecard(ownerId, searchParams.get("month"), crePerformance) };
      }
      if (pathname === "/api/today") return { body: today(ownerId, searchParams) };
      if (pathname === "/api/counts") return { body: { counts: counts(scan(ownerId)), whatsapp: whatsappStatus() } };
      if (pathname === "/api/customers") return { body: customers(ownerId, searchParams) };
      if (pathname === "/api/chats") return { body: chats(ownerId, user, searchParams) };
      if (pathname === "/api/bookings") return { body: week(ownerId, searchParams) };
      if (pathname === "/api/slots") {
        return { body: { ...openSlots(ownerId, { staff: true, exceptCustomer: Number(searchParams.get("customer")) || 0 }), pickupOffered: getUserSettings(ownerId).pickupOffered === "1" } };
      }
      if (pathname === "/api/campaigns") {
        return {
          body: {
            campaigns: db.prepare("SELECT * FROM campaigns WHERE owner_id = ? ORDER BY id DESC").all(ownerId),
            audiences: app.audienceSummary(scan(ownerId)),
            whatsapp: whatsappStatus(),
          },
        };
      }
      if (pathname === "/api/reports" || pathname === "/api/overview") {
        if (user.role !== "admin") return fail(403, "Admin access is required");
        return { body: pathname === "/api/reports" ? reports(ownerId, searchParams) : bookingFigures(ownerId) };
      }
      if (pathname === "/api/cre-stats") {
        const report = reports(ownerId, searchParams);
        return { body: { days: report.days, from: report.from, to: report.to, cre: report.cre, creLeads: report.creLeads, creGiven: report.creGiven } };
      }
    }
    const customerMatch = pathname.match(CUSTOMER);
    const threadMatch = pathname.match(THREAD);
    const match = customerMatch || threadMatch;
    if (!match || !(matches(method, pathname) || (method === "GET" && customerMatch && !customerMatch[2]))) return null;
    const find = () => db.prepare("SELECT * FROM customers WHERE id = ? AND owner_id = ?").get(Number(match[1]), ownerId);
    const customer = find();
    if (!customer) return fail(404, "Customer not found");
    let problem = null;

    if (threadMatch) {
      if (match[2] === "done") {
        db.prepare("UPDATE customers SET chat_done_id = (SELECT COALESCE(MAX(id), 0) FROM messages WHERE customer_id = ?) WHERE id = ?").run(customer.id, customer.id);
      } else {
        if (body.creId) {
          const given = await giveToCre(customer, body.creId, { by: user.user_id, reason: leadReason(ownerId, customer) });
          return given.error && !given.ok ? fail(given.status, given.error) : { body: { ok: true, alert: given, ...chatDetails(find()) } };
        }
        const target = body.userId ? db.prepare("SELECT id FROM users WHERE id = ? AND active = 1 AND role != 'cre'").get(Number(body.userId)) : null;
        if (body.userId && !target) return fail(400, "That person does not have an active account");
        db.prepare("UPDATE customers SET assigned_to = ?, assigned_cre = NULL WHERE id = ?").run(target ? target.id : null, customer.id);
        closeLeads(customer.id);
      }
      return { body: { ok: true, ...chatDetails(find()) } };
    }
    if (method === "PATCH") problem = editCustomer(customer, user, body);
    if (method === "DELETE") {
      deleteCustomer(customer.id);
      return { body: { ok: true } };
    }
    if (match[2] === "call") problem = saveCall(customer, user, body);
    if (match[2] === "book") return staffBook(customer, user, ownerId, body);
    if (match[2] === "dismiss") {
      db.prepare("UPDATE customers SET failed_done_id = (SELECT COALESCE(MAX(id), 0) FROM messages WHERE customer_id = ?) WHERE id = ?").run(customer.id, customer.id);
    }
    if (match[2] === "cancel-booking") {
      const booking = activeBookingFor(customer.id);
      if (!booking) return fail(404, "This customer has no booking");
      if (booking.arrival === "arrived") return fail(409, "This customer has already arrived");
      bookingClosedByCustomer(booking.id, "cancelled");
    }
    return problem || { body: { ok: true, ...customerRecord(find()) } };
  }

  return { handle, matches, currentBooking, customerCanChange, insertBooking, chatDetails, chats, scan, rowFor, matchesText, customerRecord, crePerformance };
}
