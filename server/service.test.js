// Giving customers to a CRE, who attended the car, and ratings after the visit.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { addDaysIso, todayIso } from "./csv.js";
import { freePort } from "./free-port.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const today = todayIso();
const noon = `${today}T06:30:00Z`;
// The real timer, always at midday, because the test clock is refused while WhatsApp is live.
const quickTimer = { FOLLOWUP_TICK_MS: "100", FOLLOWUP_NOW_ISO: noon };
const severalRounds = () => new Promise((done) => setTimeout(done, 700));

async function desk(t, { live = false, env = {} } = {}) {
  const provider = { sent: [], refuse: new Set(), templates: [] };
  if (live) {
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const part of req) raw += part;
      const body = raw ? JSON.parse(raw) : {};
      const answer = (status, data) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
      if (req.method === "POST") {
        if (provider.refuse.has(body.templateId)) return answer(400, { message: "Template is not approved" });
        provider.sent.push(body);
        return answer(200, { data: { id: `wa-${provider.sent.length}`, status: "sent" } });
      }
      return answer(200, { data: { status: "SENT" } });
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    t.after(() => server.close());
    env = { BOTSPACE_BASE_URL: `http://127.0.0.1:${server.address().port}`, BOTSPACE_API_KEY: "k", BOTSPACE_CHANNEL_ID: "c", BOTSPACE_DELIVERY_WAIT_MS: "0", ...env };
  }
  const port = await freePort();
  const dbPath = join(mkdtempSync(join(tmpdir(), "service-")), "test.sqlite");
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), DATABASE_PATH: dbPath, ADMIN_USER_ID: "boss", ADMIN_PASSWORD: "local-test-pass", JWT_SECRET: "x",
      NODE_ENV: "production", ALLOW_TEST_CLOCK: "1", RAILWAY_VOLUME_MOUNT_PATH: "", BOTSPACE_API_KEY: "", BOTSPACE_CHANNEL_ID: "", WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "", FOLLOWUP_TICK_MS: "600000", STAFF_ALERT_INTERVAL_MS: "600000", ...env,
    },
    stdio: "ignore",
  });
  t.after(() => child.kill("SIGTERM"));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) break;
    await new Promise((done) => setTimeout(done, 75));
  }
  let token = "";
  const call = async (method, path, body, auth = token) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), "Content-Type": typeof body === "string" ? "text/csv" : "application/json" },
      body: body == null ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  };
  token = (await call("POST", "/api/login", { userId: "boss", password: "local-test-pass" })).data.token;
  await call("DELETE", "/api/import/sample");
  const sql = (query, ...args) => {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA busy_timeout = 3000");
      return db.prepare(query).all(...args);
    } finally {
      db.close();
    }
  };
  const customers = async (...names) => {
    await call("POST", "/api/import/csv", ["Chassis No,Customer Name,Mobile No,Model,Next Service Date", ...names.map((name, i) => `SRV${name},${name} Test,${9829000001 + i},Nexon,${addDaysIso(today, 40)}`)].join("\n"));
    return names.map((name) => sql("SELECT id FROM customers WHERE chassis = ?", `SRV${name}`)[0].id);
  };
  const cre = async (name, mobile) => (await call("POST", "/api/team-numbers", { name, mobile })).data.number.id;
  const person = async (role, name) => (await call("POST", "/api/workshop-staff", { role, name })).data.person.id;
  // A finished visit from some days ago, as the app leaves it after closing.
  const visit = (customerId, days, { advisor = null, mechanic = null } = {}) =>
    sql(
      `INSERT INTO bookings (customer_id, slot_date, slot_time, status, arrival, arrived_at, closed_at, created_at, advisor_id, mechanic_id)
       VALUES (?, ?, '10:00', 'completed', 'arrived', ?, ?, ?, ?, ?) RETURNING id`,
      customerId, addDaysIso(today, -days), `${addDaysIso(today, -days)}T05:00:00.000Z`, noon, `${addDaysIso(today, -days - 1)}T05:00:00.000Z`, advisor, mechanic
    )[0].id;
  const book = async (id, date) => sql(
    "INSERT INTO bookings (customer_id, slot_date, slot_time, status, arrival, created_at) VALUES (?, ?, '10:00', 'confirmed', 'waiting', ?) RETURNING id", id, date, noon
  )[0].id;
  return { base, call, sql, customers, cre, person, visit, book, provider };
}
const tokenOf = (url) => url.split("/").pop();

test("a customer given to a CRE without a login is sent to that CRE on WhatsApp, and the result comes back", async (t) => {
  const app = await desk(t, { live: true });
  const [one] = await app.customers("One");
  const asha = await app.cre("Asha", "9000000101");
  const ravi = await app.cre("Ravi", "9000000102");
  await app.call("POST", "/api/threads/" + one + "/reply", { text: "x" });
  const list = await app.call("GET", "/api/chats?view=all");
  assert.deepEqual(list.data.cres.map((row) => row.name), ["Asha", "Ravi"]);

  const given = await app.call("POST", `/api/threads/${one}/assign`, { creId: asha });
  assert.equal(given.data.alert.sent, true);
  assert.equal(given.data.cre.name, "Asha");
  assert.equal(given.data.assignedTo, null);
  const [message] = app.provider.sent;
  assert.equal(message.phone, "+919000000101");
  assert.equal(message.templateId, "staff_lead_assigned");
  assert.equal(message.variables.length, 5);
  assert.ok(message.variables.every((value) => value && !/\n/.test(value)));

  // Pressing twice does not send twice.
  assert.equal((await app.call("POST", `/api/threads/${one}/assign`, { creId: asha })).data.alert.alreadySent, true);
  assert.equal(app.provider.sent.length, 1);

  const link = tokenOf(message.variables[4]);
  const page = await app.call("GET", `/api/staff/lead/${link}`, null, "");
  assert.equal(page.data.customer.name, "One Test");
  assert.match(page.data.bookingUrl, /\/book\//);
  assert.equal((await app.call("POST", `/api/staff/lead/${link}`, { mark: "maybe" }, "")).status, 400);
  assert.equal((await app.call("POST", `/api/staff/lead/${link}`, { mark: "contacted", note: "Will come Monday" }, "")).data.lead.result, "contacted");
  const record = (await app.call("GET", `/api/customers/${one}`)).data;
  assert.equal(record.cre.note, "Will come Monday");
  assert.ok(record.history.some((row) => row.kind === "call" && row.by === "Asha" && row.note === "Will come Monday"));

  // Given to someone else: the first link stops showing the customer's number.
  await app.call("POST", `/api/threads/${one}/assign`, { creId: ravi });
  assert.equal(app.provider.sent[1].phone, "+919000000102");
  const old = await app.call("GET", `/api/staff/lead/${link}`, null, "");
  assert.equal(old.data.closed, true);
  assert.equal(old.data.customer.mobile, "");
  assert.equal(old.data.bookingUrl, "");
  assert.equal((await app.call("POST", `/api/staff/lead/${link}`, { mark: "contacted" }, "")).status, 409);

  // The booking they make goes to the same CRE, not to a random one.
  const booking = tokenOf((await app.call("GET", `/api/staff/lead/${tokenOf(app.provider.sent[1].variables[4])}`, null, "")).data.bookingUrl);
  const slots = (await app.call("GET", `/api/book/${booking}`, null, "")).data.slots;
  assert.equal((await app.call("POST", `/api/book/${booking}`, { date: slots.days[1], time: "11:00", transport: "drive" }, "")).status, 200);
  assert.equal(app.sql("SELECT assigned_name AS name FROM bookings WHERE customer_id = ?", one)[0].name, "Ravi");
  const { creGiven } = (await app.call("GET", "/api/reports?days=7")).data;
  assert.deepEqual(creGiven.find((row) => row.name === "Asha"), { id: asha, name: "Asha", given: 1, called: 1, notReached: 0, notMarked: 0, booked: 0 });
  assert.equal(creGiven.find((row) => row.name === "Ravi").booked, 1);

  // Given back to a person with a login, then to nobody.
  const me = list.data.staff[0].id;
  const mine = (await app.call("POST", `/api/threads/${one}/assign`, { userId: me })).data;
  assert.deepEqual([mine.assignedTo, mine.cre], [me, null]);
  assert.equal((await app.call("POST", `/api/threads/${one}/assign`, { creId: 999 })).status, 400);
});

test("a refused CRE message is reported and can be sent again, and a booking moves to the chosen CRE", async (t) => {
  const app = await desk(t, { live: true });
  const [one, two] = await app.customers("One", "Two");
  const asha = await app.cre("Asha", "9000000101");
  app.provider.refuse.add("staff_lead_assigned");
  const failed = await app.call("POST", `/api/threads/${one}/assign`, { creId: asha });
  assert.equal(failed.status, 200);
  assert.equal(failed.data.alert.sent, false);
  assert.match(failed.data.alert.error, /not approved/);
  assert.equal(failed.data.cre.alert.status, "failed");
  app.provider.refuse.clear();
  assert.equal((await app.call("POST", `/api/threads/${one}/assign`, { creId: asha })).data.alert.sent, true);
  assert.equal(app.sql("SELECT COUNT(*) AS n FROM cre_leads")[0].n, 1, "sending again is the same lead");

  const booking = await app.book(two, addDaysIso(today, 3));
  const ravi = await app.cre("Ravi", "9000000102");
  app.sql("UPDATE bookings SET assigned_team_number_id = ?, assigned_name = 'Asha', assigned_mobile = '919000000101' WHERE id = ?", asha, booking);
  app.provider.sent.length = 0;
  assert.equal((await app.call("POST", `/api/threads/${two}/assign`, { creId: ravi })).data.alert.sent, true);
  assert.deepEqual(app.provider.sent.map((row) => [row.phone, row.templateId]), [["+919000000102", "service_booking_confirmed"]]);
  assert.equal(app.sql("SELECT assigned_name AS name FROM bookings WHERE id = ?", booking)[0].name, "Ravi");

  await app.call("DELETE", `/api/team-numbers/${ravi}`);
  assert.equal(app.sql("SELECT assigned_cre AS cre FROM customers WHERE id = ?", two)[0].cre, null);
  await app.call("DELETE", `/api/customers/${one}`);
  assert.equal(app.sql("SELECT COUNT(*) AS n FROM cre_leads")[0].n, 0);
});

test("arrived needs an advisor and a mechanic once names are saved, on every way of marking it", async (t) => {
  const app = await desk(t);
  const [one, two, three] = await app.customers("One", "Two", "Three");
  await app.cre("Asha", "9000000101");
  await app.book(one, today);
  // Nobody has filled in the lists yet, so work does not stop.
  assert.equal((await app.call("POST", `/api/customers/${one}/arrival`, { arrival: "arrived" })).status, 200);
  await app.call("POST", `/api/customers/${one}/arrival`, { arrival: "waiting" });

  const sanjay = await app.person("advisor", "Sanjay");
  const irfan = await app.person("mechanic", "Irfan");
  assert.equal((await app.call("POST", "/api/workshop-staff", { role: "advisor", name: " sanjay " })).status, 409);
  const bare = await app.call("POST", `/api/customers/${one}/arrival`, { arrival: "arrived" });
  assert.equal(bare.status, 400);
  assert.match(bare.data.error, /service advisor/);
  assert.match((await app.call("POST", `/api/customers/${one}/arrival`, { arrival: "arrived", advisorId: sanjay })).data.error, /mechanic/);
  assert.equal((await app.call("POST", `/api/customers/${one}/arrival`, { arrival: "arrived", advisorId: irfan, mechanicId: sanjay })).status, 400, "the roles cannot be swapped");
  assert.equal(app.sql("SELECT arrival FROM bookings WHERE customer_id = ?", one)[0].arrival, "waiting");
  const done = await app.call("POST", `/api/customers/${one}/arrival`, { arrival: "arrived", advisorId: sanjay, mechanicId: irfan });
  assert.equal(done.data.booking.advisorName, "Sanjay");
  assert.equal((await app.call("POST", `/api/customers/${one}/arrival`, { arrival: "waiting" })).data.booking.mechanicName, "", "undo forgets the names");

  // The CRE's WhatsApp link.
  const booking = await app.book(two, today);
  app.sql("UPDATE bookings SET arrival_token = 'abc123' WHERE id = ?", booking);
  assert.equal((await app.call("GET", "/api/staff/arrival/abc123", null, "")).data.staff.length, 2);
  assert.equal((await app.call("POST", "/api/staff/arrival/abc123", { arrival: "arrived" }, "")).status, 400);
  const marked = await app.call("POST", "/api/staff/arrival/abc123", { arrival: "arrived", advisorId: String(sanjay), mechanicId: String(irfan) }, "");
  assert.equal(marked.data.booking.mechanicName, "Irfan");

  // A visit nobody marked, said later.
  const late = await app.book(three, addDaysIso(today, -3));
  app.sql("UPDATE bookings SET status = 'lapsed', closed_at = ? WHERE id = ?", noon, late);
  assert.equal((await app.call("POST", `/api/customers/${three}/arrival`, { arrival: "arrived" })).status, 400);
  assert.equal(app.sql("SELECT status FROM bookings WHERE id = ?", late)[0].status, "lapsed");
  assert.equal((await app.call("POST", `/api/customers/${three}/arrival`, { arrival: "arrived", advisorId: sanjay, mechanicId: irfan })).status, 200);

  // Someone who left stays in the figures, under their latest name.
  await app.call("PATCH", `/api/workshop-staff/${sanjay}`, { name: "Sanjay Verma" });
  await app.call("DELETE", `/api/workshop-staff/${sanjay}`);
  const { service } = (await app.call("GET", "/api/reports?days=7")).data;
  assert.deepEqual(service.advisors.map((row) => [row.name, row.cars]), [["Sanjay Verma", 2]]);
  await app.call("POST", "/api/users", { userId: "sunil", password: "local-test-pass" });
  const staff = (await app.call("POST", "/api/login", { userId: "sunil", password: "local-test-pass" })).data.token;
  assert.equal((await app.call("GET", "/api/workshop-staff", null, staff)).status, 200);
  assert.equal((await app.call("POST", "/api/workshop-staff", { role: "mechanic", name: "X" }, staff)).status, 403);
  assert.equal((await app.call("GET", "/api/workshop-staff", null, "")).status, 401);
});

test("ratings are asked for once after the visit, and an unhappy customer shows who worked on the car", async (t) => {
  const app = await desk(t, { live: true, env: quickTimer });
  const [one, two, stopped, old] = await app.customers("One", "Two", "Stopped", "Old");
  const advisor = await app.person("advisor", "Sanjay");
  const mechanic = await app.person("mechanic", "Irfan");
  for (const id of [one, two, stopped]) app.visit(id, 1, { advisor, mechanic });
  app.visit(old, 9, { advisor, mechanic });
  app.sql("UPDATE customers SET opted_out = 1 WHERE id = ?", stopped);
  const asked = () => app.provider.sent.filter((row) => row.templateId === "service_feedback");

  await severalRounds();
  assert.equal(asked().length, 0, "off until switched on");
  const early = await app.call("PATCH", "/api/settings", { feedbackOn: "1" });
  assert.equal(early.status, 400);
  assert.match(early.data.error, /not approved yet/);
  app.sql("INSERT INTO botspace_templates (name, status, synced_at) VALUES ('service_feedback', 'APPROVED', ?)", noon);
  assert.equal((await app.call("PATCH", "/api/settings", { feedbackOn: "1" })).status, 200);

  await severalRounds();
  assert.deepEqual(asked().map((row) => row.phone).sort(), ["+919829000001", "+919829000002"], "once each, not after STOP, not for an old visit");

  const link = (phone) => `/api/rate/${tokenOf(asked().find((row) => row.phone === phone).variables[2])}`;
  const page = await app.call("GET", link("+919829000001"), null, "");
  assert.equal(page.data.customer.name, "One");
  assert.equal(JSON.stringify(page.data).includes("9829"), false, "the page never shows a phone number");
  for (const rating of [0, 6, 2.5, "bad"]) assert.equal((await app.call("POST", link("+919829000001"), { rating }, "")).status, 400);
  assert.equal((await app.call("POST", link("+919829000001"), { rating: 2, comment: "AC still not cooling" }, "")).data.rating, 2);
  assert.equal((await app.call("POST", link("+919829000001"), { rating: 5 }, "")).status, 409, "one rating per visit");
  assert.equal((await app.call("POST", link("+919829000002"), { rating: 5 }, "")).status, 200);
  assert.equal((await app.call("GET", "/api/rate/abc", null, "")).status, 404);

  const waiting = (await app.call("GET", "/api/chats?view=waiting")).data.chats.map((row) => row.id);
  assert.deepEqual(waiting, [one], "only the unhappy customer needs a reply");
  assert.equal((await app.call("GET", `/api/threads/${one}`)).data.window.open, false, "a rating does not open WhatsApp's 24 hours");

  const { service, reminders } = (await app.call("GET", "/api/reports?days=7")).data;
  assert.equal(reminders.sent, 0, "a rating request is not a service reminder");
  assert.deepEqual([service.asked, service.rated, service.average], [2, 2, 3.5]);
  assert.deepEqual(service.mechanics, [{ id: mechanic, name: "Irfan", cars: 3, cameBack: 0, rated: 2, average: 3.5, unhappy: 1 }]);
  assert.deepEqual(service.unhappy.map((row) => [row.name, row.rating, row.comment, row.advisor, row.mechanic]), [["One Test", 2, "AC still not cooling", "Sanjay", "Irfan"]]);
  assert.equal((await app.call("POST", `/api/feedback/${service.unhappy[0].id}/solve`)).status, 200);
  assert.equal((await app.call("POST", `/api/feedback/${service.unhappy[0].id}/solve`)).status, 404);
  assert.equal((await app.call("GET", "/api/reports?days=7")).data.service.unhappy.length, 0);
});

test("a rating request that fails is tried three times at most", async (t) => {
  const app = await desk(t, { live: true, env: quickTimer });
  const [one] = await app.customers("One");
  app.visit(one, 1);
  app.sql("INSERT INTO botspace_templates (name, status, synced_at) VALUES ('service_feedback', 'APPROVED', ?)", noon);
  app.provider.refuse.add("service_feedback");
  await app.call("PATCH", "/api/settings", { feedbackOn: "1" });
  for (let i = 0; i < 5; i += 1) {
    await severalRounds();
    assert.equal(app.sql("SELECT attempts FROM feedback")[0].attempts, Math.min(i + 1, 3), "waits before trying again");
    app.sql("UPDATE feedback SET last_try_at = '2020-01-01T00:00:00.000Z'");
  }
  assert.equal(app.sql("SELECT attempts FROM feedback")[0].attempts, 3);
  assert.equal(app.sql("SELECT COUNT(*) AS n FROM messages WHERE template_name = 'service_feedback'")[0].n, 3);
});

test("rating requests stay inside the reminder hours", async (t) => {
  const app = await desk(t);
  const [one] = await app.customers("One");
  app.visit(one, 1);
  await app.call("PATCH", "/api/settings", { feedbackOn: "1" });
  const asked = () => app.sql("SELECT COUNT(*) AS n FROM messages WHERE template_name = 'service_feedback'")[0].n;
  await app.call("POST", "/api/dev/run-followups", { now: `${today}T17:00:00Z` });
  assert.equal(asked(), 0, "not at 10:30 at night");
  await app.call("POST", "/api/dev/run-followups", { now: noon });
  assert.equal(asked(), 1);
});

test("a CRE login sees and changes only the customers given to it", async (t) => {
  const app = await desk(t);
  const [mine, booked, other, nobody] = await app.customers("Mine", "Booked", "Other", "Nobody");
  const asha = await app.cre("Asha", "9000000101");
  const ravi = await app.cre("Ravi", "9000000102");
  const add = (body) => app.call("POST", "/api/users", { password: "local-test-pass", role: "cre", ...body });
  assert.equal((await add({ userId: "asha" })).status, 400, "a CRE login needs its CRE");
  const created = (await add({ userId: "asha", teamNumberId: asha })).data.user;
  assert.equal(created.cre.name, "Asha");
  assert.equal((await add({ userId: "asha2", teamNumberId: asha })).status, 409);
  const token = (await app.call("POST", "/api/login", { userId: "asha", password: "local-test-pass" })).data.token;
  const as = (method, path, body) => app.call(method, path, body, token);

  await app.call("POST", `/api/threads/${mine}/assign`, { creId: asha });
  await app.call("POST", `/api/threads/${other}/assign`, { creId: ravi });
  const booking = await app.book(booked, today);
  app.sql("UPDATE bookings SET status = 'booked', assigned_team_number_id = ?, assigned_name = 'Asha' WHERE id = ?", asha, booking);

  const day = (await as("GET", "/api/my/day")).data;
  assert.deepEqual(day.calls.map((row) => [row.id, row.task.kind]), [[mine, "lead"], [booked, "confirm"]]);
  assert.deepEqual(day.counts, { all: 2, callback: 0, unhappy: 0, arriving: 1 });
  assert.deepEqual((await as("GET", "/api/my/customers")).data.rows.map((row) => row.id).sort(), [mine, booked].sort());
  assert.equal((await as("GET", "/api/my/customers?q=Other")).data.total, 0);

  // Everyone else's customers look as if they do not exist.
  for (const id of [other, nobody, 9999]) {
    assert.equal((await as("GET", `/api/my/customers/${id}`)).status, 404);
    for (const action of ["call", "book", "cancel-booking", "confirm-booking", "arrival", "remind"]) assert.equal((await as("POST", `/api/customers/${id}/${action}`, { result: "talked", arrival: "arrived" })).status, 404, action);
    assert.equal((await as("PATCH", `/api/customers/${id}`, { note: "x" })).status, 404);
  }
  // Every other part of the desk is closed, also for their own customers.
  for (const [method, path] of [
    ["GET", "/api/customers"], ["GET", `/api/customers/${mine}`], ["DELETE", `/api/customers/${mine}`], ["POST", "/api/customers"], ["POST", "/api/customers/bulk-delete"], ["GET", "/api/today"],
    ["GET", "/api/bookings"], ["GET", "/api/crm"], ["GET", "/api/threads"], ["POST", `/api/threads/${mine}/assign`], ["GET", "/api/campaigns"], ["POST", "/api/campaigns"],
    ["GET", "/api/reminders/all"], ["POST", "/api/reminders/all"], ["GET", "/api/reports"], ["GET", "/api/cre-stats"], ["GET", "/api/scorecard"], ["GET", "/api/users"], ["GET", "/api/team-numbers"], ["PATCH", "/api/settings"], ["POST", "/api/import/csv"],
    ["POST", "/api/workshop-staff"], ["POST", "/api/insights/sync"], ["GET", `/api/customers/${mine}/preview`], ["POST", "/api/dev/inbound"], ["GET", "/api/my/anything"],
  ]) assert.equal((await as(method, path, method === "GET" ? undefined : {})).status, 403, `${method} ${path}`);

  // Only the note can be changed.
  await as("PATCH", `/api/customers/${mine}`, { note: "Rings after six", name: "Changed", mobile: "9111111111", optedOut: true });
  const saved = app.sql("SELECT name, mobile, note, note_by, opted_out FROM customers WHERE id = ?", mine)[0];
  assert.deepEqual({ ...saved }, { name: "Mine Test", mobile: "9829000001", note: "Rings after six", note_by: "asha", opted_out: 0 });

  // Calls count in the figures the admin already sees.
  assert.equal((await as("POST", `/api/customers/${mine}/call`, { result: "callback", callbackOn: today })).status, 400, "today needs a time");
  await as("POST", `/api/customers/${mine}/call`, { result: "callback", callbackOn: addDaysIso(today, 2), callbackTime: "11:30" });
  assert.equal(app.sql("SELECT result FROM cre_leads WHERE customer_id = ?", mine)[0].result, "contacted");
  assert.deepEqual((await as("GET", "/api/my/day")).data.calls.map((row) => row.id), [booked]);
  app.sql("UPDATE customers SET snooze_until = ? WHERE id = ?", today, mine);
  app.sql("UPDATE call_logs SET callback_on = ?, callback_time = '00:01' WHERE customer_id = ?", today, mine);
  assert.deepEqual((await as("GET", "/api/my/day")).data.calls[0].task, { kind: "callback", rank: 0, clock: "00:01", again: false });

  assert.equal((await as("POST", `/api/customers/${booked}/confirm-booking`)).status, 200);
  assert.deepEqual({ ...app.sql("SELECT status, contact_status FROM bookings WHERE id = ?", booking)[0] }, { status: "confirmed", contact_status: "contacted" });
  const made = await as("POST", `/api/customers/${mine}/book`, { date: addDaysIso(today, new Date(`${addDaysIso(today, 1)}T00:00:00Z`).getUTCDay() === 0 ? 2 : 1), time: "11:00", viaCall: true });
  assert.equal(made.status, 200);
  assert.deepEqual({ ...app.sql("SELECT assigned_name, contact_status FROM bookings WHERE customer_id = ?", mine)[0] }, { assigned_name: "Asha", contact_status: "contacted" });
  const figures = (await as("GET", "/api/my/numbers?days=7")).data;
  assert.deepEqual([figures.bookings.assigned, figures.bookings.connected, figures.bookings.confirmed, figures.leads.booked], [2, 2, 2, 1]);
  const report = (await app.call("GET", "/api/reports?days=7")).data.cre.find((row) => row.name === "Asha");
  assert.deepEqual([report.assigned, report.connected], [2, 2], "the admin sees the same");

  // Taken away, the customer is gone from their list at once.
  await app.call("POST", `/api/threads/${booked}/assign`, { creId: ravi });
  assert.equal((await as("GET", `/api/my/customers/${booked}`)).status, 404);
  // A CRE who leaves: the login stops, and the next CRE does not get their customers.
  await app.call("DELETE", `/api/team-numbers/${ravi}`);
  await app.call("DELETE", `/api/team-numbers/${asha}`);
  assert.equal((await as("GET", "/api/my/day")).status, 403);
  const next = await app.cre("Neha", "9000000103");
  await app.call("PATCH", `/api/users/${created.id}`, { role: "cre", teamNumberId: next });
  assert.equal((await as("GET", "/api/my/customers")).data.total, 0);
});

test("CRM staff answer every chat, a CRE only those of their own customers", async (t) => {
  const app = await desk(t, { live: true });
  const [mine, booked, other] = await app.customers("Mine", "Booked", "Other");
  const asha = await app.cre("Asha", "9000000101");
  await app.call("POST", "/api/users", { userId: "asha", password: "local-test-pass", role: "cre", teamNumberId: asha });
  await app.call("POST", "/api/users", { userId: "sunil", password: "local-test-pass" });
  const login = async (userId) => (await app.call("POST", "/api/login", { userId, password: "local-test-pass" })).data.token;
  const cre = await login("asha");
  const crm = await login("sunil");
  for (const id of [mine, booked, other]) app.sql("INSERT INTO messages (customer_id, direction, body, status, created_at) VALUES (?, 'in', 'Hello', 'received', ?)", id, new Date().toISOString());
  await app.call("POST", `/api/threads/${mine}/assign`, { creId: asha });
  const booking = await app.book(booked, addDaysIso(today, 3));
  app.sql("UPDATE bookings SET assigned_team_number_id = ?, assigned_name = 'Asha' WHERE id = ?", asha, booking);
  const list = async (auth, query = "view=all") => (await app.call("GET", `/api/chats?${query}`, null, auth)).data;

  assert.equal((await list(crm)).chats.length, 3);
  const own = await list(cre);
  assert.deepEqual(own.chats.map((row) => row.id).sort(), [mine, booked].sort());
  assert.deepEqual([own.counts.all, own.staff, own.cres], [2, [], []]);
  assert.equal((await list(cre, "q=Other")).chats.length, 0, "search does not reach other customers");
  assert.equal((await app.call("GET", "/api/counts", null, cre)).data.counts.reply, 2);

  for (const [method, path] of [["GET", ""], ["POST", "/reply"], ["POST", "/done"]]) {
    assert.equal((await app.call(method, `/api/threads/${other}${path}`, method === "POST" ? { text: "x" } : null, cre)).status, 404, path);
  }
  assert.equal((await app.call("POST", `/api/threads/${mine}/assign`, {}, cre)).status, 403);
  app.provider.sent.length = 0;
  for (const id of [mine, booked]) assert.equal((await app.call("POST", `/api/threads/${id}/reply`, { text: "On our way" }, cre)).status, 200);
  assert.deepEqual(app.provider.sent.map((row) => row.phone), ["+919829000001", "+919829000002"]);
  for (const id of [mine, booked, other]) assert.equal((await app.call("POST", `/api/threads/${id}/reply`, { text: "From the desk" }, crm)).status, 200);
  const { messages } = (await app.call("GET", `/api/threads/${booked}`, null, cre)).data;
  assert.deepEqual(messages.map((row) => row.sentBy), ["", "asha", "sunil"], "everyone sees who answered");
  const sunil = app.sql("SELECT id FROM users WHERE user_id = 'sunil'")[0].id;
  assert.deepEqual(app.sql("SELECT assigned_to AS a FROM customers ORDER BY id").map((row) => row.a), [null, null, sunil], "a reply never takes a customer away from the CRE");
});

test("a car back within 30 days counts for those who worked on it before, and the month's scorecard shows it", async (t) => {
  const app = await desk(t);
  const [one, two, three] = await app.customers("One", "Two", "Three");
  const sanjay = await app.person("advisor", "Sanjay");
  const farida = await app.person("advisor", "Farida");
  const irfan = await app.person("mechanic", "Irfan");
  app.visit(one, 12, { advisor: sanjay, mechanic: irfan });
  const back = app.visit(one, 0, { advisor: farida, mechanic: irfan });
  app.visit(two, 31, { advisor: sanjay, mechanic: irfan });
  app.visit(two, 0, { advisor: farida, mechanic: irfan });
  app.visit(three, 5, { advisor: sanjay, mechanic: irfan });
  await app.book(three, addDaysIso(today, 1));

  const service = async () => (await app.call("GET", "/api/reports?days=7")).data.service;
  const first = await service();
  assert.deepEqual(first.repeats.map((row) => [row.name, row.days, row.advisor, row.mechanic]), [["One Test", 12, "Sanjay", "Irfan"]], "31 days is too long ago");
  assert.deepEqual(first.advisors.map((row) => [row.name, row.cars, row.cameBack]), [["Farida", 2, 0], ["Sanjay", 1, 1]]);
  assert.deepEqual((await app.call("GET", `/api/customers/${three}`)).data.recent, { date: addDaysIso(today, -5), days: 6, advisor: "Sanjay", mechanic: "Irfan" }, "staff are told before the car comes");

  const month = async (query = "") => (await app.call("GET", `/api/scorecard${query}`)).data;
  const card = await month();
  assert.equal(card.month, today.slice(0, 7));
  assert.equal(card.now.cameBack, 1);
  assert.equal(card.now.advisors.find((row) => row.name === "Sanjay").cameBack, 1);
  assert.equal((await month("?month=2999-01")).month, card.month);
  assert.equal((await month(`?month=${card.before.month}`)).running, false);

  assert.equal((await app.call("POST", `/api/repeats/${back}`, {})).status, 200);
  assert.equal((await service()).advisors.find((row) => row.name === "Sanjay").cameBack, 0);
  assert.equal((await month()).now.cameBack, 0);
  await app.call("POST", `/api/repeats/${back}`, { counts: true });
  assert.equal((await service()).advisors.find((row) => row.name === "Sanjay").cameBack, 1);
  await app.call("POST", "/api/users", { userId: "sunil", password: "local-test-pass" });
  const staff = (await app.call("POST", "/api/login", { userId: "sunil", password: "local-test-pass" })).data.token;
  assert.equal((await app.call("GET", "/api/scorecard", null, staff)).status, 403);
  assert.equal((await app.call("POST", `/api/repeats/${back}`, {}, staff)).status, 403);
});
